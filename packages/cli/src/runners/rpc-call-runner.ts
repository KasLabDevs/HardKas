import { readFile } from "node:fs/promises";
import { nodeRpcUrl, managedNodeExpectation } from "@hardkas/core";
import { verifyNodeIdentity } from "@hardkas/node-runner";
import { rawWrpcJsonCall, RawWrpcCallError, RAW_RPC_METHOD_NAME } from "@hardkas/kaspa-rpc";
import { HardkasCliError, HardkasExitCode } from "../cli-errors.js";

export interface RpcCallOptions {
  method: string;
  /** The params as JSON text (an object); default `{}`. */
  params?: string | undefined;
  /** A file holding the params JSON object (instead of params). */
  paramsFile?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface RpcCallResult {
  url: string;
  method: string;
  result: unknown;
}

/**
 * RPC-RAW-CALL-1: `hardkas rpc call <method>`, any method by name, for what a custom node build adds.
 *
 * Only the managed localnet, and only while it runs a CUSTOM node (HARDKAS_KASPAD_IMAGE) that proves its identity:
 * with the official node every method has its typed command, so this is refused (RPC_CALL_CUSTOM_NODE_ONLY). It never
 * takes another endpoint, so it never reaches a public network or mainnet. Nothing is checked before the bad input.
 */
export async function runRpcCall(opts: RpcCallOptions): Promise<RpcCallResult> {
  if (!RAW_RPC_METHOD_NAME.test(opts.method)) {
    throw new HardkasCliError("RPC_CALL_METHOD_INVALID", `'${opts.method}' is not an RPC method name (camelCase letters and digits, e.g. getServerInfo). Nothing was sent.`, {
      exitCode: HardkasExitCode.USAGE_ERROR
    });
  }
  if (opts.params !== undefined && opts.paramsFile !== undefined) {
    throw new HardkasCliError("RPC_CALL_PARAMS_INVALID", "Use --params or --params-file, not both. Nothing was sent.", { exitCode: HardkasExitCode.USAGE_ERROR });
  }
  if (opts.paramsFile !== undefined) {
    try {
      opts = { ...opts, params: (await readFile(opts.paramsFile, "utf8")).replace(/^\uFEFF/, "") };
    } catch (e: any) {
      throw new HardkasCliError("RPC_CALL_PARAMS_INVALID", `--params-file ${opts.paramsFile} could not be read: ${e?.message ?? e}. Nothing was sent.`, { exitCode: HardkasExitCode.USAGE_ERROR });
    }
  }
  let params: Record<string, unknown> = {};
  if (opts.params !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(opts.params);
    } catch (e: any) {
      throw new HardkasCliError("RPC_CALL_PARAMS_INVALID", `--params is not valid JSON: ${e?.message ?? e}. Nothing was sent.`, { exitCode: HardkasExitCode.USAGE_ERROR });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HardkasCliError("RPC_CALL_PARAMS_INVALID", "--params must be a JSON object, e.g. '{\"address\":\"...\"}'. Nothing was sent.", { exitCode: HardkasExitCode.USAGE_ERROR });
    }
    params = parsed as Record<string, unknown>;
  }
  if (opts.timeoutMs !== undefined && (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0)) {
    throw new HardkasCliError("RPC_CALL_TIMEOUT_INVALID", "--timeout must be a positive number of milliseconds. Nothing was sent.", { exitCode: HardkasExitCode.USAGE_ERROR });
  }

  const expected = managedNodeExpectation(process.env);
  if (expected.custom !== true) {
    throw new HardkasCliError(
      "RPC_CALL_CUSTOM_NODE_ONLY",
      "rpc call is for custom node builds only. The local node is the official release: use the typed commands (rpc info, rpc dag, rpc utxos, rpc mempool…). To use a custom node, set HARDKAS_KASPAD_IMAGE to its image pinned by digest and run 'hardkas localnet start'. Nothing was sent.",
      { exitCode: 1 }
    );
  }
  const identity = await verifyNodeIdentity({ expected });
  if (!identity.verified) {
    throw new HardkasCliError(
      "NODE_IDENTITY_UNVERIFIED",
      `The local node is not the custom node HARDKAS_KASPAD_IMAGE names (${expected.image}): ${identity.problems.join("; ")}. Start it with 'hardkas localnet start'. Nothing was sent.`,
      { exitCode: 1 }
    );
  }

  const url = nodeRpcUrl(expected);
  try {
    const { result } = await rawWrpcJsonCall(url, opts.method, params, opts.timeoutMs ?? 15_000);
    return { url, method: opts.method, result };
  } catch (e) {
    if (e instanceof RawWrpcCallError) throw new HardkasCliError(e.code, e.message, { exitCode: 1 });
    throw e;
  }
}
