import { describe, expect, it } from "vitest";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import {
  JsonWrpcKaspaClient,
  KaspaJsonRpcClient,
  KaspaWrpcClient,
  LoadBalancedRpcProvider,
  isRpcRequestNotSentError,
  officialRpcFactory,
  officialTransactionWithUtxos,
  officialTxIdOf
} from "../src/index.js";
import * as publicApi from "../src/index.js";
import { OfficialRpcSession } from "../src/upstream/session.js";
import { fakeOfficialRpc } from "./helpers/fake-official-rpc.js";

// -----------------------------------------------------------------------------
// MAINNET-ONE-DOOR-1 (decision 1; REVIEW.md section 16, probes T1, T2, T3 inverted). The review showed that any holder
// of a HardKAS client (`sdk.rpc`, the client `hardkas run` hands a script, an exported client, the provider, the generic
// `call`) could put a transaction on mainnet with a confirmation the CALLER asked for, and that nothing on that path
// knew the plan, the store, the fee limit or what the inputs hold. Now the transport never submits to mainnet: the one
// route is `sdk.tx.send(signed, { confirm: "terminal" })`, which opens its own connection (tested in packages/sdk). No
// node, no network: a stand-in for the official client.
// -----------------------------------------------------------------------------

const URL = "ws://127.0.0.1:28210";
const P2PK = (byte: string) => `000020${byte.repeat(32)}ac`;
const PAYEE = P2PK("11");
const CHANGE = P2PK("22");
const ATTACKER = P2PK("66");

function payment(amountSompi = "150000000", payee = PAYEE) {
  return {
    version: 0,
    inputs: [{ previousOutpoint: { transactionId: "aa".repeat(32), index: 0 }, signatureScript: `41${"00".repeat(65)}`, sequence: "0", sigOpCount: 1 }],
    outputs: [
      { value: amountSompi, scriptPublicKey: payee },
      { value: "250000000", scriptPublicKey: CHANGE }
    ],
    lockTime: "0",
    subnetworkId: "00".repeat(20),
    gas: "0",
    payload: "",
    storageMass: "0"
  };
}

/** A stand-in node; `state.network` is what it says it serves (it may change between calls). */
function node(networkId: string) {
  const state = { network: networkId, answer: "ab".repeat(32) };
  const fake = fakeOfficialRpc({
    getServerInfo: () => ({ rpcApiVersion: 1, serverVersion: "2.1.0", networkId: state.network, hasUtxoIndex: true, isSynced: true, virtualDaaScore: 7n }),
    getBlockDagInfo: () => ({ network: state.network, virtualDaaScore: 7n, tipHashes: [] }),
    getUtxosByAddresses: () => ({ entries: [] }),
    submitTransaction: () => ({ transactionId: state.answer }),
    submitTransactionReplacement: () => ({ transactionId: state.answer })
  });
  const submits = () => fake.calls.filter((c) => c.method === "submitTransaction" || c.method === "submitTransactionReplacement");
  return { fake, state, submits };
}

async function failure(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a refusal, the call succeeded");
}

function expectDirectSubmitRefused(e: any, method = "submitTransaction") {
  expect(e.code).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
  // marked as raised before the transport: a caller records nothing as sent
  expect(isRpcRequestNotSentError(e)).toBe(true);
  expect(String(e.message)).toContain(`Refusing ${method} on `);
  // the text names the one send route only while it is on; with mainnet read-only (this release) it says nothing is sent
  // on any route
  expect(String(e.message)).toContain(MAINNET_TRANSACTIONS_ENABLED ? "hardkas tx send <signed.json>" : "This HardKAS release reads mainnet only");
  expect(String(e.message)).toMatch(/Nothing was sent\.$/);
}

// what a caller can hand the transport: the node's JSON form, and kaspa-wasm's serialization with invented input entries
// (the review's T3: the fee shown used to be what those entries said)
const transactions = () => [payment("150000000", ATTACKER), officialTransactionWithUtxos(payment("990000000", ATTACKER), [{ amount: 400002036n, scriptPublicKey: CHANGE }]).serialized];

describe("MAINNET-ONE-DOOR-1 · the transport never submits to mainnet (T1 inverted)", () => {
  it("JsonWrpcKaspaClient (what `sdk.rpc` and `hardkas run` hand out): submitTransaction is refused before the node is handed anything, whatever option it carries; reads go on", async () => {
    for (const tx of transactions()) {
      const { fake, submits } = node("mainnet");
      const client = new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: fake.factory, expectedNetworkId: "mainnet" } as any);
      // the confirmation object of the removed MAINNET-CONFIRMATION-1, or anything in its place, lifts nothing
      for (const options of [undefined, { expectedTxId: "ab".repeat(32) }, { mainnetConfirmation: { kind: "hardkas.mainnetBroadcastConfirmation", txId: "ab".repeat(32) } }, { mainnetConfirmation: true }]) {
        expectDirectSubmitRefused(await failure(client.submitTransaction(tx as any, options as any)));
      }
      expect(submits()).toEqual([]);
      // nothing about the inputs was asked either: the refusal comes before anything is prepared
      expect(fake.calls.some((c) => /utxo/i.test(c.method))).toBe(false);
      // reading mainnet is allowed: the refusal does not drop the client
      await client.getBlockDagInfo();
      expect(fake.calls.map((c) => c.method)).toContain("getBlockDagInfo");
      expect(submits()).toEqual([]);
      await client.close();
    }
  });

  it("the generic call, under every spelling of the name (Request suffix, a String object, an object that prints as the name), and replace-by-fee", async () => {
    const names: unknown[] = [
      "submitTransaction",
      "submitTransactionRequest",
      "submitTransactionReplacement",
      new String("submitTransaction"),
      new String("submitTransactionReplacement"),
      { toString: () => "submitTransaction" }
    ];
    for (const name of names) {
      const { fake, submits } = node("mainnet");
      const client = new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: fake.factory, expectedNetworkId: "mainnet" } as any);
      const e = await failure(client.call(name as any, { transaction: payment(), allowOrphan: true }));
      expectDirectSubmitRefused(e, String(name).replace(/Request$/, ""));
      expect(submits()).toEqual([]);
      await client.close();
    }
    const { fake, submits } = node("mainnet");
    const session = new (OfficialRpcSession as any)(URL, 2000, fake.factory, "mainnet") as OfficialRpcSession;
    expectDirectSubmitRefused(await failure(session.request("submitTransactionReplacement", { transaction: payment() })), "submitTransactionReplacement");
    // refused before anything was prepared or connected
    expect(fake.connects).toBe(0);
    expect(submits()).toEqual([]);
    await session.close();
  });

  it("KaspaWrpcClient, KaspaJsonRpcClient and LoadBalancedRpcProvider: refused the same way, never retried, never failed over", async () => {
    const tx = payment();
    const a = node("mainnet");
    const wrpc = new KaspaWrpcClient(URL, { rpcFactory: a.fake.factory, expectedNetworkId: "mainnet" });
    await wrpc.connect();
    expectDirectSubmitRefused(await failure(wrpc.submitTransaction(tx, { expectedTxId: officialTxIdOf(tx) })));
    expectDirectSubmitRefused(await failure(wrpc.submitTransaction(tx, true)));
    expectDirectSubmitRefused(await failure(wrpc.call("submitTransaction", { transaction: tx })));
    expectDirectSubmitRefused(await failure(wrpc.call(new String("submitTransactionRequest") as any, { transaction: tx })));
    expect(a.submits()).toEqual([]);
    await wrpc.disconnect();

    const b = node("mainnet");
    const json = new KaspaJsonRpcClient({ url: URL, rpcFactory: b.fake.factory, expectedNetworkId: "mainnet", retry: { baseDelayMs: 1 } } as any);
    expectDirectSubmitRefused(await failure(json.submitTransaction(tx)));
    expectDirectSubmitRefused(await failure(json.call("submitTransactionRequest", { transaction: tx })));
    expectDirectSubmitRefused(await failure(json.call(new String("submitTransaction") as any, { transaction: tx })));
    expect(b.submits()).toEqual([]);
    await json.close();

    // two mainnet clients behind one provider: the first refuses and the second is not tried
    const c = node("mainnet");
    const d = node("mainnet");
    const provider = new LoadBalancedRpcProvider([
      new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: c.fake.factory, expectedNetworkId: "mainnet" } as any),
      new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28211", rpcFactory: d.fake.factory, expectedNetworkId: "mainnet" } as any)
    ]);
    expectDirectSubmitRefused(await failure(provider.submitTransaction(tx as any)));
    expect(c.submits()).toEqual([]);
    expect(d.submits()).toEqual([]);
  });

  it("every spelling of mainnet as the client's network is refused before anything is connected", async () => {
    for (const net of ["mainnet", "MAINNET", "mainnet-1", "kaspa", "kaspa-mainnet", " Mainnet "]) {
      const { fake, submits } = node("mainnet");
      const session = new (OfficialRpcSession as any)(URL, 2000, fake.factory, net) as OfficialRpcSession;
      const e = await failure(session.request("submitTransaction", { transaction: payment() }));
      expect(e.code, net).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect(isRpcRequestNotSentError(e), net).toBe(true);
      expect({ connects: fake.connects, submits: submits() }, net).toEqual({ connects: 0, submits: [] });
      await session.close();
    }
  });
});

describe("P1 (review of 2026-12-06) · a refusal by policy is final behind the provider: no other node is asked", () => {
  it("a mainnet client's refusal, then a client of another network behind it: the second is never asked, and the refusal keeps its code", async () => {
    const tx = payment();
    for (const via of ["submitTransaction", "call"] as const) {
      const main = node("mainnet");
      const other = node("testnet-10");
      other.state.answer = officialTxIdOf(tx);
      const provider = new LoadBalancedRpcProvider([
        new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: main.fake.factory, expectedNetworkId: "mainnet" } as any),
        new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28212", rpcFactory: other.fake.factory, expectedNetworkId: "testnet-10" } as any)
      ]);
      const e = await failure(via === "call" ? provider.call("submitTransaction", { transaction: tx }) : provider.submitTransaction(tx as any));
      expectDirectSubmitRefused(e);
      expect({ via, main: main.submits(), other: other.submits(), otherAsked: other.fake.calls.map((c) => c.method), otherConnects: other.fake.connects }).toEqual({
        via,
        main: [],
        other: [],
        otherAsked: [],
        otherConnects: 0
      });
      await provider.close();
    }
  });

  it("a client whose node says mainnet (no network declared), then another: MAINNET_BROADCAST_DISABLED, the second never asked", async () => {
    const tx = payment();
    const said = node("mainnet");
    const other = node("testnet-10");
    other.state.answer = officialTxIdOf(tx);
    const provider = new LoadBalancedRpcProvider([
      new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: said.fake.factory } as any),
      new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28213", rpcFactory: other.fake.factory, expectedNetworkId: "testnet-10" } as any)
    ]);
    const e = await failure(provider.submitTransaction(tx as any));
    expect(e.code).toMatch(/^MAINNET_(?:BROADCAST_DISABLED|DIRECT_SUBMIT_REFUSED)$/);
    expect({ said: said.submits(), other: other.submits(), otherAsked: other.fake.calls.map((c) => c.method) }).toEqual({ said: [], other: [], otherAsked: [] });
    await provider.close();
  });

  it("unchanged: a client that could not send (its node unreachable) fails over to the next, which sends once", async () => {
    const tx = payment();
    const down = fakeOfficialRpc({}, { connectError: new Error("connect ECONNREFUSED 127.0.0.1:28214") });
    const up = node("testnet-10");
    up.state.answer = officialTxIdOf(tx);
    const provider = new LoadBalancedRpcProvider([
      new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28214", rpcFactory: down.factory, expectedNetworkId: "testnet-10" } as any),
      new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28215", rpcFactory: up.fake.factory, expectedNetworkId: "testnet-10" } as any)
    ]);
    const sent: any = await provider.submitTransaction(tx as any, { expectedTxId: up.state.answer });
    expect(sent.transactionId).toBe(up.state.answer);
    expect(up.submits()).toHaveLength(1);
    await provider.close();
  });
});

describe("MAINNET-ONE-DOOR-1 · a client used as another network never submits to a node that says mainnet", () => {
  it("a client that declares no network, or one used as testnet-10: the node's answers decide, and nothing is submitted", async () => {
    const undeclared = node("mainnet");
    const session = new (OfficialRpcSession as any)(URL, 2000, undeclared.fake.factory, undefined) as OfficialRpcSession;
    expect((await failure(session.request("submitTransaction", { transaction: payment() }))).code).toBe("MAINNET_BROADCAST_DISABLED");
    expect(undeclared.submits()).toEqual([]);
    await session.close();

    const asTestnet = node("mainnet");
    const client = new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: asTestnet.fake.factory, expectedNetworkId: "testnet-10" } as any);
    expect((await failure(client.submitTransaction(payment() as any))).code).toBe("NODE_NETWORK_MISMATCH");
    expect(asTestnet.submits()).toEqual([]);
    await client.close();
  });

  it("a node that said simnet when the connection opened and says mainnet right before the submit: refused, nothing submitted", async () => {
    const n = node("simnet");
    const session = new (OfficialRpcSession as any)(URL, 2000, n.fake.factory, "simnet") as OfficialRpcSession;
    await session.request("getBlockDagInfo");
    n.state.network = "mainnet";
    const e = await failure(session.request("submitTransaction", { transaction: payment() }));
    expect(e.code).toBe("MAINNET_BROADCAST_DISABLED");
    expect(n.submits()).toEqual([]);
    await session.close();
  });
});

describe("MAINNET-ONE-DOOR-1 · what the package exports (T2 inverted)", () => {
  it("no export issues, checks, retires or redeems a mainnet confirmation; the clients are still exported, and refuse", () => {
    const names = Object.keys(publicApi);
    expect(names.filter((n) => /confirm|approv|redeem|retire/i.test(n))).toEqual([]);
    for (const exported of ["JsonWrpcKaspaClient", "KaspaWrpcClient", "KaspaJsonRpcClient", "LoadBalancedRpcProvider", "officialRpcFactory"]) {
      expect(names).toContain(exported);
    }
  });

  it("officialRpcFactory builds a read-only client: its submits refuse on every network before anything is sent, and cannot be put back", async () => {
    // Not a boundary: code in the same process can build its own kaspa-wasm RpcClient (docs/concepts/security-model.md).
    const client: any = officialRpcFactory("ws://127.0.0.1:1");
    for (const method of ["submitTransaction", "submitTransactionReplacement"]) {
      const e = await failure(client[method]({ transaction: payment(), allowOrphan: false }));
      expect(e.code).toBe("OFFICIAL_RPC_FACTORY_READ_ONLY");
      expect(isRpcRequestNotSentError(e)).toBe(true);
      expect(() => {
        client[method] = async () => ({ transactionId: "ab".repeat(32) });
      }).toThrow(TypeError);
      expect(() => Object.defineProperty(client, method, { value: async () => ({}) })).toThrow(TypeError);
      expect((await failure(client[method]({ transaction: payment() }))).code).toBe("OFFICIAL_RPC_FACTORY_READ_ONLY");
    }
  });
});

describe("MAINNET-ONE-DOOR-1 · other networks keep their transport (simnet and testnet compatibility)", () => {
  it("a submit to a testnet-10 or simnet node goes out once; an option the transport does not know never reaches the node", async () => {
    for (const networkId of ["testnet-10", "simnet"]) {
      const { fake, state, submits } = node(networkId);
      const client = new JsonWrpcKaspaClient({ rpcUrl: URL, rpcFactory: fake.factory, expectedNetworkId: networkId } as any);
      const tx = payment();
      state.answer = officialTxIdOf(tx);
      const sent = await client.submitTransaction(tx as any, { expectedTxId: state.answer });
      expect(sent.transactionId).toBe(state.answer);
      await client.submitTransaction(tx as any, { expectedTxId: state.answer, mainnetConfirmation: { anything: true } } as any);
      expect(submits()).toHaveLength(2);
      expect(Object.keys(submits()[1]!.request as object).sort()).toEqual(["allowOrphan", "transaction"]);
      await client.close();
    }
  });
});
