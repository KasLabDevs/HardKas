import { describe, it, expect, vi, beforeEach } from "vitest";

// MAINNET-ONE-DOOR-1: the console device is played by the test, the door's connection is a stand-in (no socket), and
// the time limits are short.
vi.mock("../src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("./helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
const door = vi.hoisted(() => ({ make: undefined as undefined | ((url: string) => unknown), urls: [] as string[] }));
vi.mock("../src/mainnet-door/door-client.js", () => ({
  doorClientFor: (url: string) => {
    door.urls.push(url);
    if (!door.make) throw new Error("no stand-in client");
    return door.make(url);
  }
}));
vi.mock("../src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 400,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 400,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 400
}));

import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { RpcSubmitOutcomeUnknownError, isRpcRequestNotSentError, officialTxIdOf } from "@hardkas/kaspa-rpc";
import {
  askMainnetSendAtConsole,
  mainnetReviewText,
  payloadDigestOf,
  redeemMainnetSendApproval,
  type MainnetSendBinding,
  type MainnetSendReview
} from "../src/mainnet-door/question.js";
import { doorEndpointOf, submitThroughMainnetDoor } from "../src/mainnet-door/submit.js";
import { anotherCode, consoleFake } from "./helpers/fake-console-device.js";

// -----------------------------------------------------------------------------
// MAINNET-ONE-DOOR-1 · the approval and the door (REVIEW.md 16.4's T5 inverted, plus reuse, binding, concurrency,
// transport errors and unknown outcomes). The approval is issued only after the person typed the code at the console,
// is bound to the transaction (its id and every byte of it), its plan, the network and the endpoint, and is good for
// one submit. The door opens its own connection, asks the node who it is on it, redeems the approval against exactly
// what it sends, submits once and always releases the connection.
// -----------------------------------------------------------------------------

const P2PK = (byte: string) => `000020${byte.repeat(32)}ac`;
const ENDPOINT_URL = "ws://127.0.0.1:16110";
const PLAN = "ab".repeat(32);

function payment(amountSompi = "150000000", signatureScript = `41${"00".repeat(65)}`) {
  return {
    version: 0,
    inputs: [{ previousOutpoint: { transactionId: "aa".repeat(32), index: 0 }, signatureScript, sequence: "0", sigOpCount: 1 }],
    outputs: [
      { value: amountSompi, scriptPublicKey: P2PK("11") },
      { value: "250000000", scriptPublicKey: P2PK("22") }
    ],
    lockTime: "0",
    subnetworkId: "00".repeat(20),
    gas: "0",
    payload: "",
    storageMass: "0"
  };
}

function reviewAndBinding(tx: ReturnType<typeof payment>, over: Partial<MainnetSendBinding> = {}) {
  const binding: MainnetSendBinding = {
    txId: officialTxIdOf(tx),
    payloadDigest: payloadDigestOf(tx),
    planContentHash: PLAN,
    networkId: "mainnet",
    endpoint: doorEndpointOf(ENDPOINT_URL),
    ...over
  };
  const review: MainnetSendReview = {
    txId: binding.txId,
    networkId: binding.networkId,
    endpoint: binding.endpoint,
    planContentHash: binding.planContentHash,
    outputs: [
      { amountSompi: BigInt(tx.outputs[0]!.value), destination: "kaspa:payee", role: "payment" },
      { amountSompi: BigInt(tx.outputs[1]!.value), destination: "kaspa:payer", role: "change" }
    ],
    inputs: { count: 1, totalSompi: 400002036n }
  };
  return { review, binding };
}

async function approvalFor(tx: ReturnType<typeof payment>, over: Partial<MainnetSendBinding> = {}) {
  const { review, binding } = reviewAndBinding(tx, over);
  consoleFake.answers = ["code"];
  return { approval: await askMainnetSendAtConsole(review, binding), binding, review };
}

function thrown(run: () => unknown): any {
  try {
    run();
  } catch (e) {
    return e;
  }
  return undefined;
}

async function rejection(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a refusal, the call succeeded");
}

/** A stand-in for the door's kaspa-wasm RpcClient. */
function standInClient(options: {
  server?: unknown;
  dag?: unknown;
  synced?: unknown;
  connectError?: Error;
  loseConnectionBeforeSubmit?: boolean;
  submit?: (request: any) => unknown;
} = {}) {
  const calls: string[] = [];
  const sent: any[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const client = {
    async connect() {
      calls.push("connect");
      if (options.connectError) throw options.connectError;
    },
    async disconnect() {
      calls.push("disconnect");
    },
    addEventListener(event: string, callback: (event: unknown) => void) {
      listeners.set(event, callback);
    },
    removeEventListener(event: string) {
      listeners.delete(event);
    },
    async getServerInfo() {
      calls.push("getServerInfo");
      return { networkId: "server" in options ? options.server : "mainnet", isSynced: "synced" in options ? options.synced : true };
    },
    async getBlockDagInfo() {
      calls.push("getBlockDagInfo");
      if (options.loseConnectionBeforeSubmit) listeners.get("disconnect")?.({ type: "disconnect" });
      return { network: "dag" in options ? options.dag : "mainnet" };
    },
    async submitTransaction(request: any) {
      calls.push("submitTransaction");
      sent.push(request);
      return options.submit ? options.submit(request) : { transactionId: officialTxIdOf(request.transaction) };
    }
  };
  return { client, calls, sent, submits: () => calls.filter((c) => c === "submitTransaction").length };
}

const submitArgs = (tx: unknown, approval: unknown, over: Record<string, unknown> = {}) => ({
  url: ENDPOINT_URL,
  allowInsecureTransport: false,
  plainTransaction: tx as Record<string, unknown>,
  txId: officialTxIdOf(tx),
  planContentHash: PLAN,
  approval: approval as any,
  ...over
});

beforeEach(() => {
  consoleFake.reset();
  door.make = undefined;
  door.urls = [];
});

describe("MAINNET-ONE-DOOR-1 · the approval (T5 inverted)", () => {
  it("is issued only for the code the question showed, frozen, and nothing a program builds passes for one: a copy, a JSON copy, a structured clone, a look-alike", async () => {
    const tx = payment();
    const { approval, binding } = await approvalFor(tx);
    expect(Object.isFrozen(approval)).toBe(true);
    expect(approval).toMatchObject({ kind: "mainnetSendApproval", ...binding });
    expect(() => {
      (approval as any).payloadDigest = "00".repeat(32);
    }).toThrow(TypeError);
    const lookAlike = { kind: "mainnetSendApproval", ...binding, approvedAt: new Date().toISOString() };
    for (const forged of [{ ...approval }, JSON.parse(JSON.stringify(approval)), structuredClone(approval), Object.freeze({ ...approval }), lookAlike, true, binding]) {
      const e = thrown(() => redeemMainnetSendApproval(forged, binding));
      expect(e?.code).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(e?.metadata?.reason).toBe("not_issued");
    }
    // none of those used it up: the real one redeems once
    redeemMainnetSendApproval(approval, binding);
    expect(thrown(() => redeemMainnetSendApproval(approval, binding))?.metadata?.reason).toBe("used");
  });

  it("is bound to the txId, every byte of the transaction (another signature over the same transaction differs), the plan, the network and the endpoint; a mismatch refuses and uses it up", async () => {
    const tx = payment();
    const resigned = payment("150000000", `41${"ff".repeat(65)}`);
    // Kaspa ids leave signature scripts out: the same txId, other bytes
    expect(officialTxIdOf(resigned)).toBe(officialTxIdOf(tx));
    const changes: Array<[keyof MainnetSendBinding, string]> = [
      ["txId", "cd".repeat(32)],
      ["payloadDigest", payloadDigestOf(resigned)],
      ["planContentHash", "ef".repeat(32)],
      ["networkId", "testnet-10"],
      ["endpoint", doorEndpointOf("ws://127.0.0.1:16111")]
    ];
    for (const [field, value] of changes) {
      const { approval, binding } = await approvalFor(tx);
      const e = thrown(() => redeemMainnetSendApproval(approval, { ...binding, [field]: value }));
      expect(e?.code, field).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(e?.metadata?.reason, field).toBe("binding_mismatch");
      expect(e?.metadata?.differs, field).toEqual([field]);
      // the attempt used it up: a person is asked again
      expect(thrown(() => redeemMainnetSendApproval(approval, binding))?.metadata?.reason, field).toBe("used");
    }
  });

  it("is never asked for a review that does not describe what it would approve, nor for inputs that hold less than the outputs pay", async () => {
    const tx = payment();
    const { review, binding } = reviewAndBinding(tx);
    consoleFake.answers = ["code", "code", "code"];
    for (const [r, b] of [
      [{ ...review, txId: "cd".repeat(32) }, binding],
      [{ ...review, planContentHash: "ef".repeat(32) }, binding],
      [{ ...review, networkId: "testnet-10" }, binding],
      [{ ...review, inputs: { count: 1, totalSompi: 399999999n } }, binding]
    ] as const) {
      const e = await rejection(askMainnetSendAtConsole(r as MainnetSendReview, b));
      expect(e.code).toBe("MAINNET_CONFIRMATION_REQUIRED");
    }
    expect(consoleFake.opened).toBe(0);
  });

  it("each question has its own code: an answer typed for a lapsed question, or any other answer, confirms nothing; a console that cannot be opened refuses", async () => {
    const tx = payment();
    const { review, binding } = reviewAndBinding(tx);
    let lapsed = "";
    consoleFake.answers = [
      "silence",
      () => lapsed,
      anotherCode,
      { type: "yes" },
      { type: "" },
      "close"
    ];
    const first = await rejection(askMainnetSendAtConsole(review, binding));
    expect(first.metadata?.reason).toBe("not_answered");
    lapsed = consoleFake.codes()[0]!;
    for (const expected of ["declined", "declined", "declined", "declined", "not_answered"]) {
      expect((await rejection(askMainnetSendAtConsole(review, binding))).metadata?.reason).toBe(expected);
    }
    // a question's code is never the one before it (a late answer to that one confirms nothing)
    const codes = consoleFake.codes();
    expect(codes).toHaveLength(6);
    for (let i = 1; i < codes.length; i++) expect(codes[i]).not.toBe(codes[i - 1]);
    // the console device is released however the question ended
    expect(consoleFake.closed).toBe(consoleFake.opened);
    consoleFake.failOpen = new Error("this computer's console device (\\\\.\\CONIN$) could not be opened (ENOENT)");
    const noConsole = await rejection(askMainnetSendAtConsole(review, binding));
    expect(noConsole.metadata?.reason).toBe("no_console");
    expect(String(noConsole.message)).toContain("hardkas tx send <signed.json>");
  });

  it("two questions at once are asked one after the other, each whole, each with its own code", async () => {
    const a = reviewAndBinding(payment("150000000"));
    // another transaction (another amount, another txId) whose outputs the inputs still cover: it is asked, not refused
    const b = reviewAndBinding(payment("149000000"));
    expect(b.binding.txId).not.toBe(a.binding.txId);
    consoleFake.answers = ["code", { type: "no" }];
    const [first, second] = await Promise.allSettled([askMainnetSendAtConsole(a.review, a.binding), askMainnetSendAtConsole(b.review, b.binding)]);
    expect(first.status).toBe("fulfilled");
    expect(second.status).toBe("rejected");
    expect((second as PromiseRejectedResult).reason?.metadata?.reason).toBe("declined");
    expect(consoleFake.opened).toBe(2);
    const text = consoleFake.text();
    expect(text.indexOf(a.binding.txId)).toBeLessThan(text.indexOf("Type "));
    expect(text.indexOf(b.binding.txId)).toBeGreaterThan(text.indexOf("Type "));
    expect(new Set(consoleFake.codes()).size).toBe(2);
  });

  it("the review is HardKAS's own reading, in printable ASCII only", () => {
    const { review } = reviewAndBinding(payment());
    const text = mainnetReviewText({ ...review, endpoint: "ws://node\u001b[2J‮.example:16110" }, 60);
    expect(/[^\x20-\x7e\n]/.test(text)).toBe(false);
    expect(text).toContain("Fee:           0.00002036 KAS (2036 sompi) = what the inputs hold above the outputs total");
  });
});

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("MAINNET-ONE-DOOR-1 · the door (submit.ts)", () => {
  it("sends a copy of exactly the approved transaction, once, on its own connection, after the node says it is mainnet and synced; the connection is released", async () => {
    const tx = payment();
    const { approval } = await approvalFor(tx);
    const stand = standInClient();
    door.make = () => stand.client;
    const args = submitArgs(tx, approval);
    const pending = submitThroughMainnetDoor(args);
    // the caller changes its object right after the call: what leaves is the copy made at the call
    (tx.outputs[0] as any).value = "1";
    const result = await pending;
    expect(result).toEqual({ accepted: true, transactionId: officialTxIdOf(payment()) });
    expect(stand.calls).toEqual(["connect", "getServerInfo", "getBlockDagInfo", "submitTransaction", "disconnect"]);
    expect(stand.sent[0].transaction).not.toBe(tx);
    expect(stand.sent[0].transaction.outputs[0].value).toBe("150000000");
    expect(stand.sent[0].allowOrphan).toBe(false);
    expect(door.urls).toEqual([ENDPOINT_URL]);
  });

  it("an approval is good for one submit: used again, or by two submits at once, only one reaches the node", async () => {
    const tx = payment();
    const { approval } = await approvalFor(tx);
    const stand = standInClient();
    door.make = () => stand.client;
    const results = await Promise.allSettled([submitThroughMainnetDoor(submitArgs(tx, approval)), submitThroughMainnetDoor(submitArgs(tx, approval))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = (results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason;
    expect(refused.code).toBe("MAINNET_CONFIRMATION_REQUIRED");
    expect(isRpcRequestNotSentError(refused)).toBe(true);
    const again = await rejection(submitThroughMainnetDoor(submitArgs(tx, approval)));
    expect(again.metadata?.reason).toBe("used");
    expect(stand.submits()).toBe(1);
    // the refused ones never opened a connection
    expect(door.urls).toHaveLength(1);
  });

  it("what it is about to send must be what was approved: another signature over the same transaction, another plan, another endpoint, an approval for another network — refused before any connection", async () => {
    const tx = payment();
    const resigned = payment("150000000", `41${"ff".repeat(65)}`);
    const stand = standInClient();
    door.make = () => stand.client;
    const cases: Array<[string, (approval: unknown) => ReturnType<typeof submitArgs>, Partial<MainnetSendBinding>]> = [
      ["another signature", (a) => submitArgs(resigned, a), {}],
      ["another plan", (a) => submitArgs(tx, a, { planContentHash: "ef".repeat(32) }), {}],
      ["another endpoint", (a) => submitArgs(tx, a, { url: "ws://127.0.0.1:16111" }), {}],
      ["approved for testnet-10", (a) => submitArgs(tx, a), { networkId: "testnet-10" }]
    ];
    for (const [name, args, over] of cases) {
      const { approval } = await approvalFor(tx, over);
      const e = await rejection(submitThroughMainnetDoor(args(approval)));
      expect(e.code, name).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(isRpcRequestNotSentError(e), name).toBe(true);
    }
    expect(door.urls).toEqual([]);
    expect(stand.submits()).toBe(0);
  });

  it("a remote node over plain ws:// is refused before any connection (INSECURE_TRANSPORT_FORBIDDEN), and the approval is used up", async () => {
    const tx = payment();
    const remote = "ws://mainnet-node.example.invalid:16110";
    const { approval, binding } = await approvalFor(tx, { endpoint: doorEndpointOf(remote) });
    const e = await rejection(submitThroughMainnetDoor(submitArgs(tx, approval, { url: remote })));
    expect(e.code).toBe("INSECURE_TRANSPORT_FORBIDDEN");
    expect(isRpcRequestNotSentError(e)).toBe(true);
    expect(door.urls).toEqual([]);
    expect(thrown(() => redeemMainnetSendApproval(approval, binding))?.metadata?.reason).toBe("used");
  });

  it("asks the node on its own connection right before the submit: another network, two answers that disagree, no answer, not synced, the connection lost — nothing is submitted, the connection is released", async () => {
    const tx = payment();
    const cases: Array<[string, Parameters<typeof standInClient>[0], string]> = [
      ["says testnet-10", { server: "testnet-10", dag: "testnet-10" }, "NODE_NETWORK_MISMATCH"],
      ["answers disagree", { server: "mainnet", dag: "testnet-10" }, "MAINNET_BROADCAST_DISABLED|NODE_NETWORK_MISMATCH"],
      ["dag says nothing", { dag: undefined }, "NODE_NETWORK_UNKNOWN"],
      ["not synced", { synced: false }, "NODE_NOT_SYNCED"],
      ["synced unsaid", { synced: "yes" }, "NODE_NOT_SYNCED"],
      ["connection lost", { loseConnectionBeforeSubmit: true }, ""],
      ["no connection", { connectError: new Error("connect ECONNREFUSED 127.0.0.1:16110") }, ""]
    ];
    for (const [name, options, code] of cases) {
      const { approval } = await approvalFor(tx);
      const stand = standInClient(options);
      door.make = () => stand.client;
      const e = await rejection(submitThroughMainnetDoor(submitArgs(tx, approval)));
      if (code) expect(code.split("|"), name).toContain(e.code);
      expect(isRpcRequestNotSentError(e), name).toBe(true);
      expect(stand.submits(), name).toBe(0);
      expect(stand.calls.at(-1), name).toBe("disconnect");
    }
    // a connection that cannot even be created
    const { approval } = await approvalFor(tx);
    door.make = () => {
      throw new Error("kaspa-wasm could not be loaded");
    };
    const e = await rejection(submitThroughMainnetDoor(submitArgs(tx, approval)));
    expect(isRpcRequestNotSentError(e)).toBe(true);
  });

  it("after the submit call: no answer within the limit, a lost connection, or an answer naming another transaction is an unknown outcome naming the txId (never a rejection, never retried); the node's rejection is its own", async () => {
    const tx = payment();
    const txId = officialTxIdOf(tx);
    const unknown: Array<[string, (request: any) => unknown]> = [
      ["no answer", () => new Promise(() => undefined)],
      ["connection lost", () => Promise.reject(new Error("RPC client is not connected"))],
      ["another transaction", () => ({ transactionId: "ee".repeat(32) })],
      ["no transaction named", () => ({})]
    ];
    for (const [name, submit] of unknown) {
      const { approval } = await approvalFor(tx);
      const stand = standInClient({ submit });
      door.make = () => stand.client;
      const e = await rejection(submitThroughMainnetDoor(submitArgs(tx, approval)));
      expect(e, name).toBeInstanceOf(RpcSubmitOutcomeUnknownError);
      expect(e.txId, name).toBe(txId);
      expect(isRpcRequestNotSentError(e), name).toBe(false);
      expect(stand.submits(), name).toBe(1);
      expect(stand.calls.at(-1), name).toBe("disconnect");
    }
    const { approval } = await approvalFor(tx);
    const stand = standInClient({ submit: () => Promise.reject(new Error("RPC Server (remote error) -> code:0  message:`Rejected transaction: the node refuses it` data:None")) });
    door.make = () => stand.client;
    const e = await rejection(submitThroughMainnetDoor(submitArgs(tx, approval)));
    expect(e).not.toBeInstanceOf(RpcSubmitOutcomeUnknownError);
    expect(isRpcRequestNotSentError(e)).toBe(false);
    expect(String(e.message)).toMatch(/Rejected transaction/);
    expect(stand.submits()).toBe(1);
  });
});
