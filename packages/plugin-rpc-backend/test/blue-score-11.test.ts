import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { kaspaRpcBackendPlugin } from "../src/index.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// -----------------------------------------------------------------------------
// External finding #11 (2-dic) · SyncDaemon looked for a `client` this plugin never exposed, so every cycle threw. The
// plugin now has its own blue-score read, blueScore(), in both of its modes (ws:// and http://). Loopback fake node that
// serves the official getSinkBlueScore; nothing is signed or sent.
// -----------------------------------------------------------------------------

const hashOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const DAA = 50_000_000;

type Node = { port: number; methods: string[]; close(): Promise<void> };
async function startNode(sinkBlueScore: () => unknown): Promise<Node> {
  const methods: string[] = [];
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.on("listening", () => r()));
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const text = String(data);
      const id = /"id"\s*:\s*(\d+)/.exec(text)?.[1];
      const method = /"method"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "?";
      if (!id) return;
      methods.push(method);
      const ok = (result: unknown) => socket.send(`{"id":${id},"method":"${method}","params":${JSON.stringify(result)}}`);
      switch (method) {
        case "getInfo":
          return ok({ p2pId: "bs11", mempoolSize: 0, serverVersion: "2.1.0", isUtxoIndexed: true, isSynced: true, hasNotifyCommand: true, hasMessageId: true });
        case "getServerInfo":
          return ok({ rpcApiVersion: 1, rpcApiRevision: 0, serverVersion: "2.1.0", networkId: "simnet", hasUtxoIndex: true, isSynced: true, virtualDaaScore: DAA });
        case "getBlockDagInfo":
          return ok({ network: "simnet", blockCount: 10, headerCount: 10, tipHashes: [hashOf("sink")], difficulty: 1, pastMedianTime: Date.now(), virtualParentHashes: [hashOf("sink")], pruningPointHash: hashOf("pp"), virtualDaaScore: DAA, sink: hashOf("sink") });
        case "getSinkBlueScore":
          return ok(sinkBlueScore());
        default:
          return socket.send(`{"id":${id},"error":{"code":1,"message":"fake node does not implement ${method}"}}`);
      }
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    methods,
    close: () => new Promise<void>((r) => { for (const c of server.clients) c.terminate(); server.close(() => r()); })
  };
}

async function blueScoreThrough(url: string): Promise<bigint> {
  const plugin = kaspaRpcBackendPlugin({ url, resilience: { maxRetries: 0 } });
  await plugin.connect!();
  try {
    return await plugin.blueScore();
  } finally {
    await plugin.disconnect!();
  }
}

let node: Node;
beforeAll(async () => { node = await startNode(() => ({ blueScore: 1234 })); });
afterAll(async () => { await node?.close(); });

describe("External finding #11 · kaspaRpcBackendPlugin.blueScore()", () => {
  it("BS-P1 · ws:// mode: the node's sink blue score, as a bigint", async () => {
    expect(await blueScoreThrough(`ws://127.0.0.1:${node.port}`)).toBe(1234n);
    expect(node.methods).toContain("getSinkBlueScore");
  });

  it("BS-P2 · http:// mode: the same read, the same value", async () => {
    expect(await blueScoreThrough(`http://127.0.0.1:${node.port}`)).toBe(1234n);
  });

  it("BS-P3 · a node that answers without a blue score is an error, never 0", async () => {
    const empty = await startNode(() => ({}));
    try {
      await expect(blueScoreThrough(`ws://127.0.0.1:${empty.port}`)).rejects.toThrow();
    } finally {
      await empty.close();
    }
  });
});
