import { describe, expect, it } from "vitest";
import * as mobile from "../src/mobile.js";

/*
 * CI of 2026-12-14 (Linux and macOS, not Windows): `close()` then `connect()` failed with RPC_CONNECTION_CLOSED. The old
 * socket's close event arrived while the new connection's handshake request was pending, and its handler failed every
 * pending request and cleared the client's state. The order of those two events depends on the machine; these sockets
 * fix it: a socket's close event comes CLOSE_MS after close() is called, before the node's answer (ANSWER_MS). No
 * network: the sockets are in this file.
 */

const CLOSE_MS = 10;
const ANSWER_MS = 40;

let nodeNetwork = "testnet-10";

class LateCloseSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  private readonly network = nodeNetwork;

  constructor(_url: string) {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    }, 1);
  }

  send(data: string): void {
    const { id, method } = JSON.parse(data) as { id: number; method: string };
    const params =
      method === "getServerInfo"
        ? { networkId: this.network, serverVersion: "2.1.0", isSynced: true, hasUtxoIndex: true }
        : method === "getBlockDagInfo"
          ? { network: this.network }
          : {};
    setTimeout(() => {
      if (this.readyState !== 1) return;
      this.onmessage?.({ data: JSON.stringify({ id, method, params }) });
    }, ANSWER_MS);
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }, CLOSE_MS);
  }
}

const clientFor = () =>
  new mobile.MobileKaspaRpcClient("ws://127.0.0.1:1", { expectedNetworkId: "testnet-10", WebSocketImpl: LateCloseSocket as any });

describe("MobileKaspaRpcClient · a socket it is done with does not act on the next connection", () => {
  it("close() then connect(): the old socket's late close does not fail the new handshake, and the client reads", async () => {
    nodeNetwork = "testnet-10";
    const rpc = clientFor();
    try {
      await rpc.connect();
      await rpc.close();
      await rpc.connect();
      expect(rpc.isConnected()).toBe(true);
      // the old socket has closed by now; the new connection is still the client's
      await new Promise((r) => setTimeout(r, CLOSE_MS * 3));
      expect(rpc.isConnected()).toBe(true);
      await expect(rpc.getBlockDagInfo()).resolves.toMatchObject({ network: "testnet-10" });
    } finally {
      await rpc.close();
    }
  });

  it("a handshake refused (another network): that socket's late close does not fail the next connection", async () => {
    nodeNetwork = "simnet";
    const rpc = clientFor();
    try {
      await expect(rpc.connect()).rejects.toMatchObject({ code: "NODE_NETWORK_MISMATCH" });
      nodeNetwork = "testnet-10";
      await rpc.connect();
      await new Promise((r) => setTimeout(r, CLOSE_MS * 3));
      expect(rpc.isConnected()).toBe(true);
      await expect(rpc.getBlockDagInfo()).resolves.toMatchObject({ network: "testnet-10" });
    } finally {
      await rpc.close();
      nodeNetwork = "testnet-10";
    }
  });
});
