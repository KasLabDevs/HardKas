import { describe, it, expect } from "vitest";
import { WebSocketServer } from "ws";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import * as mobile from "../src/mobile.js";
import { compareUtxosAcrossNodes, type NodeSetReading } from "../src/multinode-read.js";

describe("Phase 1 · MB-08 MobileKaspaRpcClient & MB-15 address isolation", () => {
  it("MB-08: refuses remote plaintext ws:// on mainnet before opening a socket", async () => {
    const client = new mobile.MobileKaspaRpcClient("ws://mainnet.example.invalid:16110", {
      expectedNetworkId: "mainnet",
      WebSocketImpl: WebSocket as any
    });
    await expect(client.connect()).rejects.toMatchObject({ code: "INSECURE_TRANSPORT_FORBIDDEN" });
  });

  it("MB-08: blocks direct submitTransaction calls via call() (RPC_DIRECT_BROADCAST_FORBIDDEN)", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((r) => server.on("listening", () => r()));
    const submits: number[] = [];
    server.on("connection", (socket) => {
      socket.on("message", (data) => {
        const msg = JSON.parse(String(data));
        if (msg.method === "getServerInfo") {
          socket.send(JSON.stringify({ id: msg.id, method: msg.method, params: { networkId: "simnet", serverVersion: "2.1.0", isSynced: true } }));
          return;
        }
        if (msg.method === "submitTransaction" || msg.method === "submitTransactionReplacement") {
          submits.push(1);
        }
        socket.send(JSON.stringify({ id: msg.id, method: msg.method, params: {} }));
      });
    });
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const rpc = new mobile.MobileKaspaRpcClient(url, { expectedNetworkId: "simnet", WebSocketImpl: WebSocket as any });
    try {
      await rpc.connect();
      await expect(rpc.call("submitTransaction", { transaction: {} })).rejects.toMatchObject({ code: "RPC_DIRECT_BROADCAST_FORBIDDEN" });
      await expect(rpc.call("submitTransactionReplacement", { transaction: {} })).rejects.toMatchObject({ code: "RPC_DIRECT_BROADCAST_FORBIDDEN" });
      expect(submits).toEqual([]);
    } finally {
      await rpc.close();
      await new Promise<void>((r) => {
        for (const c of server.clients) c.terminate();
        server.close(() => r());
      });
    }
  });

  it("MB-08 / MB-15: enforces maxResponseBytes and rejects oversized WS messages cleanly", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((r) => server.on("listening", () => r()));
    server.on("connection", (socket) => {
      socket.on("message", (data) => {
        const msg = JSON.parse(String(data));
        if (msg.method === "getServerInfo") {
          socket.send(JSON.stringify({ id: msg.id, method: msg.method, params: { networkId: "simnet", serverVersion: "2.1.0", isSynced: true } }));
          return;
        }
        socket.send(JSON.stringify({ id: msg.id, method: msg.method, params: { big: "x".repeat(2048) } }));
      });
    });
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const rpc = new mobile.MobileKaspaRpcClient(url, {
      expectedNetworkId: "simnet",
      maxResponseBytes: 512,
      WebSocketImpl: WebSocket as any
    });
    try {
      await rpc.connect();
      await expect(rpc.call("getBlockDagInfo")).rejects.toMatchObject({ code: "RPC_RESPONSE_TOO_LARGE" });
    } finally {
      await rpc.close();
      await new Promise<void>((r) => {
        for (const c of server.clients) c.terminate();
        server.close(() => r());
      });
    }
  });

  it("MB-15: compareUtxosAcrossNodes queries one address per call when isolateAddresses is enabled", async () => {
    const callsA: string[][] = [];
    const callsB: string[][] = [];
    const makeClient = (log: string[][]) =>
      ({
        call: async (method: string) => {
          if (method === "getBlockDagInfo") return { network: "mainnet", virtualDaaScore: 100n, sink: "aa".repeat(32) };
          return {};
        },
        getUtxosByAddresses: async (addresses: string[]) => {
          log.push(addresses);
          return { entries: [] };
        }
      }) as any;
    const set: NodeSetReading = {
      scope: { kind: "node-set-read-only", description: "test" } as any,
      guarantee: "test",
      expectedNetwork: "mainnet",
      lagThresholdDaa: 100n,
      readAt: new Date().toISOString(),
      nodes: [
        { label: "n1", standing: "usable", reasons: [], hasUtxoIndex: true, virtualDaaScore: "100", readAt: new Date().toISOString() },
        { label: "n2", standing: "usable", reasons: [], hasUtxoIndex: true, virtualDaaScore: "100", readAt: new Date().toISOString() }
      ]
    };
    const res = await compareUtxosAcrossNodes(
      [
        { label: "n1", client: makeClient(callsA) },
        { label: "n2", client: makeClient(callsB) }
      ],
      set,
      ["kaspa:qr1", "kaspa:qr2"],
      { isolateAddresses: true }
    );
    expect(callsA).toEqual([["kaspa:qr1"], ["kaspa:qr2"]]);
    expect(callsB).toEqual([["kaspa:qr1"], ["kaspa:qr2"]]);
    expect(res.disagreements).toEqual([]);
  });
});
