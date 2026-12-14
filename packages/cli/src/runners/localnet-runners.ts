import { getOutput } from "../output.js";
import { UI, handleError } from "../ui.js";
import { loadHardkasConfig, resolveExecutionTarget, resolveNodeEndpoint } from "@hardkas/config";
import { JsonWrpcKaspaClient } from "@hardkas/kaspa-rpc";
import { forkFromNetwork, saveLocalnetState } from "@hardkas/localnet";
import { resolve } from "node:path";
import fs from "node:fs/promises";
import { withLock, sha256hex, getCoinbaseMaturity, CPUMINER_REFERENCE_IMAGE, CANONICAL_LOCALNET, nodeRpcUrl, managedNodeImage } from "@hardkas/core";
import { DockerKaspadRunner, verifyNodeIdentity, requireNodeIdentity, DOCKER_PROBE_TIMEOUT_MS } from "@hardkas/node-runner";
import { resolveHardkasAccountAddress, listHardkasAccounts } from "@hardkas/accounts";
import { execa } from "execa";
import { HardkasSchemas } from "@hardkas/artifacts";
import {
  createFundingStateReader,
  fundingStateJson,
  type FundingReadOrder,
  type FundingSnapshot,
  type FundingStateJson,
  type FundingStateReader,
  type FundingStateRpc
} from "./localnet-funding-state.js";

// The canonical real localnet (@hardkas/core). The container name only locates
// the node; before using it, localnet proves its identity (verifyNodeIdentity).
export const TOCCATA_PROFILE = CANONICAL_LOCALNET.profile;
const TOCCATA_IMAGE = CANONICAL_LOCALNET.image;
const OFFICIAL_MINER_IMAGE = CPUMINER_REFERENCE_IMAGE;
export const TOCCATA_MINER_CONTAINER = CANONICAL_LOCALNET.minerContainerName;
const TOCCATA_NODE_CONTAINER = CANONICAL_LOCALNET.containerName;
const TOCCATA_RPC_URL = nodeRpcUrl();
const TOCCATA_KASPAD_ADDRESS = "host.docker.internal:16210";

export interface LocalnetStartOptions {
  profile?: string;
  json?: boolean;
  seed?: boolean;
  seedAmountSompi?: bigint;
  stopMiner?: boolean;
  workspaceRoot?: string;
}

export interface LocalnetStatusOptions {
  json?: boolean;
  workspaceRoot?: string;
}

export interface LocalnetFundOptions {
  identifier: string;
  amountSompi?: bigint;
  profile?: string;
  json?: boolean;
  timeoutMs?: number;
  /** Fund from the deterministic localnet Treasury (fast 1-confirmation transfer, never keeps mining to the recipient). */
  treasury?: boolean;
  /** Keep mining to the funded account after funding (its balance keeps growing). */
  keepMiner?: boolean;
  /** Leave the chain stopped after funding: no liveness miner, no new blocks. */
  stopMiner?: boolean;
  workspaceRoot?: string;
}

async function maybeSeedLocalnet(opts: LocalnetStartOptions, profile: string) {
  if (!opts.seed) return undefined;
  const { runLocalnetSeed } = await import("./localnet-treasury.js");
  return runLocalnetSeed({
    ...(opts.seedAmountSompi !== undefined ? { amountSompi: opts.seedAmountSompi } : {}),
    onlyEmpty: true,
    profile,
    json: !!opts.json,
    silentOutput: true,
    stopMiner: !!opts.stopMiner,
    ...(opts.workspaceRoot ? { workspaceRoot: opts.workspaceRoot } : {})
  });
}

function logSeedSummaryHuman(seed: { status: string; treasuryAddress: string; txIds: string[]; accounts: Array<{ name: string; skipped: boolean; afterBalanceSompi: string }> }): void {
  UI.info(`Seed: ${seed.status} (treasury ${seed.treasuryAddress})`);
  if (seed.txIds.length > 0) {
    UI.info(`Seed tx: ${seed.txIds.join(", ")}`);
  }
  for (const a of seed.accounts) {
    const kas = (Number(a.afterBalanceSompi) / 1e8).toString();
    UI.info(`  ${a.name.padEnd(8)} ${a.skipped ? "kept  " : "seeded"} ${kas} KAS`);
  }
}

export async function runLocalnetStart(opts: LocalnetStartOptions): Promise<void> {
  const profile = opts.profile;

  if (!profile || profile === "simulated") {
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError("LOCALNET_PROFILE_REQUIRED", "A profile is required to start localnet. Use --profile toccata-v2 for Docker Toccata v2 simnet.", { exitCode: 1 });
  }

  if (profile !== TOCCATA_PROFILE) {
    throw new Error(`Unsupported localnet profile: ${profile}`);
  }

  const { ensureDevAccounts } = await import("@hardkas/accounts");
  await ensureDevAccounts(opts.workspaceRoot || process.cwd());

  const existing = await detectToccataNode(!!opts.json);

  if (existing.ready && !(await isManagedNodeRunning())) {
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "LOCALNET_PORT_CONFLICT",
      `${TOCCATA_RPC_URL} is already served by a node HardKAS does not manage ` +
        `(container ${TOCCATA_NODE_CONTAINER} is not running). Refusing to adopt it: ` +
        `localnet fund attaches the miner by container name and would fail. ` +
        `Stop the other node, or run 'hardkas localnet stop --profile ${TOCCATA_PROFILE}' first.`,
      { exitCode: 1 }
    );
  }

  if (existing.ready) {
    // Running under the canonical name is not enough: it must prove digest,
    // endpoint ownership, network and version before it is reported READY.
    const identity = await requireNodeIdentity();
    const seed = await maybeSeedLocalnet(opts, profile);
    const payload = {
      schema: HardkasSchemas.LocalnetStatusV1,
      profile,
      node: existing,
      identity,
      status: "TOCCATA_NODE_READY",
      ...(seed ? { seed } : {})
    };
    if (opts.json) {
      getOutput().writeJson(payload);
    } else {
      UI.success("TOCCATA_NODE_READY");
      UI.info(`RPC: ${TOCCATA_RPC_URL}`);
      UI.info(`Version: ${existing.serverVersion || "unknown"}`);
      UI.info(`DAA: ${existing.virtualDaaScore || "unknown"}`);
      if (seed) logSeedSummaryHuman(seed);
    }
    return;
  }

  const runner = new DockerKaspadRunner({
    cwd: opts.workspaceRoot || process.cwd(),
    // A custom node (HARDKAS_KASPAD_IMAGE) is left to the runner, which refuses an image not pinned by digest and
    // proves it as custom; otherwise the official reference image.
    ...(managedNodeImage(process.env).custom ? {} : { image: TOCCATA_IMAGE }),
    containerName: TOCCATA_NODE_CONTAINER,
    network: "simnet",
    allowFloatingImage: false
  });
  // start() verifies the identity of the node it starts or adopts.
  const status = await runner.start();
  const identity = await runner.identity();
  const seed = await maybeSeedLocalnet(opts, profile);

  const payload = {
    schema: HardkasSchemas.LocalnetStatusV1,
    profile,
    status: status.rpcReady ? "TOCCATA_NODE_READY" : "TOCCATA_NODE_STARTING",
    node: status,
    identity,
    ...(seed ? { seed } : {})
  };

  if (opts.json) {
    getOutput().writeJson(payload);
  } else {
    UI.success(payload.status);
    UI.info(`Image: ${status.image}`);
    UI.info(`Container: ${status.containerName}`);
    UI.info(`RPC: ${status.rpcUrl}`);
    if (seed) logSeedSummaryHuman(seed);
  }
}

export async function runLocalnetStop(opts: { json?: boolean; profile?: string; workspaceRoot?: string }): Promise<void> {
  const profile = opts.profile || TOCCATA_PROFILE;

  // The only localnet HardKAS manages is the Docker toccata-v2 node. "simulated" (the alpha default) has nothing to
  // stop, and answering it with a success is how a running node used to be reported as stopped.
  if (profile !== TOCCATA_PROFILE) {
    const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "LOCALNET_PROFILE_UNSUPPORTED",
      `'${profile}' is not a localnet that can be stopped: the only localnet is the Docker ${TOCCATA_PROFILE} node ('hardkas localnet stop').`,
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }

  // STOP-TRUTH-1: a stop is reported only once the node is verified not running. Whatever Docker cannot confirm is an
  // error, never a success; a node that was already down is an idempotent success of its own.
  const before = await toccataContainerState(TOCCATA_NODE_CONTAINER);
  if (before.up) await stopToccataContainerVerified(TOCCATA_NODE_CONTAINER);
  // The miner shares the node's network namespace and normally dies with it; one still up is stopped and checked too.
  const miner = await toccataContainerState(TOCCATA_MINER_CONTAINER);
  if (miner.up) await stopToccataContainerVerified(TOCCATA_MINER_CONTAINER);
  const node = await toccataContainerState(TOCCATA_NODE_CONTAINER);
  const status = before.up ? "TOCCATA_NODE_STOPPED" : "TOCCATA_NODE_ALREADY_STOPPED";

  if (opts.json) {
    getOutput().writeJson({ schema: HardkasSchemas.LocalnetStatusV1, profile, status, node: { container: TOCCATA_NODE_CONTAINER, state: node.state } });
  } else if (before.up) {
    UI.success("Localnet stopped");
  } else {
    UI.info(`Localnet already stopped: ${TOCCATA_NODE_CONTAINER} is ${node.state}`);
  }
}

/** A canonical container's state as Docker reports it; "absent" when it does not exist. Docker unreachable throws. */
async function toccataContainerState(name: string): Promise<{ state: string; up: boolean }> {
  try {
    // DOCKER-PROBE-TIMEOUT-1: a Docker that does not answer is unavailable, never a wait without end
    const { stdout } = await execa("docker", ["inspect", "--format", "{{.State.Status}}", name], { timeout: DOCKER_PROBE_TIMEOUT_MS });
    const state = stdout.trim();
    return { state, up: state === "running" || state === "paused" || state === "restarting" };
  } catch (e: any) {
    const detail = `${e?.stderr ?? ""} ${e?.message ?? ""}`;
    if (/No such (object|container)/i.test(detail)) return { state: "absent", up: false };
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "LOCALNET_DOCKER_UNAVAILABLE",
      `Docker could not report the state of ${name}, so nothing about the localnet can be confirmed: ${firstLine(detail)}`
    );
  }
}

/** `docker stop`, then the postcondition: the container must no longer be up. */
async function stopToccataContainerVerified(name: string): Promise<void> {
  try {
    await execa("docker", ["stop", name]);
  } catch (e: any) {
    const detail = `${e?.stderr ?? ""} ${e?.message ?? ""}`;
    // gone in the meantime satisfies the postcondition; any other failure is the stop failing
    if (!/No such (object|container)/i.test(detail)) {
      const { HardkasCliError } = await import("../cli-errors.js");
      throw new HardkasCliError("LOCALNET_STOP_FAILED", `docker stop ${name} failed: ${firstLine(detail)}`);
    }
  }
  const after = await toccataContainerState(name);
  if (after.up) {
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError("LOCALNET_STOP_FAILED", `${name} is still ${after.state} after docker stop`);
  }
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/).find((l) => l.trim()) ?? "unknown error";
}

export async function runLocalnetStatus(opts: LocalnetStatusOptions): Promise<void> {
  const node = await detectToccataNode(!!opts.json);
  const miner = await inspectDockerContainer(TOCCATA_MINER_CONTAINER);
  const identity = await verifyNodeIdentity();

  const payload = {
    schema: HardkasSchemas.LocalnetStatusV1,
    profile: TOCCATA_PROFILE,
    node,
    identity,
    miner,
    simulationLevels: {
      artifactCoherence: "READY",
      runtimeOutcome: "PARTIAL",
      vmConsensusEquivalence: "NOT_CLAIMED"
    }
  };

  if (opts.json) {
    getOutput().writeJson(payload);
    return;
  }

  UI.header("HardKAS Toccata Localnet");
  UI.info(`Node:  ${node.ready ? "TOCCATA_NODE_READY" : "TOCCATA_NODE_UNAVAILABLE"}`);
  UI.info(`Miner: ${miner.running ? "TOCCATA_MINER_RUNNING" : "TOCCATA_MINER_STOPPED"}`);
  // CA-TX-04: the digest shown is the one observed on the container (absent when none was), not the expected one
  const observedDigest = identity.observedImageDigest ? `${identity.observedImageDigest.slice(0, 19)}…` : "no container observed";
  UI.info(`Identity: ${identity.verified ? "VERIFIED" : "UNVERIFIED"} ${identity.kind}${identity.custom ? " CUSTOM BUILD (not the official release)" : ""} (${TOCCATA_NODE_CONTAINER}, observed ${observedDigest})`);
  for (const problem of identity.problems) UI.info(`  - ${problem}`);
  if (node.serverVersion) UI.info(`Version: ${node.serverVersion}`);
  if (node.virtualDaaScore) UI.info(`DAA: ${node.virtualDaaScore}`);
}

export async function runLocalnetFund(opts: LocalnetFundOptions): Promise<void> {
  const profile = opts.profile || TOCCATA_PROFILE;
  if (profile !== TOCCATA_PROFILE) {
    throw new Error(`Unsupported localnet funding profile: ${profile}`);
  }
  if (opts.keepMiner && opts.stopMiner) {
    const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "LOCALNET_FUND_MINER_FLAGS_CONFLICT",
      "--keep-miner and --stop-miner are mutually exclusive: keep mining to the funded account, or leave the chain stopped.",
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }
  if (opts.keepMiner && opts.treasury) {
    const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "LOCALNET_FUND_MINER_FLAGS_CONFLICT",
      "--keep-miner and --treasury are mutually exclusive: treasury distribution transfers a fixed amount and never keeps mining to the recipient.",
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }

  const { config } = await loadHardkasConfig({});
  let address: string;

  // ENFORCE EXECUTION GUARD FOR FUNDING
  const { assertExecutionCompatibility } = await import("@hardkas/core");
  const target = {
    mode: "localnet",
    domain: "kaspa-l1",
    network: "simnet"
  } as const;

  const { resolveHardkasAccount } = await import("@hardkas/accounts");
  let account;
  try {
    account = resolveHardkasAccount({ nameOrAddress: opts.identifier, config, executionTarget: target });
    address = account.address || opts.identifier;
  } catch {
    address = opts.identifier;
  }

  if (account) {
    assertExecutionCompatibility({
      operation: "fund",
      target,
      account: {
        kind: account.kind,
        network: (account as any).network,
        executionMode: (account as any).executionMode
      }
    });
  } else {
    // If it was just a string literal that wasn't resolved to a HardkasAccount
    if (!address.startsWith("kaspasim:")) {
      throw new Error("TOCCATA_FUNDING_REQUIRES_SIMNET_ADDRESS: " + address);
    }
  }

  // The miner joins the node's namespace by container name, so the node must
  // first prove it is the canonical one.
  await requireNodeIdentity();

  if (opts.treasury) {
    const { runLocalnetFundTreasury, DEFAULT_LOCALNET_SEED_AMOUNT_SOMPI } = await import("./localnet-treasury.js");
    await runLocalnetFundTreasury({
      address,
      identifier: opts.identifier,
      amountSompi: opts.amountSompi ?? DEFAULT_LOCALNET_SEED_AMOUNT_SOMPI,
      profile,
      timeoutMs: opts.timeoutMs ?? 300000,
      stopMiner: !!opts.stopMiner,
      json: !!opts.json,
      workspaceRoot: opts.workspaceRoot || process.cwd()
    });
    return;
  }
  // LOCALNET-FUND-BOUNDED-READ-1: every read below takes the total from the node's balance and the immature part from
  // the coinbase-maturity window of the chain, never the list of the address's UTXOs (see localnet-funding-state.ts).
  const reader = createFundingStateReader(address, getCoinbaseMaturity("simnet"));
  // the chain first: if a miner still pays this address, the target below leans high, never short of the amount
  const before = await getAddressFundingState(reader, "dag-then-balance", !!opts.json);
  await restartToccataMiner(address);

  const { Hardkas } = await import("@hardkas/sdk");
  const sdk = await Hardkas.create({
    cwd: opts.workspaceRoot || process.cwd(),
    network: "simnet"
  });

  const timeoutMs = opts.timeoutMs ?? 300000;
  const targetAmount = opts.amountSompi
    ? before.matureBalanceSompi + opts.amountSompi
    : before.matureBalanceSompi + 1n; // wait for any increase

  // RESOURCE-LIFECYCLE-1 (RL-I1/RL-I3): the SDK opened above is released once the wait and the settling are done,
  // whatever they end with.
  try {
    let failed: unknown;
    try {
      // not the SDK's waitForSpendableFunding: it lists every UTXO of the address on each poll
      await waitForMatureFunding(sdk.rpc, reader, {
        minSpendableSompi: targetAmount,
        timeoutMs
      });
    } catch (e: any) {
      if (e?.code !== "LOCALNET_FUND_MATURITY_TIMEOUT") failed = e;
    }
    if (failed !== undefined) {
      // re-audit 2026-11-14 F5: a failure keeps its own error (the settle wait that followed could replace it with
      // UTXO_SET_NOT_STABLE; with no result to measure there is nothing to settle for) and leaves no stopped chain
      // behind: the recipient's miner is stopped and the liveness miner restarted unless --stop-miner.
      if (!opts.keepMiner) {
        await stopToccataMiner().catch(() => undefined);
        if (!opts.stopMiner) {
          await livenessMinerRewardAddress()
            .then((liveness) => restartToccataMiner(liveness))
            .catch(() => undefined);
        }
      }
      throw failed;
    }
    if (!opts.keepMiner) {
      await stopToccataMiner();
      await waitForFundingSpendability(sdk.rpc, reader, { minSpendableSompi: targetAmount });
    }
  } finally {
    await sdk.close();
  }

  // the total first: what is reported as mature is never above what the node holds as mature
  const current = await getAddressFundingState(reader, "balance-then-dag", !!opts.json);

  const status =
    current.matureBalanceSompi > before.matureBalanceSompi
      ? "TOCCATA_ACCOUNT_FUNDED"
      : "TOCCATA_FUNDING_PENDING_MATURITY";

  // FUND-LIVENESS-1 (AUD-16): after fund the localnet keeps producing blocks unless --stop-miner. The result above
  // was measured on the stopped, settled chain; only now does a miner start again, and it never rewards the funded
  // account: its coinbase goes to an address nobody controls.
  let minerRewardAddress: string | undefined = opts.keepMiner ? address : undefined;
  if (!opts.keepMiner && !opts.stopMiner) {
    minerRewardAddress = await livenessMinerRewardAddress();
    await restartToccataMiner(minerRewardAddress);
  }

  const payload = {
    schema: HardkasSchemas.LocalnetFundingV1,
    profile,
    status,
    address,
    before,
    after: current,
    miner: await inspectDockerContainer(TOCCATA_MINER_CONTAINER),
    ...(minerRewardAddress ? { minerRewardAddress } : {})
  };

  if (opts.json) {
    getOutput().writeJson(payload);
    return;
  }

  if (status === "TOCCATA_ACCOUNT_FUNDED") {
    UI.success(status);
  } else {
    UI.warning(status);
  }
  UI.info(`Address: ${address}`);
  UI.info(`Mature balance: ${current.matureBalanceSompi.toString()} sompi`);
  UI.info(
    opts.stopMiner
      ? "Miner: stopped (--stop-miner): no new blocks until you mine again"
      : opts.keepMiner
        ? "Miner: still mining to this account (--keep-miner)"
        : "Miner: running for block production; its rewards go to an unspendable address"
  );
  if (opts.keepMiner) UI.warning(KEEP_MINER_UTXO_GROWTH_WARNING);
}

/**
 * RPC-RESPONSE-TOO-LARGE-1 (LFU, option E: warn, the meaning of --keep-miner unchanged): each block mined to the account
 * adds about one coinbase UTXO, and HardKAS reads at most about 277,000 UTXOs of one address (100 MiB per RPC message).
 * At the default miner throttle (~36 blocks/s, measured 3-oct-2026) that is about 2 hours of mining.
 */
export const KEEP_MINER_UTXO_GROWTH_WARNING =
  "--keep-miner: every block mined to this account adds about one UTXO to it. HardKAS reads at most about 277,000 UTXOs of one " +
  "address (100 MiB per RPC message), about 2 hours of mining at the default miner throttle; past that, the commands that read " +
  "this account's UTXO list (tx plan, accounts consolidate, rpc utxos) fail with RPC_RESPONSE_TOO_LARGE. Run `localnet fund` " +
  "without --keep-miner to move the miner's rewards off this account.";

/**
 * Reward address of the liveness miner `localnet fund` leaves running (FUND-LIVENESS-1): P2SH of the one-byte script
 * OP_RETURN. Spending it means revealing that script, whose execution always fails, so its coinbase is spendable by
 * nobody: no account, key or secret exists. Built from the pinned SDK, never hard-coded.
 */
export async function livenessMinerRewardAddress(): Promise<string> {
  const { loadKaspaWasm } = await import("@hardkas/accounts");
  const k = await loadKaspaWasm();
  const redeemScript = new k.ScriptBuilder().addOp(k.Opcodes.OpReturn).toString();
  return k.addressFromScriptPublicKey(k.payToScriptHashScript(redeemScript), "simnet").toString();
}

interface VirtualFingerprint {
  virtualDaaScore: bigint;
  virtualParentHashes: string[];
  sink: string;
  hash: string;
}

async function getVirtualFingerprint(rpc: any): Promise<VirtualFingerprint> {
  const dagInfo = await rpc.getBlockDagInfo();
  const virtualDaaScore = BigInt(dagInfo.virtualDaaScore || 0);
  const virtualParentHashes = [...(dagInfo.virtualParentHashes || [])].sort();
  const sink = dagInfo.sink || dagInfo.sinkHash || "";

  const canonical = JSON.stringify({
    virtualDaaScore: virtualDaaScore.toString(),
    virtualParentHashes,
    sink
  });
  const hash = sha256hex(canonical);

  return { virtualDaaScore, virtualParentHashes, sink, hash };
}

/** The SDK wait's tolerance over coinbase maturity for DAG merge propagation (packages/sdk/src/utxos.ts), kept here. */
const FUNDING_WAIT_MARGIN_DAA = 10n;

/**
 * Waits until the address's mature balance reaches `minSpendableSompi`. The contract of the SDK's
 * waitForSpendableFunding that fund used before (a poll every 2 s, +10 DAA over coinbase maturity, read errors retried
 * except a mainnet refusal, LOCALNET_FUND_MATURITY_TIMEOUT at the deadline), without listing the address's UTXOs
 * (LOCALNET-FUND-BOUNDED-READ-1). The total first, so the wait never ends on a mature balance the node does not hold.
 */
export async function waitForMatureFunding(
  rpc: FundingStateRpc,
  reader: FundingStateReader,
  opts: { minSpendableSompi: bigint; timeoutMs: number; pollIntervalMs?: number }
): Promise<void> {
  const deadline = Date.now() + opts.timeoutMs;
  const interval = opts.pollIntervalMs ?? 2000;
  let lastObservedState: Record<string, string> | undefined;
  while (Date.now() < deadline) {
    try {
      const s = await reader.read(rpc, { order: "balance-then-dag", marginDaa: FUNDING_WAIT_MARGIN_DAA });
      lastObservedState = {
        matureValue: s.matureBalanceSompi.toString(),
        required: opts.minSpendableSompi.toString(),
        virtualDaaScore: s.virtualDaaScore.toString()
      };
      if (s.matureBalanceSompi >= opts.minSpendableSompi) return;
    } catch (e: any) {
      if (/^MAINNET_(CONNECTION|SIGNING|BROADCAST)_DISABLED$/.test(String(e?.code ?? ""))) throw e;
      lastObservedState = { error: e?.message || String(e) };
    }
    await sleep(interval);
  }
  throw Object.assign(new Error("Timeout waiting for spendable funding"), { code: "LOCALNET_FUND_MATURITY_TIMEOUT", lastObservedState });
}

/**
 * B1 (audit 2026-11-13): how long the chain may take to settle when the caller has no time of its own left, or names none. A
 * settle normally takes a few seconds once the miner is stopped; this only bounds the case where it never happens.
 */
export const DEFAULT_DAG_SETTLE_TIMEOUT_MS = 60_000;

async function dagSettleTimeout(timeoutMs: number, last: VirtualFingerprint | null): Promise<Error> {
  const { HardkasCliError } = await import("../cli-errors.js");
  const why = !last
    ? "the node gave no virtual state"
    : last.virtualDaaScore === 0n
      ? "the node reports virtual DAA score 0: no block has been mined on this chain (the miner produced none)"
      : `its virtual state was still changing (last virtual DAA score ${last.virtualDaaScore}): something is still producing blocks`;
  return new HardkasCliError(
    "LOCALNET_DAG_SETTLE_TIMEOUT",
    `The localnet chain did not settle within ${Math.ceil(timeoutMs / 1000)} s: ${why}.`
  );
}

/**
 * Waits until the virtual DAG reports the same state on `stablePolls` consecutive polls (with a virtual DAA score above
 * 0). B1 (audit 2026-11-13): bounded by `timeoutMs` (default DEFAULT_DAG_SETTLE_TIMEOUT_MS); past it, LOCALNET_DAG_SETTLE_TIMEOUT.
 * It used to loop forever on a chain that never settles (a miner still running) or never started (virtual DAA 0).
 */
export async function waitForVirtualDagSettle(
  rpc: any,
  opts?: { stablePolls?: number; pollIntervalMs?: number; timeoutMs?: number }
): Promise<VirtualFingerprint> {
  const REQUIRED = opts?.stablePolls ?? 3;
  const INTERVAL = opts?.pollIntervalMs ?? 300;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_DAG_SETTLE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  let lastHash = "";
  let stableCount = 0;
  let lastFingerprint: VirtualFingerprint | null = null;

  while (stableCount < REQUIRED) {
    if (lastFingerprint !== null && Date.now() >= deadline) throw await dagSettleTimeout(timeoutMs, lastFingerprint);
    const fp = await getVirtualFingerprint(rpc);
    if (fp.hash === lastHash && fp.virtualDaaScore > 0n) {
      stableCount++;
    } else {
      lastHash = fp.hash;
      stableCount = 0;
    }
    lastFingerprint = fp;
    await new Promise(r => setTimeout(r, INTERVAL));
  }

  return lastFingerprint!;
}

async function waitForFundingSpendability(
  rpc: FundingStateRpc,
  reader: FundingStateReader,
  opts: {
    minSpendableSompi?: bigint;
    stablePolls?: number;
    pollIntervalMs?: number;
    /** B1 (audit 2026-11-13): the whole wait is bounded (default DEFAULT_DAG_SETTLE_TIMEOUT_MS); it used to have no deadline. */
    timeoutMs?: number;
  }
): Promise<{ virtualFingerprint: VirtualFingerprint; spendableSompi: bigint }> {
  const REQUIRED = opts.stablePolls ?? 3;
  const INTERVAL = opts.pollIntervalMs ?? 500;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DAG_SETTLE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());

  let stableCount = 0;
  let lastKey = "";
  let state: FundingSnapshot | undefined;

  // Phase 1: Virtual DAG convergence (initial)
  let vfp = await waitForVirtualDagSettle(rpc, { timeoutMs: remaining() });

  // Phase 2: the address's funding state converges (its UTXO index entries have caught up with the settled chain).
  // LOCALNET-FUND-BOUNDED-READ-1: its balance and the immature coinbases of the chain, not the list of its UTXOs.
  while (stableCount < REQUIRED) {
    if (state !== undefined && Date.now() >= deadline) {
      // B1: an address whose balance stays 0 (the miner produced nothing for it) never converged and used to hang here
      const { HardkasCliError } = await import("../cli-errors.js");
      throw new HardkasCliError(
        "UTXO_SET_NOT_STABLE",
        `UTXO_SET_NOT_STABLE: the funding of ${reader.address} did not converge within ${Math.ceil(timeoutMs / 1000)} s. ` +
          `balance=${state.balanceSompi.toString()} immature_coinbase=${state.immatureCoinbaseSompi.toString()} ` +
          `virtualDaaScore=${state.virtualDaaScore.toString()}`
      );
    }
    state = await reader.read(rpc, { order: "balance-then-dag" });
    const key = `${state.sink}|${state.virtualDaaScore}|${state.balanceSompi}|${state.immatureCoinbaseSompi}`;

    if (key === lastKey && state.balanceSompi > 0n) {
      stableCount++;
    } else {
      lastKey = key;
      stableCount = 0;
    }

    // Check if virtual state shifted during the convergence
    const currentVfp = await waitForVirtualDagSettle(rpc, { timeoutMs: remaining() });
    if (currentVfp.hash !== vfp.hash) {
      // Restart convergence cycle
      vfp = currentVfp;
      lastKey = "";
      stableCount = 0;
    }

    if (stableCount < REQUIRED) {
      await new Promise(r => setTimeout(r, INTERVAL));
    }
  }

  // Phase 3: Maturity on the converged state (its own virtualDaaScore: the settled one)
  const spendableSompi = state!.matureBalanceSompi;

  if (opts.minSpendableSompi && spendableSompi < opts.minSpendableSompi) {
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "UTXO_SET_NOT_STABLE",
      `UTXO_SET_NOT_STABLE: the funding of ${reader.address} did not converge to the required spendable amount. ` +
        `spendable=${spendableSompi.toString()} required=${opts.minSpendableSompi.toString()} ` +
        `immature_coinbase=${state!.immatureCoinbaseSompi.toString()} virtualDaaScore=${state!.virtualDaaScore.toString()}`
    );
  }

  return {
    virtualFingerprint: vfp,
    spendableSompi
  };
}

export async function runLocalnetFork(opts: {
  network: string;
  addresses: string[];
  atDaaScore?: string;
  outputPath?: string;
  workspaceRoot?: string;
}): Promise<void> {
  const wsRoot = opts.workspaceRoot || process.cwd();
  UI.header(`HardKAS Localnet Fork`);

  const { config } = await loadHardkasConfig();
  // MB-01: spawning a local fork node on mainnet is permanently forbidden
  const { refuseMainnetNodeManagement } = await import("../mainnet-guard.js");
  refuseMainnetNodeManagement(config as any, [opts.network], "localnet fork");
  const { target } = resolveExecutionTarget({ config, network: opts.network });

  if (target.kind === "simulated") {
    // L1-CORE-1 B4: refused untyped (UNKNOWN_ERROR); it is a usage error, decided before anything is contacted
    const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "LOCALNET_FORK_SOURCE_SIMULATED",
      `'${opts.network}' is the simulator: it runs no node to fork UTXOs from. Fork from a node network (e.g. --network simnet). Nothing was contacted or written.`,
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }

  // L1-CORE-1 B4: the endpoint came from the target's rpcUrl, and a network that declares none (a public one) was refused
  // untyped with a wrong hint ("the node might still be starting"). It is the endpoint authority's now
  // (TESTNET-PORT-COLLISION-1): the declared endpoint, else a local network's default, else NETWORK_ENDPOINT_REQUIRED,
  // before any connection.
  const rpcUrl = resolveNodeEndpoint({ config, networkId: opts.network }).url;

  UI.info(`Forking from: ${opts.network} (${rpcUrl})`);
  if (opts.addresses.length > 0) {
    UI.info(`Addresses: ${opts.addresses.join(", ")}`);
  } else {
    UI.warning("No addresses specified. Forked state will be empty.");
  }

  // NODE-NETWORK-IDENTITY-1: UTXOs are forked from a node only if it says it serves the named network
  const client = new JsonWrpcKaspaClient({ rpcUrl, expectedNetworkId: opts.network });
  try {
    await withLock(
      {
        rootDir: wsRoot,
        name: "workspace",
        command: "hardkas localnet fork"
      },
      async () => {
        const state = await forkFromNetwork(client, {
          network: opts.network,
          rpcUrl,
          addresses: opts.addresses,
          ...(opts.atDaaScore ? { atDaaScore: opts.atDaaScore } : {})
        });

        const outputPath = opts.outputPath
          ? resolve(opts.outputPath)
          : resolve(wsRoot, ".hardkas", "localnet.json");

        await saveLocalnetState(state, outputPath);

        UI.success(`Forked state saved to: ${outputPath}`);
        UI.info(`DAA Score: ${state.daaScore}`);
        UI.info(`UTXOs: ${state.utxos.length}`);
      }
    );
  } catch (e: unknown) {
    if (((e as any).name) === "HardkasCliError") throw e;
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError("FORKING_FAILED", `Forking failed: ${((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e))}`, {
      exitCode: 1,
      cause: e
    });
  } finally {
    await client.close();
  }
}

/**
 * True only when the Toccata node container HardKAS manages is actually running.
 *
 * A live RPC on the Toccata port is not proof of ownership: any kaspad bound to it
 * answers identically. Ownership must be asserted against Docker, otherwise
 * `localnet start` reports READY for a node it did not start and cannot fund,
 * since `localnet fund` attaches the miner by container name.
 */
async function isManagedNodeRunning(): Promise<boolean> {
  try {
    const { stdout } = await execa("docker", [
      "inspect",
      "-f",
      "{{.State.Running}}",
      TOCCATA_NODE_CONTAINER
    ], { timeout: DOCKER_PROBE_TIMEOUT_MS });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function detectToccataNode(quiet = false) {
  const client = new JsonWrpcKaspaClient({ rpcUrl: TOCCATA_RPC_URL, timeoutMs: 3000 });
  try {
    const { server, info } = await withOptionalSilentConsole(quiet, async () => ({
      server: await client.getServerInfo(),
      info: await client.getInfo()
    }));
    await client.close();
    const serverNetworkId = String(server.networkId || "");
    return {
      ready: true,
      rpcUrl: TOCCATA_RPC_URL,
      networkId:
        serverNetworkId === "unknown"
          ? "simnet"
          : server.networkId || info.networkId || "simnet",
      serverVersion: server.serverVersion || info.serverVersion,
      isSynced: server.isSynced ?? info.isSynced,
      virtualDaaScore: info.virtualDaaScore?.toString()
    };
  } catch (error: unknown) {
    await client.close().catch(() => {});
    return {
      ready: false,
      rpcUrl: TOCCATA_RPC_URL,
      lastError: (error instanceof Error ? error.message : String(error))
    };
  }
}



/**
 * `docker run` arguments of the companion miner.
 *
 * Demo-ready: the miner is rate-limited with the upstream cpuminer's own `--throttle` ("for
 * development testing"), exactly as the repo's real-node harnesses already run it
 * (scripts/toccata-gauntlet.mjs, test-gauntlet/real-node/silver-e2e.mjs). Unthrottled, one
 * CPU thread on simnet outruns the node: consecutive reads of the mining address return
 * different coinbase outpoints, and a plan built on one of them can be refused as an orphan
 * seconds later (seen with `localnet fund --keep-miner`). HARNESS-LOCAL knob
 * (`HARDKAS_TOCCATA_MINER_THROTTLE_MS`, default 5 ms, "0" disables): not a Kaspa or Toccata
 * parameter, not evidence of anything about consensus, and not part of any capability claim.
 */
export function toccataMinerArgs(address: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const requested = env.HARDKAS_TOCCATA_MINER_THROTTLE_MS;
  const throttle = requested !== undefined && /^\d+$/.test(requested) ? requested : "5";
  return [
    "run",
    "-d",
    "--name",
    TOCCATA_MINER_CONTAINER,
    "--network",
    `container:${TOCCATA_NODE_CONTAINER}`,
    OFFICIAL_MINER_IMAGE,
    "-a",
    address,
    "-s",
    "127.0.0.1",
    "-p",
    String(CANONICAL_LOCALNET.ports.rpc),
    "--mine-when-not-synced",
    "-t",
    "1",
    ...(throttle !== "0" ? ["--throttle", throttle] : [])
  ];
}

export async function restartToccataMiner(address: string) {
  await execa("docker", ["rm", "-f", TOCCATA_MINER_CONTAINER]).catch(() => {});
  await execa("docker", toccataMinerArgs(address));
}

/**
 * B1 (audit 2026-11-13): verified like the node's stop (stopToccataContainerVerified): a miner Docker cannot stop, or one still
 * up after `docker stop`, is LOCALNET_STOP_FAILED (Docker unreachable: LOCALNET_DOCKER_UNAVAILABLE). A miner that does
 * not exist is stopped. Every error used to be swallowed, so a miner still running made the settle that follows wait forever.
 */
export async function stopToccataMiner() {
  await stopToccataContainerVerified(TOCCATA_MINER_CONTAINER);
}

export async function inspectDockerContainer(name: string) {
  try {
    const { stdout } = await execa("docker", [
      "inspect",
      "--format",
      "{{.State.Status}}|{{.Config.Image}}|{{.Name}}",
      name
    ], { timeout: DOCKER_PROBE_TIMEOUT_MS });
    const [status, image, rawName] = stdout.trim().split("|");
    return {
      exists: true,
      running: status === "running",
      status,
      image,
      name: rawName?.replace(/^\//, "") || name
    };
  } catch {
    return {
      exists: false,
      running: false,
      status: "not-found",
      image: OFFICIAL_MINER_IMAGE,
      name
    };
  }
}

/**
 * The `before` / `after` record of `localnet fund`. LOCALNET-FUND-BOUNDED-READ-1: the node's balance of the address
 * and the coinbase-maturity window of its chain, a bounded number of small requests whatever the address holds; it
 * used to list every UTXO of the address, a read that cannot finish on a localnet that has mined to it for long.
 */
export async function getAddressFundingState(reader: FundingStateReader, order: FundingReadOrder, quiet = false): Promise<FundingStateJson> {
  const client = new JsonWrpcKaspaClient({ rpcUrl: TOCCATA_RPC_URL, timeoutMs: 10000 });
  try {
    return fundingStateJson(await withOptionalSilentConsole(quiet, () => reader.read(client, { order })));
  } finally {
    await client.close().catch(() => {});
  }
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bigintReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}

export async function withOptionalSilentConsole<T>(
  quiet: boolean,
  fn: () => Promise<T>
): Promise<T> {
  if (!quiet) return fn();
  const originalLog = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = originalLog;
  }
}
