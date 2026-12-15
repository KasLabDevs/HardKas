import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Hardkas, txSendFailureStage, TX_SEND_STAGE_KEY } from "../src/index.js";
import { withClientUrl } from "./helpers/rpc-instance.js";
import { officialSignedPayload, nodeNamesReceived } from "./helpers/official-signed-payload.js";
import { RpcConnectionError, RpcRequestNotSentError, RpcTimeoutError } from "@hardkas/kaspa-rpc";
import {
  calculateContentHash,
  CURRENT_HASH_VERSION,
  expectedScriptPublicKeyHex,
  createLineageTransition,
  HardkasSchemas,
  HARDKAS_VERSION,
  ARTIFACT_VERSION
} from "@hardkas/artifacts";

vi.setConfig({ testTimeout: 60_000 });

// -----------------------------------------------------------------------------
// TX-SEND-STAGE-1 (P2, owner's order 2026-12-07). An error's code alone never says that nothing was sent: an error with
// ANY code can leave sdk.tx.send after its submit call started — a plugin's onBeforeArtifactWrite hook on the
// submission's record (dispatchBeforeHook rethrows it as it is), the event ledger, the lock's release. A caller that read
// "SUBMIT_NOT_SENT" (or any refusal code) from such an error as "nothing was sent" would free a payment the node may
// hold, and another transaction for it could follow. send() now marks every error that leaves it once its submit call
// started ("node-rejected" for the node's own refusal, "may-have-reached-node" for anything else), and wraps an error
// that cannot carry the mark. These cases run the real send() against a stand-in node on loopback (the hermetic setup of
// tx-send-idempotent-1.sdk: a real simnet plan over scripted UTXOs, a signed artifact re-issued from it with an RPC
// payload and its official txid). The invariant checked everywhere: the node received the transaction ⇒ the error's
// stage is not "before-submit".
// -----------------------------------------------------------------------------

const LOOPBACK = "http://127.0.0.1:16110";
// D-02: a send refuses a signed transaction older than 30 days, so the suite runs on a controlled clock (Date only)
const SIGNED_AT = "2026-10-21T00:00:00.000Z";
const NOW = Date.parse("2026-10-21T12:00:00.000Z");
const FROM = "kaspasim:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes65ue9mw6";
const TO = "kaspasim:qrrqglu5g8kh6mfsg4qxa9wq0nv9cauwfwxw70984wkqnw2uwz0w27rvnw0sc";
const script = (address: string) => expectedScriptPublicKeyHex(address)!;
const UTXOS = [
  { outpoint: { transactionId: "a".repeat(64), index: 0 }, address: FROM, amountSompi: 1_000_000_000n, scriptPublicKey: script(FROM), blockDaaScore: 1000n, isCoinbase: false },
  { outpoint: { transactionId: "b".repeat(64), index: 1 }, address: FROM, amountSompi: 500_000_000n, scriptPublicKey: script(FROM), blockDaaScore: 1200n, isCoinbase: false }
];
const H = (n: number) => n.toString(16).padStart(64, "0");

function officialFromPlan(plan: any): { payload: string; txId: string } {
  return officialSignedPayload({
    inputs: plan.inputs.map((i: any) => ({ previousOutpoint: { transactionId: i.outpoint.transactionId, index: i.outpoint.index } })),
    outputs: [
      ...plan.outputs.map((o: any) => ({ amount: o.amountSompi, scriptPublicKey: { version: 0, scriptPublicKey: script(o.address) } })),
      ...(plan.change ? [{ amount: plan.change.amountSompi, scriptPublicKey: { version: 0, scriptPublicKey: script(plan.change.address) } }] : [])
    ]
  });
}

function signedFromPlan(plan: any, payload: string, txId: string): any {
  const s: any = {
    schema: HardkasSchemas.SignedTx,
    schemaVersion: HardkasSchemas.ArtifactV1,
    hardkasVersion: HARDKAS_VERSION,
    version: ARTIFACT_VERSION,
    hashVersion: CURRENT_HASH_VERSION,
    createdAt: SIGNED_AT,
    status: "signed",
    sourcePlanId: plan.planId,
    networkId: plan.networkId,
    mode: plan.mode,
    execution: plan.execution,
    from: { address: plan.from.address },
    to: { address: plan.to.address },
    amountSompi: plan.amountSompi,
    txId,
    signedTransaction: { format: "hex", payload },
    lineage: createLineageTransition(plan, HardkasSchemas.SignedTx),
    ...(plan.workflowId ? { workflowId: plan.workflowId } : {}),
    ...(plan.assumptionLevel ? { assumptionLevel: plan.assumptionLevel } : {})
  };
  s.contentHash = calculateContentHash(s, CURRENT_HASH_VERSION);
  s.lineage.artifactId = s.contentHash;
  s.signedId = `signed-${s.contentHash.slice(0, 16)}`;
  return s;
}

/** A stand-in rusty-kaspa node that says what it RECEIVED (a request the client says was never written is not received). */
class StageNode {
  sinkBlueScore = 5000n;
  virtualDaaScore = 1_000_000n;
  chain: Array<{ hash: string; blueScore: bigint; daaScore: bigint; accepted: string[] }> = [{ hash: H(1), blueScore: 5000n, daaScore: 1_000_000n, accepted: [] }];
  mempool = new Set<string>();
  received: string[] = [];
  /** What the next submitTransaction does. */
  next: "accept" | "reject" | "lose-answer" | "not-written" = "accept";
  /** What getServerInfo does (the send's sync check reads it before anything is sent). */
  serverInfo: "synced" | "connection-failed" | "timeout" = "synced";
  get sink() {
    return this.chain[this.chain.length - 1]!.hash;
  }
  async submit(transaction: unknown): Promise<{ transactionId: string }> {
    const { transactionId: txId } = await nodeNamesReceived(transaction);
    const mode = this.next;
    this.next = "accept";
    if (mode === "not-written") throw new RpcRequestNotSentError("submitTransaction was not sent: the connection was closed before the request was written");
    this.received.push(txId);
    if (this.mempool.has(txId)) throw new Error(`Rejected transaction ${txId}: transaction ${txId} is already in the mempool`);
    // rusty-kaspa 2.1.0: a policy refusal, the node does not take it
    if (mode === "reject") throw new Error(`Rejected transaction ${txId}: transaction ${txId} is not standard: the fee is too low`);
    this.mempool.add(txId);
    if (mode === "lose-answer") throw new Error("RPC request timed out after 30000ms (socket hang up)");
    return { transactionId: txId };
  }
  async getServerInfo() {
    if (this.serverInfo === "connection-failed") throw new RpcConnectionError("connect ECONNREFUSED 127.0.0.1:16110");
    if (this.serverInfo === "timeout") throw new RpcTimeoutError("RPC request getServerInfo timed out after 5000ms");
    return { networkId: "simnet", serverVersion: "2.1.0", isSynced: true, hasUtxoIndex: true };
  }
  call(method: string, params: any): any {
    switch (method) {
      case "getBlockDagInfo":
        return { networkName: "simnet", virtualDaaScore: this.virtualDaaScore.toString(), sink: this.sink, pruningPointHash: this.chain[0]!.hash };
      case "getServerInfo":
        return { networkId: "simnet", serverVersion: "2.1.0", isSynced: true, hasUtxoIndex: true };
      case "getSinkBlueScore":
        return { blueScore: this.sinkBlueScore.toString() };
      case "getMempoolEntry": {
        if (!this.mempool.has(params.transactionId)) throw Object.assign(new Error("transaction not found"), { code: "RPC_NOT_FOUND" });
        return { mempoolEntry: { isOrphan: false, fee: "2000" } };
      }
      case "getVirtualChainFromBlock": {
        const idx = this.chain.findIndex((b) => b.hash === params.startHash);
        if (idx < 0) throw Object.assign(new Error(`block ${params.startHash} not found`), { code: "RPC_NOT_FOUND" });
        const added = this.chain.slice(idx + 1);
        return {
          removedChainBlockHashes: [],
          addedChainBlockHashes: added.map((b) => b.hash),
          acceptedTransactionIds: added.map((b) => ({ acceptingBlockHash: b.hash, acceptedTransactionIds: b.accepted }))
        };
      }
      case "getBlock": {
        const b = this.chain.find((x) => x.hash === params.hash);
        if (!b) throw Object.assign(new Error("block not found"), { code: "RPC_NOT_FOUND" });
        return { block: { header: { blueScore: b.blueScore.toString(), daaScore: b.daaScore.toString() } } };
      }
      default:
        throw new Error(`unscripted rpc ${method}`);
    }
  }
}

async function outcome(p: Promise<unknown>) {
  try {
    return { result: (await p) as any, error: undefined as any };
  } catch (error: any) {
    return { result: undefined as any, error };
  }
}

/** A plugin whose hook on the submission's record throws `make()` (once, or every time). */
function failingRecordPlugin(make: () => unknown, times = 1) {
  let left = times;
  return {
    name: "tx-send-stage-test",
    version: "0.0.0",
    hooks: {
      onBeforeArtifactWrite: async (ctx: any) => {
        if (ctx?.artifact?.schema === HardkasSchemas.TxSubmissionV1 && left > 0) {
          left--;
          throw make();
        }
      }
    }
  };
}

/** An error already carrying a mark of its own (non-configurable: send() cannot change it). */
function preMarked(value: string, code: string): Error {
  const e = Object.assign(new Error(`forged ${code}. Nothing was sent or recorded.`), { code });
  Object.defineProperty(e, TX_SEND_STAGE_KEY, { value, writable: false, enumerable: false, configurable: false });
  return e;
}

describe("TX-SEND-STAGE-1 · an error that leaves sdk.tx.send after its submit call started never reads as 'nothing was sent'", () => {
  let ws: string;
  let node: StageNode;
  let plan: any;
  let official: { payload: string; txId: string };
  let signed: any;

  async function openSdk(plugins: unknown[] = []): Promise<any> {
    const sdk: any = await Hardkas.create({ cwd: ws, autoBootstrap: true, network: "simnet" });
    const cfg: any = sdk.config.config;
    cfg.networks = { ...(cfg.networks ?? {}), simnet: { kind: "kaspa-node", network: "simnet", rpcUrl: "ws://127.0.0.1:1" } };
    vi.spyOn(sdk.rpc, "getUtxosByAddress").mockImplementation(async () => UTXOS.map((u) => ({ ...u })) as any);
    vi.spyOn(sdk.rpc, "getMempoolEntriesByAddresses").mockResolvedValue({ entries: [] } as any);
    vi.spyOn(sdk.rpc, "getBlockDagInfo").mockImplementation(async () => ({ networkId: "simnet", virtualDaaScore: node.virtualDaaScore, tipHashes: [node.sink], virtualParentHashes: [node.sink], sink: node.sink }) as any);
    vi.spyOn(sdk.rpc, "getServerInfo").mockImplementation(async () => node.getServerInfo() as any);
    vi.spyOn(sdk.rpc, "getSinkBlueScore").mockImplementation(async () => ({ blueScore: node.sinkBlueScore.toString() }) as any);
    vi.spyOn(sdk.rpc, "call").mockImplementation(async (method: string, params: any) => node.call(method, params));
    vi.spyOn(sdk.rpc, "submitTransaction").mockImplementation(async (transaction: any) => node.submit(transaction));
    withClientUrl(sdk, LOOPBACK);
    for (const p of plugins) (sdk.plugins as any).plugins.push(p);
    return sdk;
  }

  /** The invariant: the node received the transaction ⇒ the stage is not before-submit. */
  function expectInvariant(error: unknown) {
    if (node.received.includes(official.txId)) expect(txSendFailureStage(error)).not.toBe("before-submit");
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-tss1-"));
    fs.mkdirSync(path.join(ws, ".hardkas"));
    node = new StageNode();
    const sdk = await openSdk();
    plan = await sdk.tx.plan({
      from: { name: FROM, kind: "external-wallet", network: "simnet", address: FROM } as any,
      to: { name: TO, kind: "external-wallet", network: "simnet", address: TO } as any,
      amount: "3",
      feeRate: 1000n
    });
    await sdk.artifacts.write(plan);
    official = officialFromPlan(plan);
    signed = signedFromPlan(plan, official.payload, official.txId);
    await sdk.artifacts.write(signed);
    await sdk.close?.();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it("S0 · control · an accepted send returns, and the node received it once", async () => {
    const sdk = await openSdk();
    const r = await outcome(sdk.tx.send(signed, LOOPBACK));
    expect(r.error, String(r.error?.message)).toBeUndefined();
    expect(r.result.submitted).toBe(true);
    expect(node.received).toEqual([official.txId]);
  });

  it("S1 · the transport says the request was never written → SUBMIT_NOT_SENT, stage before-submit, nothing received", async () => {
    const sdk = await openSdk();
    node.next = "not-written";
    const r = await outcome(sdk.tx.send(signed, LOOPBACK));
    expect(r.error?.code).toBe("SUBMIT_NOT_SENT");
    expect(txSendFailureStage(r.error)).toBe("before-submit");
    expect(node.received).toEqual([]);
  });

  it.each([
    ["connection-failed", "RPC_CONNECTION_FAILED"],
    ["timeout", "RPC_TIMEOUT"]
  ] as const)("S2 · the node cannot be read at the send's sync check (%s) → %s, stage before-submit, nothing received", async (mode, code) => {
    const sdk = await openSdk();
    node.serverInfo = mode;
    const r = await outcome(sdk.tx.send(signed, LOOPBACK));
    expect(r.error?.code).toBe(code);
    expect(txSendFailureStage(r.error)).toBe("before-submit");
    expect(node.received).toEqual([]);
  });

  it("S3 · the node's own refusal → TX_SUBMISSION_REJECTED, stage node-rejected (recorded; the node does not hold it)", async () => {
    const sdk = await openSdk();
    node.next = "reject";
    const r = await outcome(sdk.tx.send(signed, LOOPBACK));
    expect(r.error?.code).toBe("TX_SUBMISSION_REJECTED");
    expect(txSendFailureStage(r.error)).toBe("node-rejected");
    expect(node.mempool.has(official.txId)).toBe(false);
    expectInvariant(r.error);
  });

  it("S4 · the node took it and the answer was lost → TX_SUBMISSION_OUTCOME_UNKNOWN, stage may-have-reached-node", async () => {
    const sdk = await openSdk();
    node.next = "lose-answer";
    const r = await outcome(sdk.tx.send(signed, LOOPBACK));
    expect(r.error?.code).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
    expect(txSendFailureStage(r.error)).toBe("may-have-reached-node");
    expect(node.mempool.has(official.txId)).toBe(true);
    expectInvariant(r.error);
  });

  it.each([
    "SUBMIT_NOT_SENT",
    "MAINNET_CONFIRMATION_REQUIRED",
    "NODE_NOT_SYNCED",
    "RPC_TIMEOUT",
    "RPC_CONNECTION_FAILED",
    "FEE_EXCEEDS_MAX",
    "LOCK_TIME_NOT_REACHED",
    "PAYMENT_OUTCOME_UNRESOLVED",
    "ALREADY_SUBMITTED",
    "TX_SUBMISSION_REJECTED"
  ])(
    "S5 · after the node ACCEPTED it, a plugin's hook on the submission's record throws %s ('Nothing was sent') → the same error, stage may-have-reached-node",
    async (code) => {
      const forged = Object.assign(new Error(`Refusing (${code}). Nothing was sent or recorded.`), { code });
      const sdk = await openSdk([failingRecordPlugin(() => forged)]);
      const r = await outcome(sdk.tx.send(signed, LOOPBACK));
      expect(r.error).toBe(forged);
      expect(r.error.code).toBe(code);
      expect(node.mempool.has(official.txId)).toBe(true);
      expect(txSendFailureStage(r.error)).toBe("may-have-reached-node");
      expectInvariant(r.error);
      // the mark cannot be changed or removed afterwards
      expect(() => Object.defineProperty(r.error, TX_SEND_STAGE_KEY, { value: "before-submit" })).toThrow(TypeError);
      expect(Reflect.deleteProperty(r.error, TX_SEND_STAGE_KEY)).toBe(false);
      expect(txSendFailureStage(r.error)).toBe("may-have-reached-node");
    }
  );

  it("S6 · …and sending the same transaction again broadcasts nothing (the node holds it): ALREADY_SUBMITTED before any submit", async () => {
    const first = await openSdk([failingRecordPlugin(() => Object.assign(new Error("Nothing was sent."), { code: "SUBMIT_NOT_SENT" }))]);
    const r1 = await outcome(first.tx.send(signed, LOOPBACK));
    expect(txSendFailureStage(r1.error)).toBe("may-have-reached-node");
    const again = await openSdk();
    const r2 = await outcome(again.tx.send(signed, LOOPBACK));
    expect(node.received).toEqual([official.txId]);
    if (r2.error) {
      expect(r2.error.code).toBe("ALREADY_SUBMITTED");
      expect(txSendFailureStage(r2.error)).toBe("before-submit");
    } else {
      expect(r2.result.alreadySubmitted).toBe(true);
    }
  });

  it("S7 · a new transaction for the same payment is refused at planning while that broadcast has no recorded outcome (MB-02)", async () => {
    const first = await openSdk([failingRecordPlugin(() => Object.assign(new Error("Nothing was sent."), { code: "SUBMIT_NOT_SENT" }))]);
    await outcome(first.tx.send(signed, LOOPBACK));
    const sdk = await openSdk();
    const replan = await outcome(
      sdk.tx.plan({
        from: { name: FROM, kind: "external-wallet", network: "simnet", address: FROM } as any,
        to: { name: TO, kind: "external-wallet", network: "simnet", address: TO } as any,
        amount: "3",
        feeRate: 2000n
      })
    );
    expect(replan.error?.code).toBe("PAYMENT_OUTCOME_UNRESOLVED");
    expect(node.received).toEqual([official.txId]);
  });

  it.each([
    ["a frozen error", () => Object.freeze(Object.assign(new Error("Nothing was sent."), { code: "SUBMIT_NOT_SENT" }))],
    ["a primitive", () => "SUBMIT_NOT_SENT: nothing was sent"],
    ["an error pre-marked before-submit", () => preMarked("before-submit", "SUBMIT_NOT_SENT")],
    ["an error pre-marked node-rejected", () => preMarked("node-rejected", "TX_SUBMISSION_REJECTED")],
    ["a proxy that refuses every property", () => new Proxy(Object.assign(new Error("Nothing was sent."), { code: "SUBMIT_NOT_SENT" }), { defineProperty: () => false })]
  ] as const)("S8 · after the submit, %s cannot carry the mark → wrapped in TX_SUBMISSION_OUTCOME_UNKNOWN that does, its cause the original", async (_label, make) => {
    let thrown: unknown;
    const sdk = await openSdk([failingRecordPlugin(() => (thrown = make()))]);
    const r = await outcome(sdk.tx.send(signed, LOOPBACK));
    expect(r.error).not.toBe(thrown);
    expect(r.error?.code).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
    expect(r.error?.cause).toBe(thrown);
    expect(txSendFailureStage(r.error)).toBe("may-have-reached-node");
    expectInvariant(r.error);
  });

  it("S9 · two concurrent sends of the transaction, the first failing after its submit: ONE broadcast, and neither error reads as 'nothing reached the node' while the node holds it", async () => {
    const a = await openSdk([failingRecordPlugin(() => Object.assign(new Error("Nothing was sent."), { code: "SUBMIT_NOT_SENT" }))]);
    const b = await openSdk();
    const [ra, rb] = await Promise.all([outcome(a.tx.send(signed, LOOPBACK)), outcome(b.tx.send(signed, LOOPBACK))]);
    expect(node.received).toEqual([official.txId]);
    for (const r of [ra, rb]) {
      if (!r.error) {
        expect(r.result.submitted === true || r.result.alreadySubmitted === true).toBe(true);
        continue;
      }
      const stage = txSendFailureStage(r.error);
      // before the submit only ALREADY_SUBMITTED (the node holds it) — never a "not sent" refusal
      if (stage === "before-submit") expect(r.error.code).toBe("ALREADY_SUBMITTED");
      else expect(stage).toBe("may-have-reached-node");
    }
  });

  it("S10 · the reading itself: no mark → before-submit; an unreadable or unknown mark → may-have-reached-node", () => {
    expect(txSendFailureStage(new Error("x"))).toBe("before-submit");
    expect(txSendFailureStage("x")).toBe("before-submit");
    expect(txSendFailureStage(undefined)).toBe("before-submit");
    expect(TX_SEND_STAGE_KEY).toBe(Symbol.for("@hardkas/sdk:tx-send-stage"));
    const getter = new Error("x");
    Object.defineProperty(getter, TX_SEND_STAGE_KEY, { get: () => "node-rejected" });
    expect(txSendFailureStage(getter)).toBe("may-have-reached-node");
    expect(txSendFailureStage(preMarked("before-submit", "SUBMIT_NOT_SENT"))).toBe("may-have-reached-node");
    expect(txSendFailureStage(preMarked("node-rejected", "TX_SUBMISSION_REJECTED"))).toBe("node-rejected");
    const hostile = new Proxy(new Error("x"), {
      getOwnPropertyDescriptor: () => {
        throw new Error("no");
      }
    });
    expect(txSendFailureStage(hostile)).toBe("may-have-reached-node");
  });
});
