import { KaspaJsonRpcClient } from "./json-rpc-client.js";
import { KaspaWrpcClient } from "./wrpc-client.js";
import { RpcHealthState } from "./resilience.js";
// CANONICAL-RPC-URL: the canonical localnet endpoint from @hardkas/core, never a copy.
import { nodeRpcUrl } from "@hardkas/core";

export interface RpcHealthCheckOptions {
  readonly url?: string | undefined;
  readonly timeoutMs?: number | undefined;
  /**
   * L1-10: the protocol, when the URL's scheme does not say it. Default: ws:// / wss:// and scheme-less `host:port` are
   * wRPC (the only RPC rusty-kaspad serves: JSON wRPC on 18110/18210/18510/18610, consensus/core/src/network.rs);
   * http:// / https:// are HTTP JSON-RPC (an L2 or a proxy). Never decided by a port substring.
   */
  readonly protocol?: "wrpc" | "http" | undefined;
  /**
   * MAINNET POLICY (lockdown oracle O7): the network the caller uses the node as, when it knows it; the transport's
   * identity check (NODE-NETWORK-IDENTITY-1) holds the node to it, mainnet included. While MAINNET_CONNECTIONS_ENABLED is
   * off (it is on in this build), a mainnet network (any spelling) is refused before any connection (`ready: false`, the
   * error MAINNET_CONNECTION_DISABLED). Without it, the node is still asked its identity once (and, with that switch
   * off, refused when it answers mainnet).
   */
  readonly expectedNetworkId?: string | undefined;
  /** MB-06: opt in to plaintext ws:// / http:// on non-loopback public networks. */
  readonly allowInsecureTransport?: boolean | undefined;
}

/** L1-10: wRPC or HTTP by the URL's scheme (or the explicit option), never by a port number inside the string. */
export function rpcHealthProtocolOf(url: string, explicit?: "wrpc" | "http"): "wrpc" | "http" {
  if (explicit) return explicit;
  const u = url.trim().toLowerCase();
  if (u.startsWith("http://") || u.startsWith("https://")) return "http";
  return "wrpc";
}

export interface RpcReadinessWaitOptions extends RpcHealthCheckOptions {
  readonly wait?: boolean | undefined;
  readonly intervalMs?: number | undefined;
  readonly maxWaitMs?: number | undefined;
}

export interface RpcHealthResult {
  readonly endpoint: string;
  readonly protocol: string;
  readonly status: RpcHealthState;
  readonly ready: boolean;
  readonly checkedAt: string;
  readonly latencyMs?: number | undefined;
  readonly networkId?: string | undefined;
  readonly virtualDaaScore?: string | undefined;
  readonly serverVersion?: string | undefined;
  readonly isSynced?: boolean | undefined;
  readonly error?: string | undefined; // Legacy
  readonly lastError?: string | null | undefined;
  readonly retries?: number | undefined;
  readonly circuitState?: string | undefined;
  readonly stale?: boolean | undefined;
}

export async function checkKaspaRpcHealth(
  options?: RpcHealthCheckOptions
): Promise<RpcHealthResult> {
  const url = options?.url || nodeRpcUrl();
  const checkedAt = new Date().toISOString();
  const timeoutMs = options?.timeoutMs || 2000;

  // wRPC (WebSocket) branch: by scheme or option (L1-10: `http://host:18210` used to be wRPC and `ws`-less :18510 HTTP)
  if (rpcHealthProtocolOf(url, options?.protocol) === "wrpc") {
    const client = new KaspaWrpcClient(url, {
      ...(options?.expectedNetworkId !== undefined ? { expectedNetworkId: options.expectedNetworkId } : {}),
      ...(options?.allowInsecureTransport !== undefined ? { allowInsecureTransport: options.allowInsecureTransport } : {})
    });
    const start = Date.now();
    try {
      await client.connect(timeoutMs);
      const info = (await client.getServerInfo()) as any;
      const dagInfo = (await client.getBlockDagInfo()) as any;
      const latencyMs = Date.now() - start;
      await client.disconnect();

      return {
        endpoint: url,
        protocol: "WebSocket",
        ready: true,
        checkedAt,
        latencyMs,
        // HARDKAS-NETWORK-PORTABILITY-1: the network the node says it serves (getServerInfo), never an assumed "simnet"
        // (the DAG info carries no `networkId`, so every healthy node used to be reported as simnet — testnet-10 included)
        networkId: info?.networkId || dagInfo?.networkId || dagInfo?.network || "unknown",
        virtualDaaScore: dagInfo?.virtualDaaScore?.toString() || "0",
        serverVersion: info?.serverVersion || "unknown",
        // L1-10: a node that does not say it is synced is not reported as synced (fail closed; it used to default to true)
        isSynced: typeof info?.isSynced === "boolean" ? info.isSynced : undefined,
        status: info?.isSynced === true ? "healthy" : info?.isSynced === false ? "stale" : "degraded",
        lastError: null,
        stale: info?.isSynced !== true
      };
    } catch (e: unknown) {
      await client.disconnect();
      return {
        endpoint: url,
        protocol: url.startsWith("ws") ? "WebSocket" : "JSON-RPC",
        status: "unreachable",
        ready: false,
        checkedAt,
        error: e instanceof Error ? ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) : String(e),
        lastError: e instanceof Error ? ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) : String(e)
      };
    }
  }

  // HTTP fallback branch (e.g. L2)
  const client = new KaspaJsonRpcClient({
    url,
    timeoutMs,
    ...(options?.expectedNetworkId !== undefined ? { expectedNetworkId: options.expectedNetworkId } : {}),
    ...(options?.allowInsecureTransport !== undefined ? { allowInsecureTransport: options.allowInsecureTransport } : {})
  });
  try {
    const health = await client.healthCheck();

    return {
      endpoint: url,
      protocol: "JSON-RPC",
      status: health.status,
      ready: health.status === "healthy" || health.status === "degraded",
      checkedAt,
      ...(health.latencyMs !== undefined ? { latencyMs: health.latencyMs } : {}),
      ...(health.info?.networkId !== undefined
        ? { networkId: health.info.networkId }
        : {}),
      ...(health.info?.virtualDaaScore !== undefined
        ? { virtualDaaScore: health.info.virtualDaaScore.toString() }
        : {}),
      ...(health.info?.serverVersion !== undefined
        ? { serverVersion: health.info.serverVersion }
        : {}),
      ...(health.info?.isSynced !== undefined ? { isSynced: health.info.isSynced } : {}),
      lastError: health.lastError,
      ...(health.retries !== undefined ? { retries: health.retries } : {}),
      ...(health.circuitState !== undefined ? { circuitState: health.circuitState } : {}),
      stale: health.stale
    };
  } catch (e: unknown) {
    return {
      endpoint: url,
      protocol: "JSON-RPC",
      status: "unreachable",
      ready: false,
      checkedAt,
      error: e instanceof Error ? ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) : String(e),
      lastError: e instanceof Error ? ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) : String(e)
    };
  } finally {
    // RESOURCE-LIFECYCLE-1: this check created the client, so it releases it.
    await client.close();
  }
}

export async function waitForKaspaRpcReady(
  options?: RpcReadinessWaitOptions
): Promise<RpcHealthResult> {
  let currentIntervalMs = options?.intervalMs || 250;
  const maxIntervalMs = 2000;
  const maxWaitMs = options?.maxWaitMs || 60000;
  const start = Date.now();

  let lastResult: RpcHealthResult | undefined;

  while (Date.now() - start < maxWaitMs) {
    lastResult = await checkKaspaRpcHealth({
      url: options?.url,
      timeoutMs: options?.timeoutMs,
      ...(options?.expectedNetworkId !== undefined ? { expectedNetworkId: options.expectedNetworkId } : {}),
      ...(options?.allowInsecureTransport !== undefined ? { allowInsecureTransport: options.allowInsecureTransport } : {})
    });
    // MAINNET PHASE 1: a mainnet connection refusal or a pre-connect TLS refusal is not a transient startup failure — stop polling
    if (/MAINNET_CONNECTION_DISABLED|INSECURE_TRANSPORT_FORBIDDEN/.test(`${lastResult.error ?? ""} ${lastResult.lastError ?? ""}`)) return lastResult;

    if (lastResult.ready) {
      return lastResult;
    }

    await new Promise((resolve) => setTimeout(resolve, currentIntervalMs));
    currentIntervalMs = Math.min(currentIntervalMs * 2, maxIntervalMs);
  }

  return (
    lastResult || {
      endpoint: options?.url || nodeRpcUrl(),
      protocol: (options?.url || nodeRpcUrl()).startsWith("ws")
        ? "WebSocket"
        : "JSON-RPC",
      status: "unreachable",
      ready: false,
      checkedAt: new Date().toISOString(),
      error: "Timed out waiting for RPC to be ready"
    }
  );
}
