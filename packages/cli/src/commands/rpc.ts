import { handleError } from "../ui.js";
import { Command } from "commander";
import { runRpcInfo } from "../runners/rpc-info-runner.js";
import { runRpcHealth } from "../runners/rpc-health-runner.js";
import { runRpcDag } from "../runners/rpc-dag-runner.js";
import { runRpcUtxos } from "../runners/rpc-utxos-runner.js";
import { runRpcMempool } from "../runners/rpc-mempool-runner.js";

import { nodeRpcUrl } from "@hardkas/core";
import { resolveRpcTarget, RPC_NETWORK_OPTION, INSECURE_TRANSPORT_OPTION } from "../runners/rpc-target.js";

// CANONICAL-RPC-URL: the help names the endpoint @hardkas/core declares canonical, never a copy.
const URL_OPTION = `Node wRPC endpoint (default: the canonical localnet, ${nodeRpcUrl()})`;

/**
 * INT9 · CLI-CONTRACT-2B B4: why `rpc health` is not ready, as one code — a node that cannot be reached is the same
 * RPC_CONNECTION_FAILED (or RPC_TIMEOUT) as on every other command; a node that answers but is not ready, RPC_NOT_READY.
 */
async function notReadyCode(error: unknown): Promise<string> {
  const text = String(error ?? "");
  // MAINNET POLICY / NODE_NETWORK_IDENTITY: preserve exact identity codes when checkKaspaRpcHealth caught them (the
  // transport's mainnet refusal comes only while MAINNET_CONNECTIONS_ENABLED is off)
  if (/MAINNET_CONNECTION_DISABLED/.test(text)) return "MAINNET_CONNECTION_DISABLED";
  if (/NODE_NETWORK_MISMATCH|serves [^,]+, not .+: HardKAS refuses/i.test(text)) return "NODE_NETWORK_MISMATCH";
  if (/NODE_NETWORK_UNKNOWN|did not say which network it serves/i.test(text)) return "NODE_NETWORK_UNKNOWN";
  const { classifyRpcError, transportCodeOf } = await import("../cli-errors.js");
  const kind = classifyRpcError(text);
  return kind === "CONNECTION_REFUSED" || kind === "TIMEOUT" ? transportCodeOf(kind) : "RPC_NOT_READY";
}

export function registerRpcCommands(program: Command) {
  const rpcCmd = program.command("rpc").description("Kaspa RPC diagnostics and queries");

  rpcCmd
    .command("info")
    .description("Show the node's network, version, sync state and UTXO index")
    .option("--url <url>", URL_OPTION)
    .option("--network <name>", RPC_NETWORK_OPTION)
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .option("--json", "Output as JSON", false)
    .action(async (options: { url?: string; network?: string; insecureTransport?: boolean; json: boolean }) => {
      const { getOutput } = await import("../output.js");
      const res = await runRpcInfo(await resolveRpcTarget(options));
      if (options.json) {
        getOutput().writeJson(
          res.info
            ? { ok: true, url: res.url, info: res.info }
            : { ok: false, code: "RPC_INFO_UNAVAILABLE", url: res.url, error: res.error, message: res.error }
        );
      } else {
        getOutput().writeLine(res.formatted);
      }
      if (!res.info) {
        // CLI-RUNTIME-CONTRACT-1: the verdict is typed (was an untyped "Command failed").
        const { HardkasCliError } = await import("../cli-errors.js");
        throw new HardkasCliError("RPC_INFO_UNAVAILABLE", `The node at ${res.url} did not answer: ${res.error ?? "unknown error"}`, { exitCode: 1 });
      }
    });

  rpcCmd
    .command("health")
    .description(`Check that a Kaspa node answers and is ready (default: the canonical localnet, ${nodeRpcUrl()}; --url or --network for another)`)
    .option("--url <url>", URL_OPTION)
    .option("--network <name>", RPC_NETWORK_OPTION)
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .option("--wait", "Wait until healthy")
    .option("--timeout <ms>", "With --wait: how long to wait in ms (default: 60000)")
    .option("--json", "Output as JSON", false)
    .action(async (options: { url?: string; network?: string; insecureTransport?: boolean; wait?: boolean; timeout?: string; json: boolean }) => {
      try {
        const { getOutput } = await import("../output.js");
        const res = await runRpcHealth({
          ...(await resolveRpcTarget(options)),
          wait: options.wait ?? false,
          timeout: options.timeout ? parseInt(options.timeout, 10) / 1000 : 60
        });
        if (options.json) {
          // CLI-RUNTIME-CONTRACT-1: the verdict carries `ok` (and a code when not ready); the
          // health fields are unchanged.
          getOutput().writeJson(
            res.result.ready ? { ok: true, ...res.result } : { ok: false, code: await notReadyCode(res.result.error), ...res.result }
          );
        } else {
          getOutput().writeLine(res.formatted);
        }
        if (!res.result.ready) {
          const { HardkasCliError } = await import("../cli-errors.js");
          throw new HardkasCliError(await notReadyCode(res.result.error), `The Kaspa RPC at ${res.result.endpoint ?? "the configured endpoint"} is not ready`, { exitCode: 1 });
        }
      } catch (e) {
        throw e;
      }
    });

  rpcCmd
    .command("doctor")
    .description("Probe RPC endpoints: TCP, wRPC connection, server and DAG info (http:// endpoints without port 18210 are probed as EVM JSON-RPC)")
    .option("--endpoints <urls...>", "Endpoints to probe, separated by spaces (commas are not split)")
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .action(async (options: { endpoints?: string[]; insecureTransport?: boolean }) => {
      const { runRpcDoctor } = await import("../runners/rpc-doctor-runner.js");
      try {
        const results = await runRpcDoctor(options);
        // D-09 (audit 2026-11-13): a diagnostic scripts can trust — exit 1 when any endpoint asked for is not ready (it exited 0
        // even when every endpoint failed). The report above is unchanged.
        const notReady = results.filter((r) => r.health.status !== "ready");
        if (notReady.length > 0) {
          const { HardkasCliError } = await import("../cli-errors.js");
          const { redactUrlCredentials } = await import("@hardkas/core");
          throw new HardkasCliError(
            "RPC_DOCTOR_NOT_READY",
            `${notReady.length} of ${results.length} endpoint(s) not ready: ${notReady.map((r) => `${redactUrlCredentials(r.url)} (${r.health.status})`).join(", ")}`,
            { exitCode: 1 }
          );
        }
      } catch (e) {
        handleError(e);
      }
    });

  rpcCmd
    .command("compare")
    .description(
      "Read several nodes side by side, read-only: identity, lag, the UTXOs of addresses, one look at a transaction. Differences the nodes' lag accounts for are lag, others disagreements (exit 1); when no node can be read, nothing is compared (exit 1, MULTINODE_NO_NODE_REACHABLE). Nothing is sent; agreement among nodes is not consensus validation"
    )
    .requiredOption("--endpoints <urls...>", "Node wRPC endpoints to read, separated by spaces (two or more; wss:// required on public networks)")
    .requiredOption("--network <id>", "The network every node must say it serves (e.g. simnet, testnet-10, mainnet); a node serving another is not read")
    .option("--address <addresses...>", "Compare the UTXOs of these addresses (privacy note: a batched query links addresses to your IP unless --isolate-addresses is set)")
    .option("--isolate-addresses", "Query one address per separate node connection instead of batching all addresses together", false)
    .option("--since <hash>", "With --tx: a chain block every node holds to look from (default: each node's pruning point)")
    .option("--tx <txId>", "Look at this transaction on every node")
    .option("--lag-threshold <daa>", "DAA score behind the most advanced synced node beyond which a node is lagging (default: 100)")
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .option("--json", "Output as JSON", false)
    .action(
      async (options: { endpoints: string[]; network: string; address?: string[]; isolateAddresses?: boolean; tx?: string; since?: string; lagThreshold?: string; insecureTransport?: boolean; json: boolean }) => {
        const { getOutput } = await import("../output.js");
        const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
        if (options.lagThreshold !== undefined && !/^\d+$/.test(options.lagThreshold)) {
          throw new HardkasCliError("MULTINODE_LAG_THRESHOLD_INVALID", `--lag-threshold '${options.lagThreshold}' is not a DAA score difference. Nothing was contacted.`, {
            exitCode: HardkasExitCode.USAGE_ERROR
          });
        }
        const { runRpcCompare, formatRpcCompare } = await import("../runners/rpc-compare-runner.js");
        const r = await runRpcCompare({
          endpoints: options.endpoints,
          network: options.network,
          ...(options.address ? { addresses: options.address } : {}),
          ...(options.isolateAddresses ? { isolateAddresses: true } : {}),
          ...(options.tx ? { txId: options.tx } : {}),
          ...(options.since ? { since: options.since } : {}),
          ...(options.lagThreshold !== undefined ? { lagThresholdDaa: BigInt(options.lagThreshold) } : {}),
          ...(options.insecureTransport ? { allowInsecureTransport: true } : {})
        });
        // ESCALÓN 2 · P13: a comparison in which no node answered compared nothing; it is never a success (it was ok:true,
        // exit 0). The nodes that failed are named, each with its reason; when nodes do answer, the report is unchanged.
        const unreachable = r.set.nodes.filter((n) => n.standing === "unreachable");
        const noneReached = r.set.nodes.length > 0 && unreachable.length === r.set.nodes.length;
        const code = noneReached
          ? "MULTINODE_NO_NODE_REACHABLE"
          : r.errors.length > 0
            ? r.errors[0]!.code
            : r.disagreements > 0
              ? "MULTINODE_DISAGREEMENT"
              : undefined;
        const message =
          code === "MULTINODE_NO_NODE_REACHABLE"
            ? `No node could be read, so nothing was compared: ${unreachable.map((n) => `${n.label} (${n.endpoint ?? "?"}): ${n.reasons.join("; ") || "unreachable"}`).join("; ")}. Nothing was sent.`
            : code === "MULTINODE_DISAGREEMENT"
              ? `${r.disagreements} disagreement(s) among the nodes (see the report). Nothing was sent.`
              : `${r.errors.map((e) => `${e.section}: ${e.message}`).join("; ")}`;
        if (options.json) {
          getOutput().writeJson({
            ok: code === undefined,
            ...(code ? { code } : {}),
            ...(noneReached ? { message, unreachable: unreachable.map((n) => n.label) } : {}),
            scope: r.set.scope,
            guarantee: r.set.guarantee,
            network: r.set.expectedNetwork,
            lagThresholdDaa: r.set.lagThresholdDaa,
            nodes: r.set.nodes,
            ...(r.set.reference ? { reference: r.set.reference } : {}),
            ...(r.utxos ? { utxos: r.utxos } : {}),
            ...(r.tx ? { tx: r.tx } : {}),
            ...(r.errors.length > 0 ? { errors: r.errors } : {})
          });
        } else {
          getOutput().writeLine(formatRpcCompare(r));
        }
        if (code) {
          // the report above is the outcome; the exit code says it found something to look at (or could not compare)
          throw new HardkasCliError(code, message, { exitCode: 1 });
        }
      }
    );

  rpcCmd
    .command("call <method>")
    .description(
      "Call any RPC method by name on the local node, for methods a CUSTOM node build adds (HARDKAS_KASPAD_IMAGE). Allowed only while the managed localnet runs a verified custom node: with the official node, use the typed commands"
    )
    .option("--params <json>", "The request params as a JSON object (default: {})")
    .option("--params-file <path>", "Read the params JSON object from a file instead (what a program calling hardkas uses, so no shell touches the quotes)")
    .option("--timeout <ms>", "How long to wait for the answer in ms (default: 15000)")
    .option("--json", "Output as JSON", false)
    .action(async (method: string, options: { params?: string; paramsFile?: string; timeout?: string; json: boolean }) => {
      const { getOutput } = await import("../output.js");
      const { runRpcCall } = await import("../runners/rpc-call-runner.js");
      const res = await runRpcCall({ method, params: options.params, paramsFile: options.paramsFile, timeoutMs: options.timeout ? parseInt(options.timeout, 10) : undefined });
      if (options.json) {
        getOutput().writeJson({ ok: true, url: res.url, method: res.method, custom: true, result: res.result });
      } else {
        // human mode only: the answer of an unknown method has no table to draw, so it is shown as indented JSON
        getOutput().writeLine(JSON.stringify(res.result, null, 2));
      }
    });

  rpcCmd
    .command("dag")
    .description("Show the node's DAG: network, virtual DAA score, sink and tips")
    .option("--url <url>", URL_OPTION)
    .option("--network <name>", RPC_NETWORK_OPTION)
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .option("--json", "Output as JSON", false)
    .action(async (options: { url?: string; network?: string; insecureTransport?: boolean; json: boolean }) => {
      const { getOutput } = await import("../output.js");
      const res = await runRpcDag(await resolveRpcTarget(options));
      if (options.json) {
        getOutput().writeJson({ ok: true, url: res.url, dag: res.dag });
      } else {
        getOutput().writeLine(res.formatted);
      }
    });

  rpcCmd
    .command("utxos <address>")
    .description("Show the UTXOs the node holds for an address")
    .option("--url <url>", URL_OPTION)
    .option("--network <name>", RPC_NETWORK_OPTION)
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .option("--json", "Output as JSON", false)
    .action(async (address: string, options: { url?: string; network?: string; insecureTransport?: boolean; json: boolean }) => {
      const { getOutput } = await import("../output.js");
      const res = await runRpcUtxos({ address, ...(await resolveRpcTarget(options)) });
      if (options.json) {
        getOutput().writeJson({
          ok: true,
          url: res.url,
          address: res.address,
          totalSompi: res.totalSompi,
          utxos: res.utxos.map((u) => ({
            outpoint: u.outpoint,
            address: u.address,
            amountSompi: u.amountSompi,
            scriptPublicKey: u.scriptPublicKey,
            blockDaaScore: u.blockDaaScore,
            isCoinbase: u.isCoinbase,
            ...(u.covenantId ? { covenantId: u.covenantId } : {})
          }))
        });
      } else {
        getOutput().writeLine(res.formatted);
      }
    });

  rpcCmd
    .command("mempool [txId]")
    .description("Look up a transaction in the node's mempool, or list what the mempool holds")
    .option("--url <url>", URL_OPTION)
    .option("--network <name>", RPC_NETWORK_OPTION)
    .option("--insecure-transport", INSECURE_TRANSPORT_OPTION, false)
    .option("--json", "Output as JSON", false)
    .action(async (txId: string | undefined, options: { url?: string; network?: string; insecureTransport?: boolean; json: boolean }) => {
      const { getOutput } = await import("../output.js");
      const res = await runRpcMempool({ txId, ...(await resolveRpcTarget(options)) });
      if (options.json) {
        getOutput().writeJson(
          res.txId !== undefined ? { ok: true, url: res.url, txId: res.txId, entry: res.entry } : { ok: true, url: res.url, entries: res.entries }
        );
      } else {
        getOutput().writeLine(res.formatted);
      }
    });
}
