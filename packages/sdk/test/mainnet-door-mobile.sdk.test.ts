import { describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import * as mobile from "../src/mobile.js";

/*
 * MAINNET-ONE-DOOR-1 · the mobile entry (REVIEW.md section 17). `@hardkas/sdk/mobile` reaches a node through
 * MobileKaspaRpcClient only, and its one broadcast is `submitTransaction` (`call()` refuses the submit methods, MB-08).
 * On mainnet it never sends, whatever its options say: a mainnet transaction goes out only through sdk.tx.send's door.
 * Reading mainnet goes on; a node that turns out to be mainnet under a client opened for another network is not used
 * again; testnet-10 and simnet send as before. Stand-in nodes on loopback only.
 */

interface StandIn {
  readonly url: string;
  readonly methods: string[];
  submits(): number;
  setNetwork(network: string): void;
  close(): Promise<void>;
}

/** A node on loopback that says it is on `network` (changeable), synced, and answers a submit with `answerTxId`. */
async function standInNode(network: string, answerTxId = "ab".repeat(32)): Promise<StandIn> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));
  let current = network;
  const methods: string[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const msg = JSON.parse(String(data));
      methods.push(String(msg.method));
      const params =
        msg.method === "getServerInfo"
          ? { networkId: current, serverVersion: "2.1.0", isSynced: true, hasUtxoIndex: true }
          : msg.method === "getBlockDagInfo"
            ? { network: current, virtualDaaScore: "7", tipHashes: [] }
            : /submit/i.test(String(msg.method))
              ? { transactionId: answerTxId }
              : {};
      socket.send(JSON.stringify({ id: msg.id, method: msg.method, params }));
    });
  });
  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    methods,
    submits: () => methods.filter((m) => /submit/i.test(m)).length,
    setNetwork: (n) => {
      current = n;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of server.clients) c.terminate();
        server.close(() => resolve());
      })
  };
}

const P2PK = (byte: string) => `000020${byte.repeat(32)}ac`;
const payment = () => ({
  version: 0,
  inputs: [{ previousOutpoint: { transactionId: "aa".repeat(32), index: 0 }, signatureScript: `41${"00".repeat(65)}`, sequence: "0", sigOpCount: 1 }],
  outputs: [
    { value: "150000000", scriptPublicKey: P2PK("11") },
    { value: "250000000", scriptPublicKey: P2PK("22") }
  ],
  lockTime: "0",
  subnetworkId: "00".repeat(20),
  gas: "0",
  payload: ""
});

/** What a program can put in the place of a person's confirmation; none of it is read. */
const OPTION_SETS: unknown[] = [
  undefined,
  { expectedTransactionId: "ab".repeat(32) },
  { mainnetConfirmed: true },
  { allowOrphan: true, mainnetConfirmed: true, confirm: "terminal", mainnetConfirmation: { kind: "mainnetSendApproval" } }
];

const clientFor = (node: StandIn, expectedNetworkId?: string) =>
  new mobile.MobileKaspaRpcClient(node.url, { ...(expectedNetworkId !== undefined ? { expectedNetworkId } : {}), WebSocketImpl: WebSocket as any });

describe("MAINNET-ONE-DOOR-1 · the mobile entry never sends to mainnet", () => {
  it.each(["mainnet", "MAINNET", "kaspa-mainnet"])(
    "a client opened for %s: submitTransaction refuses with any options (MAINNET_BROADCAST_DISABLED), call() refuses the submit methods, the node gets no submit, and reading goes on",
    async (spelling) => {
      const node = await standInNode(spelling);
      const rpc = clientFor(node, spelling);
      try {
        await rpc.connect();
        for (const options of OPTION_SETS) {
          await expect(rpc.submitTransaction(payment(), options as any), JSON.stringify(options) ?? "no options").rejects.toMatchObject({
            code: "MAINNET_BROADCAST_DISABLED"
          });
        }
        for (const method of ["submitTransaction", "submitTransactionReplacement", "SubmitTransaction", " submitTransactionRequest "]) {
          await expect(rpc.call(method, { transaction: payment() }), method).rejects.toMatchObject({ code: "RPC_DIRECT_BROADCAST_FORBIDDEN" });
        }
        expect(node.submits()).toBe(0);
        // a client opened for mainnet keeps its connection: reading mainnet is allowed
        expect(rpc.isConnected()).toBe(true);
        await expect(rpc.getBlockDagInfo()).resolves.toMatchObject({ network: spelling });
      } finally {
        await rpc.close();
        await node.close();
      }
    }
  );

  it("a client opened for testnet-10 whose node says mainnet at the submit: refused, nothing sent, and the client is not used again", async () => {
    const node = await standInNode("testnet-10");
    const rpc = clientFor(node, "testnet-10");
    try {
      await rpc.connect();
      node.setNetwork("mainnet");
      await expect(rpc.submitTransaction(payment(), { expectedTransactionId: "ab".repeat(32) })).rejects.toMatchObject({
        code: "MAINNET_BROADCAST_DISABLED"
      });
      expect(node.submits()).toBe(0);
      expect(rpc.isConnected()).toBe(false);
      await expect(rpc.getBlockDagInfo()).rejects.toMatchObject({ code: "MAINNET_CONNECTION_DISABLED" });
      await expect(rpc.connect()).rejects.toMatchObject({ code: "MAINNET_CONNECTION_DISABLED" });
      expect(node.submits()).toBe(0);
    } finally {
      await rpc.close();
      await node.close();
    }
  });

  it("a client opened with no network on a node that says mainnet: refused, nothing sent; it keeps reading", async () => {
    const node = await standInNode("mainnet");
    const rpc = clientFor(node);
    try {
      await rpc.connect();
      for (const options of OPTION_SETS) {
        await expect(rpc.submitTransaction(payment(), options as any), JSON.stringify(options) ?? "no options").rejects.toMatchObject({
          code: "MAINNET_BROADCAST_DISABLED"
        });
      }
      expect(node.submits()).toBe(0);
      await expect(rpc.getBlockDagInfo()).resolves.toMatchObject({ network: "mainnet" });
    } finally {
      await rpc.close();
      await node.close();
    }
  });

  // A18-4 (audit of 2026-12-12): nor is a mainnet node handed a block through the generic call
  it.each([
    ["mainnet", "mainnet"],
    ["kaspa-mainnet", "kaspa-mainnet"],
    [undefined, "mainnet"],
    [undefined, "MAINNET"]
  ] as const)("a client opened for %s on a node that says %s: call('submitBlock') is refused, the node gets none, and reading goes on", async (openedFor, said) => {
    const node = await standInNode(said);
    const rpc = clientFor(node, openedFor);
    try {
      await rpc.connect();
      for (const method of ["submitBlock", "submitBlockRequest", "SubmitBlock", " submitBlock "]) {
        await expect(rpc.call(method, { block: { header: {}, transactions: [] }, allowNonDAABlocks: false }), method).rejects.toMatchObject({
          code: "MAINNET_BROADCAST_DISABLED"
        });
      }
      expect(node.submits()).toBe(0);
      expect(rpc.isConnected()).toBe(true);
      await expect(rpc.getBlockDagInfo()).resolves.toMatchObject({ network: said });
    } finally {
      await rpc.close();
      await node.close();
    }
  });

  it.each(["simnet", "testnet-10"])("on %s call('submitBlock') reaches the node, as before", async (network) => {
    const node = await standInNode(network);
    const rpc = clientFor(node, network);
    try {
      await rpc.connect();
      await rpc.call("submitBlock", { block: { header: {}, transactions: [] }, allowNonDAABlocks: false });
      expect(node.methods.filter((m) => m === "submitBlock")).toHaveLength(1);
    } finally {
      await rpc.close();
      await node.close();
    }
  });

  it.each(["testnet-10", "simnet"])("on %s the same client sends once, as before", async (network) => {
    const node = await standInNode(network);
    const rpc = clientFor(node, network);
    try {
      await rpc.connect();
      await expect(rpc.submitTransaction(payment(), { expectedTransactionId: "ab".repeat(32) })).resolves.toEqual({ transactionId: "ab".repeat(32) });
      expect(node.submits()).toBe(1);
    } finally {
      await rpc.close();
      await node.close();
    }
  });
});
