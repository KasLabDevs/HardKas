import { HardkasError, assertMainnetNodeManagementDisabled } from "@hardkas/core";
import type { KaspaNodeConfig, KaspaNodeRuntimeConfig } from "./types";

/**
 * MAINNET-PATH-AUDIT MB-01 · the network flags of a native kaspad, decided before anything is built. rusty-kaspad with no
 * network flag runs MAINNET, so every supported network names its flag explicitly and nothing defaults:
 *  - a mainnet spelling (`mainnet`, `mainnet-1`, `kaspa`, `kaspa-mainnet`, any case) is MAINNET_CONNECTION_DISABLED
 *    (HardKAS runs no mainnet node — permanently blocked even when Phase 1 read-only RPC connections are enabled);
 *  - `simnet` → `--simnet`, `devnet` → `--devnet`, `testnet` / `testnet-<n>` → `--testnet` (and `--netsuffix=<n>`);
 *  - any other name is NODE_NETWORK_UNSUPPORTED, as the Docker runner refuses one.
 */
export function kaspadNetworkFlags(network: unknown): string[] {
  assertMainnetNodeManagementDisabled([network], "node-runner (native kaspad)");
  const name = typeof network === "string" ? network : "";
  if (name === "simnet") return ["--simnet"];
  if (name === "devnet") return ["--devnet"];
  const testnet = /^testnet(?:-(\d+))?$/.exec(name);
  if (testnet) return testnet[1] ? ["--testnet", `--netsuffix=${testnet[1]}`] : ["--testnet"];
  throw new HardkasError(
    "NODE_NETWORK_UNSUPPORTED",
    `node-runner: network ${JSON.stringify(network)} is not one a native kaspad is started for (simnet, devnet, testnet-<n>). ` +
      `kaspad without a network flag runs mainnet, so nothing was started.`,
    { metadata: { network: typeof network === "string" ? network : String(network) } }
  );
}

export function buildKaspadArgs(
  config: KaspaNodeConfig,
  runtime: KaspaNodeRuntimeConfig
): string[] {
  // MB-01: the network first; nothing else is built for a refused one
  const networkFlags = kaspadNetworkFlags(config.network);
  const args: string[] = [
    `--appdir=${runtime.dataDir}`,
    `--rpclisten-json=${runtime.rpcListen}`,
    ...networkFlags
  ];

  if (config.p2pListen) {
    args.push(`--listen=${config.p2pListen}`);
  }

  if (config.enableUtxoIndex) {
    args.push("--utxoindex");
  }

  if (config.extraArgs) {
    args.push(...config.extraArgs);
  }

  return args;
}
