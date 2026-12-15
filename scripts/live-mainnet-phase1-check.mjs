#!/usr/bin/env node
/**
 * Read-only Phase 1 verification against a live Kaspa mainnet node (`wss://`).
 *
 * Strictly zero private keys, zero signing, zero broadcasting.
 * Checks:
 *   1. Mainnet Phase 1 policy (`MAINNET_CONNECTIONS_ENABLED === true`, `MAINNET_OWN_KEY_SIGNING_ENABLED === false`)
 *      and fail-closed `wss://` transport validation for non-loopback nodes.
 *   2. Node identity & sync via `getServerInfo()` and `getBlockDagInfo()`.
 *   3. Fee estimation (`getFeeEstimate()` + `sdk.fees.estimate()`).
 *   4. Optional address check (`--address kaspa:...`): balance, UTXOs, bounded `readAddressHistoryOnNode`,
 *      and dry-run `sdk.tx.plan(...)` (skipped if balance < `--amount` unless `--require-plan`).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAINNET_CONNECTIONS_ENABLED,
  MAINNET_OWN_KEY_SIGNING_ENABLED,
  isMainnetNetworkId,
  redactUrlCredentialsInText
} from "../packages/core/dist/index.js";
import { decodeKaspaAddress } from "../packages/artifacts/dist/index.js";
import { Hardkas, readAddressHistoryOnNode } from "../packages/sdk/dist/index.js";

function usage() {
  return [
    "Usage: node scripts/live-mainnet-phase1-check.mjs --url wss://<node> [options]",
    "",
    "Options:",
    "  --url <wss://...>        Mainnet wRPC WebSocket URL (or HARDKAS_MAINNET_RPC_URL)",
    "  --address <kaspa:...>    Optional mainnet address to inspect (balance, UTXOs, history, tx.plan dry-run)",
    "  --to <kaspa:...>         Optional destination address for tx.plan dry-run (defaults to --address)",
    "  --amount <kas>           Amount in KAS for tx.plan dry-run (default: 0.1)",
    "  --history-limit <n>      Max address history entries to inspect (default: 10)",
    "  --allow-unsynced         Allow inspection even if the node reports isSynced=false",
    "  --require-plan           Fail if tx.plan cannot be constructed (e.g. insufficient funds)",
    "  --json                   Emit machine-readable JSON",
    "  -h, --help               Show this help"
  ].join("\n");
}

function parseCliArgs(argv) {
  const opts = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) continue;
    if (a === "-h" || a === "--help") {
      opts.set("help", "true");
      continue;
    }
    const key = a.replace(/^--?/, "");
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("-")) {
      opts.set(key, next);
      i++;
    } else {
      opts.set(key, "true");
    }
  }
  return opts;
}

function assertSafeMainnetUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw Object.assign(new Error(`Invalid RPC URL: ${redactUrlCredentialsInText(raw)}`), { code: "MAINNET_URL_INVALID" });
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (parsed.protocol !== "wss:" && !(isLoopback && parsed.protocol === "ws:")) {
    throw Object.assign(
      new Error(`Phase 1 mainnet check refuses insecure transport '${parsed.protocol}' for non-loopback host '${host}'. Use wss://.`),
      { code: "PLAINTEXT_MAINNET_FORBIDDEN" }
    );
  }
  return parsed.toString();
}

function assertMainnetAddress(address, flagName) {
  const decoded = decodeKaspaAddress(address);
  if (!decoded || decoded.prefix !== "kaspa") {
    throw Object.assign(
      new Error(`${flagName} must be a valid Kaspa mainnet address ('kaspa:...'), got '${address}'.`),
      { code: "MAINNET_ADDRESS_INVALID" }
    );
  }
  return decoded;
}

function jsonSafe(value) {
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}

const args = parseCliArgs(process.argv.slice(2));
if (args.get("help") === "true") {
  process.stdout.write(usage() + "\n");
  process.exit(0);
}

const jsonMode = args.get("json") === "true";
const rawUrl = args.get("url") ?? process.env.HARDKAS_MAINNET_RPC_URL;
const address = args.get("address");
const toAddress = args.get("to") ?? address;
const amountKas = args.get("amount") ?? "0.1";
const historyLimitRaw = args.get("history-limit") ?? "10";
const allowUnsynced = args.get("allow-unsynced") === "true";
const requirePlan = args.get("require-plan") === "true";

let tmpDir;
let sdk;

try {
  if (!rawUrl) {
    throw Object.assign(new Error("Missing --url wss://<mainnet-node> (or HARDKAS_MAINNET_RPC_URL)."), { code: "MAINNET_URL_REQUIRED" });
  }
  if (!MAINNET_CONNECTIONS_ENABLED) {
    throw Object.assign(new Error("MAINNET_CONNECTIONS_ENABLED is false in @hardkas/core."), { code: "MAINNET_CONNECTION_DISABLED" });
  }
  if (MAINNET_OWN_KEY_SIGNING_ENABLED) {
    throw Object.assign(new Error("Safety invariant violated: MAINNET_OWN_KEY_SIGNING_ENABLED must remain false."), { code: "POLICY_VIOLATION" });
  }

  const rpcUrl = assertSafeMainnetUrl(rawUrl);
  if (address) assertMainnetAddress(address, "--address");
  if (toAddress) assertMainnetAddress(toAddress, "--to");

  const historyLimit = Number(historyLimitRaw);
  if (!Number.isInteger(historyLimit) || historyLimit <= 0 || historyLimit > 100) {
    throw Object.assign(new Error(`--history-limit must be an integer between 1 and 100, got '${historyLimitRaw}'.`), { code: "ARGUMENT_INVALID" });
  }

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hardkas-mainnet-p1-"));
  fs.mkdirSync(path.join(tmpDir, ".hardkas"), { recursive: true });
  const cfg = {
    defaultNetwork: "mainnet",
    experimental: true,
    network: { allowPublic: true },
    execution: {
      default: "mainnet",
      targets: {
        mainnet: { mode: "rpc", domain: "kaspa-l1", network: "mainnet" }
      }
    },
    networks: {
      mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl, allowMainnet: true }
    }
  };
  fs.writeFileSync(path.join(tmpDir, "hardkas.config.mjs"), `export default ${JSON.stringify(cfg, null, 2)};\n`, "utf8");

  sdk = await Hardkas.open({
    cwd: tmpDir,
    network: "mainnet",
    rpcUrl,
    policy: { allowPublic: true },
    requireSyncedNode: !allowUnsynced
  });

  const serverInfo = await sdk.rpc.getServerInfo();
  const dagInfo = await sdk.rpc.getBlockDagInfo();
  const nodeNetwork = String(dagInfo?.networkName ?? serverInfo?.networkId ?? "");
  if (!isMainnetNetworkId(nodeNetwork)) {
    throw Object.assign(
      new Error(`Connected node reported network '${nodeNetwork || "unknown"}', expected mainnet.`),
      { code: "NODE_NETWORK_MISMATCH" }
    );
  }
  if (!allowUnsynced && serverInfo?.isSynced === false) {
    throw Object.assign(new Error("Mainnet node reports isSynced=false."), { code: "NODE_NOT_SYNCED" });
  }

  const rawFeeEstimate = await sdk.rpc.getFeeEstimate().catch(() => undefined);
  const feeEstimate = await sdk.fees.estimate({
    priority: "normal",
    inputs: 1,
    outputs: 2,
    network: "mainnet"
  });

  const report = {
    ok: true,
    phase: "phase-1-read-only",
    policy: {
      MAINNET_CONNECTIONS_ENABLED,
      MAINNET_OWN_KEY_SIGNING_ENABLED,
      requireSyncedNode: !allowUnsynced
    },
    rpcUrl: redactUrlCredentialsInText(rpcUrl),
    node: {
      network: nodeNetwork,
      isSynced: serverInfo?.isSynced ?? null,
      serverVersion: serverInfo?.serverVersion ?? null,
      rpcApiVersion: serverInfo?.rpcApiVersion ?? null,
      virtualDaaScore: dagInfo?.virtualDaaScore !== undefined ? String(dagInfo.virtualDaaScore) : null,
      blockCount: dagInfo?.blockCount !== undefined ? String(dagInfo.blockCount) : null,
      headerCount: dagInfo?.headerCount !== undefined ? String(dagInfo.headerCount) : null
    },
    fees: {
      source: feeEstimate.source,
      evidence: feeEstimate.evidence,
      feeRateSompiPerGram: String(feeEstimate.feeRate),
      estimated1In2OutFeeSompi: String(feeEstimate.estimatedFee),
      priorityBucketFeerate: rawFeeEstimate?.estimate?.priorityBucket?.feerate ?? null
    },
    addressCheck: null
  };

  if (address) {
    const balance = await sdk.rpc.getBalanceByAddress(address);
    const utxos = await sdk.rpc.getUtxosByAddress(address);
    const history = await readAddressHistoryOnNode(sdk, address, { limit: historyLimit });

    let dryRunPlan;
    if (utxos.length === 0 && !requirePlan) {
      dryRunPlan = { status: "skipped-no-utxos" };
    } else {
      try {
        const plan = await sdk.tx.plan({
          from: address,
          to: toAddress,
          amount: amountKas,
          dryRun: true
        });
        dryRunPlan = {
          status: "planned-dry-run",
          txVersion: plan.txVersion ?? 0,
          from: address,
          to: toAddress,
          amountSompi: String(plan.amountSompi ?? ""),
          estimatedFeeSompi: String(plan.estimatedFeeSompi ?? ""),
          estimatedMass: String(plan.estimatedMass ?? ""),
          inputCount: Array.isArray(plan.inputs) ? plan.inputs.length : 0,
          outputCount: Array.isArray(plan.outputs) ? plan.outputs.length : 0
        };
      } catch (planErr) {
        const code = planErr?.code;
        if (!requirePlan && (code === "INSUFFICIENT_FUNDS" || code === "NO_UTXOS" || code === "INSUFFICIENT_FUNDS_UPSTREAM")) {
          dryRunPlan = { status: "skipped-insufficient-funds", code, message: String(planErr?.message ?? planErr) };
        } else {
          throw planErr;
        }
      }
    }

    report.addressCheck = {
      address,
      balanceSompi: String(balance?.balance ?? "0"),
      utxoCount: utxos.length,
      historyEntries: Array.isArray(history?.entries) ? history.entries.length : 0,
      historyCoverage: history?.coverage ?? null,
      dryRunPlan
    };
  }

  if (jsonMode) {
    process.stdout.write(jsonSafe(report) + "\n");
  } else {
    const lines = [
      `HardKAS Mainnet Phase 1 Check: OK (read-only, own-key signing=${MAINNET_OWN_KEY_SIGNING_ENABLED})`,
      `  URL:      ${report.rpcUrl}`,
      `  Node:     network=${report.node.network} synced=${report.node.isSynced} version=${report.node.serverVersion ?? "?"} daa=${report.node.virtualDaaScore ?? "?"}`,
      `  Fees:     rate=${report.fees.feeRateSompiPerGram} sompi/g source=${report.fees.source} 1in/2out=${report.fees.estimated1In2OutFeeSompi} sompi`
    ];
    if (report.addressCheck) {
      const ac = report.addressCheck;
      lines.push(`  Address:  ${ac.address}`);
      lines.push(`  Balance:  ${ac.balanceSompi} sompi (${ac.utxoCount} UTXOs), history=${ac.historyEntries} entries`);
      lines.push(`  tx.plan:  ${ac.dryRunPlan.status}${ac.dryRunPlan.estimatedFeeSompi ? ` fee=${ac.dryRunPlan.estimatedFeeSompi} sompi (${ac.dryRunPlan.inputCount} in / ${ac.dryRunPlan.outputCount} out)` : ""}`);
    }
    process.stdout.write(lines.join("\n") + "\n");
  }
} catch (err) {
  const code = typeof err?.code === "string" && err.code ? err.code : "MAINNET_PHASE1_CHECK_FAILED";
  const message = redactUrlCredentialsInText(err instanceof Error ? err.message : String(err));
  if (jsonMode) {
    process.stdout.write(jsonSafe({ ok: false, error: { code, message } }) + "\n");
  } else {
    process.stderr.write(`[${code}] ${message}\n`);
  }
  process.exitCode = 2;
} finally {
  await sdk?.close?.().catch(() => {});
  if (tmpDir) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore temp cleanup error */
    }
  }
}
