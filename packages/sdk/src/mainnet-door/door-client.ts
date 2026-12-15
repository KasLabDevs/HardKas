import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { useWsWebSocketForSdk } from "@hardkas/kaspa-rpc";

/** MAINNET-ONE-DOOR-1 · the part of the official kaspa-wasm RpcClient the mainnet send's own connection drives. */
export interface DoorClient {
  connect(options?: Record<string, unknown>): Promise<void>;
  disconnect(): Promise<void>;
  addEventListener(event: string, callback: (event: unknown) => void): void;
  removeEventListener(event: string, callback?: (event: unknown) => void): void;
  getServerInfo(request?: unknown): Promise<any>;
  getBlockDagInfo(request?: unknown): Promise<any>;
  submitTransaction(request: unknown): Promise<any>;
}

/**
 * MAINNET-ONE-DOOR-1 · one official kaspa-wasm RpcClient (JSON encoding) for one mainnet submit. Internal to the SDK
 * (tests replace this module to stand in for a node).
 */
export function doorClientFor(wsUrl: string): DoorClient {
  const k: any = loadManagedKaspaWasmSync();
  // Node/Windows compatibility, not transport (kaspa-rpc node-websocket-compat.ts): the process's `ws` WebSocket
  useWsWebSocketForSdk();
  return new k.RpcClient({ url: wsUrl, encoding: k.Encoding.SerdeJson }) as DoorClient;
}
