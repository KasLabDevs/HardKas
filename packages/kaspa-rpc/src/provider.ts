import {
  KaspaRpcClient,
  KaspaNodeInfo,
  KaspaRpcHealth,
  KaspaAddressBalance,
  KaspaRpcUtxo,
  KaspaSubmitTransactionResult,
  MempoolEntry,
  BlockDagInfo,
  ServerInfo,
  KaspaRpcTransaction,
  SubmitTransactionOptions
} from "./index.js";
import { RpcUnavailableError, RpcError, isRpcRequestNotSentError } from "./errors.js";
import { isBroadcastMethod } from "./upstream/session.js";

export interface LoadBalancerOptions {
  strategy: "round-robin" | "failover";
}

/**
 * P1 (review of MAINNET-ONE-DOOR-1, 2026-12-06) · a refusal by policy: a mainnet rule (`MAINNET_DIRECT_SUBMIT_REFUSED`,
 * `MAINNET_BROADCAST_DISABLED`, any `MAINNET_*` code) or the read-only official client. It is raised before the
 * transport, so it is marked as not sent, but it is no transport failure: another node is never asked instead.
 */
function isPolicyRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && (/^MAINNET_[A-Z0-9_]+$/.test(code) || code === "OFFICIAL_RPC_FACTORY_READ_ONLY");
}

export class LoadBalancedRpcProvider implements KaspaRpcClient {
  private currentIndex = 0;
  /** MB-12: index of the most recent node that answered a check/read, pinned so a follow-up submit targets the SAME node even under round-robin. */
  private lastCheckedIndex: number | undefined;
  private checkHealthInterval?: NodeJS.Timeout;

  public readonly capabilities = {
    virtualChainFromBlockV2: 'compatibility' as const
  };

  constructor(
    private readonly clients: KaspaRpcClient[],
    private readonly options: LoadBalancerOptions = { strategy: "failover" }
  ) {
    if (clients.length === 0) {
      throw new Error("LoadBalancedRpcProvider requires at least one client");
    }
  }

  async call<TResponse = unknown>(method: string, params?: unknown): Promise<TResponse> {
    if (isBroadcastMethod(method)) return this.broadcastWithoutFailover((c) => c.call<TResponse>(method, params));
    return this.withFailover((c) => c.call<TResponse>(method, params));
  }

  async getInfo(): Promise<KaspaNodeInfo> {
    return this.withFailover((c) => c.getInfo());
  }

  async healthCheck(): Promise<KaspaRpcHealth> {
    const healths = await Promise.all(this.clients.map((c) => c.healthCheck()));
    const primaryHealth = healths[this.currentIndex]!;

    const allHealthy = healths.every((h) => h.status === "healthy");
    const anyHealthy = healths.some(
      (h) => h.status === "healthy" || h.status === "degraded"
    );

    return {
      endpoint: `LoadBalancedProvider(${this.clients.length} nodes)`,
      status: allHealthy ? "healthy" : anyHealthy ? "degraded" : "unreachable",
      latencyMs: primaryHealth.latencyMs,
      lastError: primaryHealth.lastError,
      retries: healths.reduce((sum, h) => sum + (h.retries || 0), 0),
      circuitState: primaryHealth.circuitState,
      stale: healths.some((h) => h.stale),
      info: primaryHealth.info,
      reachable: anyHealthy
    };
  }

  async getBalanceByAddress(address: string): Promise<KaspaAddressBalance> {
    return this.withFailover((c) => c.getBalanceByAddress(address));
  }

  async getUtxosByAddress(address: string): Promise<KaspaRpcUtxo[]> {
    return this.withFailover((c) => c.getUtxosByAddress(address));
  }

  async getUtxosByAddresses(addresses: string[]): Promise<any> {
    return this.withFailover((c) => c.getUtxosByAddresses(addresses));
  }

  async getBlocks(options?: { includeBlocks?: boolean; includeTransactions?: boolean }): Promise<any> {
    return this.withFailover((c) => c.getBlocks(options));
  }

  async submitTransaction(transaction: KaspaRpcTransaction, options?: SubmitTransactionOptions): Promise<KaspaSubmitTransactionResult> {
    return this.broadcastWithoutFailover((c) => c.submitTransaction(transaction, options));
  }

  async getMempoolEntry(txId: string): Promise<MempoolEntry | null> {
    return this.withFailover((c) => c.getMempoolEntry(txId));
  }

  async checkMempoolPresence(txId: string): Promise<{ status: 'present' } | { status: 'absent' }> {
    return this.withFailover((c) => c.checkMempoolPresence(txId));
  }

  async getTransaction(txId: string): Promise<unknown | null> {
    return this.withFailover((c) => c.getTransaction(txId));
  }

  async getBlockDagInfo(): Promise<BlockDagInfo> {
    return this.withFailover((c) => c.getBlockDagInfo());
  }

  async getServerInfo(): Promise<ServerInfo> {
    return this.withFailover((c) => c.getServerInfo());
  }

  async getMempoolEntries(options?: any): Promise<any> {
    return this.withFailover((c) => c.getMempoolEntries(options));
  }

  async getMempoolEntriesByAddresses(options: any): Promise<any> {
    return this.withFailover((c) => c.getMempoolEntriesByAddresses(options));
  }

  async getFeeEstimate(): Promise<any> {
    return this.withFailover((c) => c.getFeeEstimate());
  }

  async getFeeEstimateExperimental(): Promise<any> {
    return this.withFailover((c) => c.getFeeEstimateExperimental());
  }

  async getCurrentNetwork(): Promise<any> {
    return this.withFailover((c) => c.getCurrentNetwork());
  }

  async getSyncStatus(): Promise<any> {
    return this.withFailover((c) => c.getSyncStatus());
  }

  async getVirtualSelectedParentBlueScore(): Promise<any> {
    return this.withFailover((c) => c.getVirtualSelectedParentBlueScore());
  }

  async getVirtualChainFromBlockV2(options: { startHash: string; dataVerbosityLevel?: import("./index.js").RpcDataVerbosityLevel; minConfirmationCount?: string }): Promise<any> {
    if (options.dataVerbosityLevel !== "NONE" && options.dataVerbosityLevel !== "LEGACY_RECOVERY" && options.dataVerbosityLevel !== undefined) {
      throw new RpcError(`dataVerbosityLevel '${options.dataVerbosityLevel}' is not supported by the legacy compatibility transport binding. Supported subsets: 'NONE' | 'LEGACY_RECOVERY'`, "RPC_CAPABILITY_UNSUPPORTED");
    }
    if (options.minConfirmationCount !== undefined && options.minConfirmationCount !== "0") {
      throw new RpcError("minConfirmationCount is not supported by the current transport binding", "RPC_CAPABILITY_UNSUPPORTED");
    }
    const payload = {
      startHash: options.startHash,
      includeAcceptedTransactionIds: options.dataVerbosityLevel === "LEGACY_RECOVERY"
    } as any;
    return this.withFailover((c) => c.getVirtualChainFromBlockV2(payload));
  }

  async getSinkBlueScore(): Promise<any> {
    return this.withFailover((c) => c.getSinkBlueScore());
  }

  async getHeaders(): Promise<any> {
    return this.withFailover((c) => c.getHeaders());
  }

  async close(): Promise<void> {
    await Promise.all(this.clients.map((c) => c.close()));
  }

  /**
   * MB-12: returns the currently pinned healthy client (the last one that successfully answered a read/check, else `currentIndex`),
   * and executes `fn` pinned to that single client so check + submit stay on one node.
   */
  async withPinnedClient<T>(fn: (client: KaspaRpcClient) => Promise<T>): Promise<T> {
    const pinnedIdx = this.lastCheckedIndex ?? this.currentIndex;
    const client = this.clients[pinnedIdx]!;
    return fn(client);
  }

  /**
   * RPC-SUBMIT-SAFETY-1 / MB-12: broadcast uses the pinned/last-checked node first (never stepping away from the node
   * that passed readiness/identity checks, even under round-robin) and fails over ONLY when the transport refuses BEFORE
   * sending (`isRpcRequestNotSentError`: no connection, open circuit, refused before transport). Any other failure —
   * a rejection, an unknown outcome — is final: another node is never asked to take a transaction the first one may hold.
   * P1: so is a refusal by policy (a mainnet rule, the read-only official client), with its own code.
   */
  private async broadcastWithoutFailover<T>(fn: (client: KaspaRpcClient) => Promise<T>): Promise<T> {
    const startIdx = this.lastCheckedIndex ?? this.currentIndex;
    let lastError: unknown;
    for (let i = 0; i < this.clients.length; i++) {
      const index = (startIdx + i) % this.clients.length;
      try {
        const result = await fn(this.clients[index]!);
        this.lastCheckedIndex = index;
        return result;
      } catch (error: unknown) {
        if (isPolicyRefusal(error) || !isRpcRequestNotSentError(error)) throw error;
        lastError = error;
      }
    }
    throw lastError ?? new RpcUnavailableError("All RPC endpoints failed");
  }

  private async withFailover<T>(fn: (client: KaspaRpcClient) => Promise<T>): Promise<T> {
    let lastError: any;

    // Try all clients starting from the current index
    for (let i = 0; i < this.clients.length; i++) {
      const index = (this.currentIndex + i) % this.clients.length;
      const client = this.clients[index]!;

      try {
        const result = await fn(client);

        this.lastCheckedIndex = index;
        // If successful and strategy is round-robin, move to next for next read call
        if (this.options.strategy === "round-robin") {
          this.currentIndex = (index + 1) % this.clients.length;
        } else {
          // If failover, keep using this index as it's healthy
          this.currentIndex = index;
        }

        return result;
      } catch (error: any) {
        lastError = error;
        // Continue to next client if this one is unavailable/timeout
      }
    }

    throw lastError || new RpcUnavailableError("All RPC endpoints failed");
  }
}
