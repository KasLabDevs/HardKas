import type {
  ExecutionMode,
  ExecutionDomain,
  HardkasExecutionTarget
} from "@hardkas/core";

export type {
  ExecutionMode,
  ExecutionDomain,
  HardkasExecutionTarget
};

export type HardkasTargetKind = "simulated" | "kaspa-node" | "kaspa-rpc" | "igra";

export type HardkasNetworkName = string;

export interface HardkasSimulatedTarget {
  kind: "simulated";
  description?: string;
  consensusParams?: {
    coinbaseMaturity?: bigint | number;
  };
}

export interface HardkasKaspaNodeTarget {
  kind: "kaspa-node";
  network: "mainnet" | "testnet-10" | "testnet-11" | "testnet-12" | "devnet" | "simnet";
  rpcUrl?: string;
  dataDir?: string;
  binaryPath?: string;
  description?: string;
  consensusParams?: {
    coinbaseMaturity?: bigint | number;
  };
  /** TX-FEE-GUARD-1: workspace limit on the TOTAL fee (sompi) of a transaction on this network, checked at plan, sign and send. */
  maxFeeSompi?: bigint | number | string;
  /** HK-09 / CA-TX-01: the highest fee RATE (sompi per gram) accepted from this network's node estimate; above it the plan is refused (FEE_RATE_ABOVE_BOUND). */
  maxFeeRate?: bigint | number | string;
  /** MB-06: explicitly allow plaintext ws:// / http:// on remote hosts (default: wss:// TLS required on public networks). */
  allowInsecureTransport?: boolean;
}

export interface HardkasKaspaRpcTarget {
  kind: "kaspa-rpc";
  network: "mainnet" | "testnet-10" | "testnet-11" | "testnet-12" | "devnet" | "simnet";
  rpcUrl: string;
  description?: string;
  consensusParams?: {
    coinbaseMaturity?: bigint | number;
  };
  /** TX-FEE-GUARD-1: workspace limit on the TOTAL fee (sompi) of a transaction on this network, checked at plan, sign and send. */
  maxFeeSompi?: bigint | number | string;
  /** HK-09 / CA-TX-01: the highest fee RATE (sompi per gram) accepted from this network's node estimate; above it the plan is refused (FEE_RATE_ABOVE_BOUND). */
  maxFeeRate?: bigint | number | string;
  /** MB-06: explicitly allow plaintext ws:// / http:// on remote hosts (default: wss:// TLS required on public networks). */
  allowInsecureTransport?: boolean;
}

export interface HardkasIgraTarget {
  kind: "igra";
  chainId: number;
  rpcUrl: string;
  currencySymbol?: "iKAS";
  description?: string;
}

export type HardkasNetworkTarget =
  | HardkasSimulatedTarget
  | HardkasKaspaNodeTarget
  | HardkasKaspaRpcTarget
  | HardkasIgraTarget;

export type HardkasAccountConfig =
  | { kind: "simulated"; address?: string }
  | { kind: "kaspa-private-key"; privateKeyEnv: string; address?: string }
  | { kind: "external-wallet"; walletId?: string; address?: string }
  | { kind: "evm-private-key"; privateKeyEnv: string; address?: string };

export interface HardkasConfig {
  execution?: HardkasExecutionTarget | {
    default: string;
    targets: Record<string, HardkasExecutionTarget>;
  };
  /**
   * @deprecated Use `execution` instead.
   */
  defaultNetwork?: HardkasNetworkName;
  network?: {
    default?: HardkasNetworkName;
    allowPublic?: boolean;
  };
  networks?: Record<HardkasNetworkName, HardkasNetworkTarget>;
  accounts?: Record<string, HardkasAccountConfig>;
  l2?: {
    networks?: Record<string, any>; // Will be refined in @hardkas/l2
  };
  /**
   * First-party extensions installed in the project are enabled by default; `false` keeps one from loading
   * (e.g. `extensions: { l2: false }`).
   */
  extensions?: Record<string, boolean>;
  experimental?: boolean;
  wasm?: {
    provider: "managed" | "local" | "release-asset";
    path?: string;
  };
  artifacts?: {
    deterministic?: boolean;
  };
  tasks?: Record<string, any>;
  plugins?: any[];
}

export interface LoadedHardkasConfig {
  path?: string;
  cwd: string;
  config: HardkasConfig;
}
