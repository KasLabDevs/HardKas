import { describe, it, expect } from "vitest";
import { JsonWrpcKaspaClient } from "../src/index.js";
import { fakeOfficialRpc } from "./helpers/fake-official-rpc.js";

// A18-4 (audit of 2026-12-12) · HardKAS mines on local networks only: a node that says it serves mainnet is never handed
// a block through this transport, whoever holds the client (opened as mainnet, or with no network at all). Reading it
// goes on, and on a local network a block costs no more identity questions than before. The stand-in for the official
// client the transport tests use: no node, no network.

const URL = "ws://127.0.0.1:28210";
const BLOCK = { block: { header: {}, transactions: [] }, allowNonDAABlocks: false };

function node(networkId: string) {
  return fakeOfficialRpc({
    getServerInfo: () => ({ rpcApiVersion: 1, serverVersion: "2.1.0", networkId, hasUtxoIndex: true, isSynced: true, virtualDaaScore: 7n }),
    getBlockDagInfo: () => ({ network: networkId, virtualDaaScore: 7n, tipHashes: [] }),
    submitBlock: () => ({ report: { type: "success" } }),
    submitTransaction: () => ({ transactionId: "ab".repeat(32) })
  });
}

const clientOf = (fake: ReturnType<typeof node>, expectedNetworkId?: string): any =>
  new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: fake.factory, ...(expectedNetworkId ? { expectedNetworkId } : {}) } as any);

async function refusalOf(p: Promise<unknown>): Promise<any> {
  return p.then(
    (value) => ({ answered: value }),
    (e) => e
  );
}

describe("A18-4 · submitBlock and a node that says mainnet", () => {
  for (const spelling of ["mainnet", "kaspa-mainnet", "MAINNET"]) {
    it(`a client opened as ${spelling}: refused before any connection (MAINNET_DIRECT_SUBMIT_REFUSED), in every spelling of the method`, async () => {
      const fake = node(spelling);
      const client = clientOf(fake, spelling);
      try {
        for (const method of ["submitBlock", "submitBlockRequest"]) {
          const e = await refusalOf(client.call(method, BLOCK));
          expect(e?.code, method).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
          expect(String(e?.message)).toContain("Nothing was sent");
        }
        // nothing was opened for it, and nothing asked
        expect(fake.connects).toBe(0);
        expect(fake.calls).toEqual([]);
      } finally {
        await client.close?.().catch(() => undefined);
      }
    });
  }

  it("a client opened with no network on a node that says mainnet: refused by what the node said on this connection; the node gets no block and is still read", async () => {
    const fake = node("mainnet");
    const client = clientOf(fake);
    try {
      for (const method of ["submitBlock", "submitBlockRequest"]) {
        const e = await refusalOf(client.call(method, BLOCK));
        expect(e?.code, method).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
        expect(String(e?.message)).toContain("hand no block to a mainnet node");
      }
      expect(fake.calls.map((c) => c.method)).not.toContain("submitBlock");
      // the connection stays: reading mainnet is allowed
      await expect(client.call("getBlockDagInfo", {})).resolves.toMatchObject({ network: "mainnet" });
      expect(fake.connects).toBe(1);
      // and it is still refused afterwards
      expect((await refusalOf(client.call("submitBlock", BLOCK)))?.code).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect(fake.calls.map((c) => c.method)).not.toContain("submitBlock");
    } finally {
      await client.close?.().catch(() => undefined);
    }
  });

  it("a client opened for simnet whose node says mainnet: the node's identity refuses it, as before (NODE_NETWORK_MISMATCH)", async () => {
    const fake = node("mainnet");
    const client = clientOf(fake, "simnet");
    try {
      expect((await refusalOf(client.call("submitBlock", BLOCK)))?.code).toBe("NODE_NETWORK_MISMATCH");
      expect(fake.calls.map((c) => c.method)).not.toContain("submitBlock");
    } finally {
      await client.close?.().catch(() => undefined);
    }
  });

  it("a node that comes back as mainnet behind the same client: what the earlier connection said is forgotten, and the block is refused", async () => {
    let network = "simnet";
    const fake = fakeOfficialRpc({
      getServerInfo: () => ({ rpcApiVersion: 1, serverVersion: "2.1.0", networkId: network, hasUtxoIndex: true, isSynced: true }),
      submitBlock: () => ({ report: { type: "success" } })
    });
    const client = clientOf(fake);
    try {
      await client.call("submitBlock", BLOCK);
      expect(fake.calls.filter((c) => c.method === "submitBlock")).toHaveLength(1);
      // the node goes away and another answers behind the URL, saying mainnet
      fake.drop();
      network = "mainnet";
      expect((await refusalOf(client.call("submitBlock", BLOCK)))?.code).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect(fake.calls.filter((c) => c.method === "submitBlock")).toHaveLength(1);
    } finally {
      await client.close?.().catch(() => undefined);
    }
  });

  for (const [network, openedAs] of [
    ["simnet", "simnet"],
    ["simnet", undefined],
    ["devnet", "devnet"],
    ["testnet-10", "testnet-10"]
  ] as const) {
    it(`control · ${network}, client opened as ${openedAs ?? "no network"}: blocks reach the node, with one identity question for the connection and none per block`, async () => {
      const fake = node(network);
      const client = clientOf(fake, openedAs);
      try {
        for (let i = 0; i < 3; i++) await expect(client.call("submitBlock", BLOCK)).resolves.toBeDefined();
        const got = fake.calls.map((c) => c.method);
        expect(got.filter((m) => m === "submitBlock")).toHaveLength(3);
        expect(got.filter((m) => m === "getServerInfo")).toHaveLength(1);
        expect(got).not.toContain("getBlockDagInfo");
      } finally {
        await client.close?.().catch(() => undefined);
      }
    });
  }
});
