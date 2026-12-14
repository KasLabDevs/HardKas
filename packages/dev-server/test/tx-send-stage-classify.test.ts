import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";

// TX-06 / ESCALÓN 4 · P38: these cases run a server that opted in to auto-signing, on a local simnet (a network that
// broadcasts), so that every request carries a payment the send guard can block.
beforeAll(() => {
  process.env.HARDKAS_DEV_SERVER_AUTOSIGN = "1";
});
afterAll(() => {
  delete process.env.HARDKAS_DEV_SERVER_AUTOSIGN;
});
import { Hono } from "hono";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// -----------------------------------------------------------------------------
// TX-SEND-STAGE-1 (P2, owner's order 2026-12-07) · the dev server's POST /api/tx/send classifies a failed send into four
// outcomes — not sent, rejected (the node's own refusal), already submitted, unknown — from where sdk.tx.send says the
// send stood FIRST and from the error's code only for a failure before the submit call. Before this, a code in
// NOT_SENT_CODES was read as "nothing was sent" wherever it came from, and an error with any code can leave sdk.tx.send
// after its submit (a plugin's hook, the ledger): the guard then freed a payment the node may hold, and the next request
// planned, signed and broadcast a second transaction for it.
//
// The stand-in SDK marks its errors exactly as the real sdk.tx.send does (tx-send-stage-1.sdk.test.ts proves the real
// one): an own, non-writable, non-configurable property under Symbol.for("@hardkas/sdk:tx-send-stage"). The pin below
// checks the route's key and reading against the real SDK's. The stand-in node counts what it RECEIVED; the property
// checked everywhere: when the node received a transaction, the answer is never "not-sent", and while its outcome is
// unknown no second transaction for the same payment reaches the node.
// -----------------------------------------------------------------------------

type Next =
  | { kind: "accept" }
  | { kind: "before"; code?: string }
  | { kind: "after"; code?: string }
  | { kind: "rejected" }
  | { kind: "forged-rejected"; code: string }
  | { kind: "already" }
  | { kind: "tx-already"; recordedRejection?: string }
  | { kind: "returned-then-broken" }
  | { kind: "already-returned" }
  | { kind: "unreadable-error" }
  | { kind: "unreadable-mark" }
  | { kind: "hang-then-after"; code: string };

const node = vi.hoisted(() => ({
  cwd: "",
  network: "simnet" as string,
  plans: 0,
  signs: 0,
  received: [] as string[],
  next: { kind: "accept" } as any,
  release: undefined as undefined | (() => void)
}));

vi.mock("@hardkas/sdk", () => {
  const STAGE = Symbol.for("@hardkas/sdk:tx-send-stage");
  const txIdOf = (n: number) => n.toString(16).padStart(64, "0");
  const marked = (e: Error, value: string) => {
    Object.defineProperty(e, STAGE, { value, writable: false, enumerable: false, configurable: false });
    return e;
  };
  const coded = (code: string, message: string) => Object.assign(new Error(message), { code });
  const acceptedReceipt = (txId: string) => {
    const receipt = { schema: "hardkas.txSubmission.v1", txId, submitResult: { accepted: true, transactionId: txId } };
    return { receipt, submission: receipt, txId, submitted: true };
  };
  return {
    Hardkas: {
      create: vi.fn(async () => ({
        get cwd() {
          return node.cwd;
        },
        get network() {
          return node.network;
        },
        tx: {
          plan: vi.fn(async () => ({ id: `plan-${++node.plans}` })),
          sign: vi.fn(async (plan: any) => ({ signedId: `signed-${++node.signs}`, txId: txIdOf(node.signs), plan: plan.id })),
          simulate: vi.fn(async (signed: any) => ({ receipt: { txId: signed.txId, mode: "simulator" } })),
          send: vi.fn(async (signed: any) => {
            const next = node.next;
            node.next = { kind: "accept" };
            switch (next.kind) {
              case "accept":
                node.received.push(signed.txId);
                return acceptedReceipt(signed.txId);
              case "before":
                // a refusal before the submit call: nothing reached the node, no mark
                throw coded(next.code ?? "SUBMIT_NOT_SENT", `Refusing (${next.code ?? "SUBMIT_NOT_SENT"}). Nothing was sent or recorded.`);
              case "after":
                // the node received it; an error with this code left send() afterwards (a plugin's hook): marked
                node.received.push(signed.txId);
                throw marked(coded(next.code ?? "SUBMIT_NOT_SENT", `Refusing (${next.code}). Nothing was sent or recorded.`), "may-have-reached-node");
              case "rejected":
                node.received.push(signed.txId);
                throw marked(coded("TX_SUBMISSION_REJECTED", `Node rejected transaction ${signed.txId} (Rejected transaction ${signed.txId}: not standard)`), "node-rejected");
              case "forged-rejected":
                node.received.push(signed.txId);
                throw marked(coded(next.code, "forged"), "node-rejected");
              case "already":
                throw coded("ALREADY_SUBMITTED", `Transaction ${signed.txId} is already held by the node; nothing was sent.`);
              case "tx-already":
                throw Object.assign(coded("TX_ALREADY_SUBMITTED", `Transaction ${signed.txId} was not sent again. Nothing was sent.`), {
                  metadata: next.recordedRejection ? { recordedRejection: next.recordedRejection } : undefined
                });
              case "returned-then-broken":
                node.received.push(signed.txId);
                return {
                  get receipt() {
                    throw coded("SUBMIT_NOT_SENT", "the receipt could not be read. Nothing was sent.");
                  }
                };
              case "already-returned": {
                const receipt = { schema: "hardkas.txSubmission.v1", txId: signed.txId, submitResult: { accepted: true, transactionId: signed.txId } };
                return { receipt, submission: receipt, txId: signed.txId, submitted: false, alreadySubmitted: true };
              }
              case "unreadable-error":
                throw new Proxy(new Error("x"), {
                  get: () => {
                    throw new Error("no field can be read");
                  },
                  getPrototypeOf: () => {
                    throw new Error("no prototype");
                  }
                });
              case "unreadable-mark":
                node.received.push(signed.txId);
                throw new Proxy(coded("SUBMIT_NOT_SENT", "Nothing was sent."), {
                  getOwnPropertyDescriptor: () => {
                    throw new Error("the mark cannot be read");
                  }
                });
              case "hang-then-after":
                node.received.push(signed.txId);
                await new Promise<void>((r) => (node.release = r));
                throw marked(coded(next.code, "Nothing was sent."), "may-have-reached-node");
            }
            throw new Error("unscripted");
          })
        }
      }))
    }
  };
});

const { dappTxRoutes } = await import("../src/routes/dapp-tx.js");
const guardModule: any = await import("../src/routes/send-guard.js");
const stageModule = await import("../src/routes/send-stage.js");

const app = new Hono();
app.route("/api/tx", dappTxRoutes);

async function send(body: Record<string, unknown>) {
  const res = await app.request(
    new Request("http://localhost/api/tx/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  );
  return (await res.json()) as any;
}
const PAY = { from: "alice", to: "bob", amountSompi: "1000", allowDevAutoSign: true };
/** The answer's outcome, wherever it is (data on success, error on failure). */
const outcomeOf = (r: any) => (r.ok ? r.data?.outcome : r.error?.outcome);

beforeEach(() => {
  node.cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hk-send-stage-"));
  node.network = "simnet";
  node.plans = 0;
  node.signs = 0;
  node.received = [];
  node.next = { kind: "accept" };
  guardModule.__resetSendGuardForTests?.();
});

const NEW_NOT_SENT = ["RPC_CONNECTION_FAILED", "RPC_TIMEOUT", "FEE_EXCEEDS_MAX", "LOCK_TIME_NOT_REACHED", "LOCK_TIME_UNVERIFIABLE"];
const OLD_NOT_SENT = ["SUBMIT_NOT_SENT", "MAINNET_CONFIRMATION_REQUIRED", "NODE_NOT_SYNCED", "PAYMENT_OUTCOME_UNRESOLVED"];

describe("TX-SEND-STAGE-1 · the classifier (one decision, stage first)", () => {
  const classify = guardModule.classifySendFailure as (i: { code: string | undefined; stage: string; sendReturned: boolean }) => string;

  it("after the submit call started, every code is unknown — only the node's own refusal is rejected", () => {
    for (const code of [...NEW_NOT_SENT, ...OLD_NOT_SENT, "ALREADY_SUBMITTED", "TX_ALREADY_SUBMITTED", "TX_SUBMISSION_REJECTED", undefined]) {
      expect(classify({ code, stage: "may-have-reached-node", sendReturned: false })).toBe("unknown");
    }
    expect(classify({ code: "TX_SUBMISSION_REJECTED", stage: "node-rejected", sendReturned: false })).toBe("rejected");
    for (const code of ["SUBMIT_NOT_SENT", "ALREADY_SUBMITTED", "TX_SUBMISSION_OUTCOME_UNKNOWN", undefined]) {
      expect(classify({ code, stage: "node-rejected", sendReturned: false })).toBe("unknown");
    }
  });

  it("before the submit call: a not-sent code is not-sent, ALREADY_SUBMITTED already-submitted, anything else unknown", () => {
    for (const code of [...NEW_NOT_SENT, ...OLD_NOT_SENT]) expect(classify({ code, stage: "before-submit", sendReturned: false })).toBe("not-sent");
    expect(classify({ code: "ALREADY_SUBMITTED", stage: "before-submit", sendReturned: false })).toBe("already-submitted");
    for (const code of ["TX_ALREADY_SUBMITTED", "INPUTS_SPENT_UNATTRIBUTED", "INPUT_NOT_UNSPENT", "TX_SUBMISSION_REJECTED", "TX_SUBMISSION_OUTCOME_UNKNOWN", "WORKSPACE_LOCKED", "V1_PREFLIGHT_FAILED", undefined]) {
      expect(classify({ code, stage: "before-submit", sendReturned: false })).toBe("unknown");
    }
  });

  it("after sdk.tx.send returned, any failure is unknown", () => {
    for (const stage of ["before-submit", "node-rejected", "may-have-reached-node"]) {
      for (const code of ["SUBMIT_NOT_SENT", "ALREADY_SUBMITTED", "TX_SUBMISSION_REJECTED", undefined]) expect(classify({ code, stage, sendReturned: true })).toBe("unknown");
    }
  });
});

describe("TX-SEND-STAGE-1 · the route's key and reading are the SDK's (pin)", () => {
  it("the key is the SDK's TX_SEND_STAGE_KEY, and both readings agree on every kind of error", async () => {
    const real: any = await vi.importActual("@hardkas/sdk");
    expect(stageModule.TX_SEND_STAGE_KEY).toBe(real.TX_SEND_STAGE_KEY);
    const mark = (value: unknown, extra: Partial<PropertyDescriptor> = {}) => {
      const e = new Error("x");
      Object.defineProperty(e, real.TX_SEND_STAGE_KEY, { value, writable: false, configurable: false, ...extra });
      return e;
    };
    const getter = new Error("x");
    Object.defineProperty(getter, real.TX_SEND_STAGE_KEY, { get: () => "node-rejected" });
    const samples: unknown[] = [
      new Error("x"),
      "x",
      undefined,
      null,
      42,
      mark("node-rejected"),
      mark("may-have-reached-node"),
      mark("before-submit"),
      mark("anything"),
      getter,
      Object.freeze(new Error("x")),
      new Proxy(new Error("x"), {
        getOwnPropertyDescriptor: () => {
          throw new Error("no");
        }
      })
    ];
    for (const s of samples) expect(stageModule.sendFailureStageOf(s)).toBe(real.txSendFailureStage(s));
  });
});

describe("TX-SEND-STAGE-1 · POST /api/tx/send: four outcomes, and no second transaction while one may be at the node", () => {
  it.each([...NEW_NOT_SENT, ...OLD_NOT_SENT])("%s before the submit call → not-sent with its code; the same payment can be sent again", async (code) => {
    node.next = { kind: "before", code };
    const first = await send(PAY);
    expect(first.ok).toBe(false);
    expect(first.error.code).toBe(code);
    expect(first.error.outcome).toBe("not-sent");
    expect(first.error.stage).toBe("before-submit");
    expect(node.received).toEqual([]);
    const again = await send(PAY);
    expect(again.ok).toBe(true);
    expect(again.data.outcome).toBe("accepted");
    expect(node.received).toHaveLength(1);
  });

  it.each([...NEW_NOT_SENT, ...OLD_NOT_SENT, "ALREADY_SUBMITTED", "TX_SUBMISSION_REJECTED"])(
    "%s AFTER the submit call (the node received it) → unknown; the same payment is refused; ONE transaction reached the node",
    async (code) => {
      node.next = { kind: "after", code };
      const first = await send(PAY);
      expect(first.error.code).toBe("TX_SEND_OUTCOME_UNKNOWN");
      expect(first.error.outcome).toBe("unknown");
      expect(first.error.sdkCode).toBe(code);
      expect(first.error.stage).toBe("may-have-reached-node");
      const again = await send(PAY);
      expect(again.error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
      expect(again.error.outcome).toBe("not-sent");
      expect(node.received).toHaveLength(1);
      expect(node.plans).toBe(1);
    }
  );

  it("the node's own refusal → rejected (TX_SUBMISSION_REJECTED); the payment can be planned again", async () => {
    node.next = { kind: "rejected" };
    const first = await send(PAY);
    expect(first.error.code).toBe("TX_SUBMISSION_REJECTED");
    expect(first.error.outcome).toBe("rejected");
    expect(first.error.stage).toBe("node-rejected");
    const again = await send(PAY);
    expect(again.ok).toBe(true);
    expect(node.received).toHaveLength(2);
  });

  it("a node-rejected mark on any other error → unknown, blocked", async () => {
    node.next = { kind: "forged-rejected", code: "SUBMIT_NOT_SENT" };
    const first = await send(PAY);
    expect(first.error.outcome).toBe("unknown");
    expect((await send(PAY)).error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
    expect(node.received).toHaveLength(1);
  });

  it("ALREADY_SUBMITTED before the submit call → already-submitted: nothing sent now, the node holds it", async () => {
    node.next = { kind: "already" };
    const first = await send(PAY);
    expect(first.error.code).toBe("ALREADY_SUBMITTED");
    expect(first.error.outcome).toBe("already-submitted");
    expect(first.error.message).toMatch(/Do not pay again/);
    expect(node.received).toEqual([]);
  });

  it.each([undefined, "SEQUENCE_LOCK_REJECTED"])(
    "TX_ALREADY_SUBMITTED before the submit call (recorded rejection: %s) → unknown, blocked: an earlier submission of it is not settled here",
    async (recordedRejection) => {
      node.next = { kind: "tx-already", ...(recordedRejection ? { recordedRejection } : {}) };
      const first = await send(PAY);
      expect(first.error.code).toBe("TX_SEND_OUTCOME_UNKNOWN");
      expect(first.error.outcome).toBe("unknown");
      expect(first.error.sdkCode).toBe("TX_ALREADY_SUBMITTED");
      expect(first.error.message).toMatch(/refused before its submit call/);
      expect((await send(PAY)).error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
    }
  );

  it("a failure after sdk.tx.send returned (whatever its code) → unknown, blocked", async () => {
    node.next = { kind: "returned-then-broken" };
    const first = await send(PAY);
    expect(first.error.code).toBe("TX_SEND_OUTCOME_UNKNOWN");
    expect(first.error.outcome).toBe("unknown");
    expect((await send(PAY)).error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
    expect(node.received).toHaveLength(1);
  });

  it("an error whose fields cannot be read, or whose mark cannot be read → unknown, blocked", async () => {
    node.next = { kind: "unreadable-error" };
    const a = await send(PAY);
    expect(a.error.outcome).toBe("unknown");
    expect((await send(PAY)).error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
    guardModule.__resetSendGuardForTests();
    node.cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hk-send-stage-"));
    node.next = { kind: "unreadable-mark" };
    const b = await send(PAY);
    expect(b.error.outcome).toBe("unknown");
    expect(b.error.stage).toBe("may-have-reached-node");
    expect((await send(PAY)).error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
  });

  it("a send that found its transaction already held → already-submitted (success), with the warning not to pay again", async () => {
    node.next = { kind: "already-returned" };
    const r = await send(PAY);
    expect(r.ok).toBe(true);
    expect(r.data.outcome).toBe("already-submitted");
    expect(r.data.warnings[0]).toMatch(/Do not pay again/);
  });

  it("concurrency: a send held after its submit; the same payment meanwhile → TX_SEND_IN_PROGRESS; it then fails with a 'not sent' code → unknown; afterwards → refused. ONE transaction", async () => {
    node.next = { kind: "hang-then-after", code: "SUBMIT_NOT_SENT" };
    const firstP = send(PAY);
    await vi.waitFor(() => expect(node.received).toHaveLength(1));
    const during = await send(PAY);
    expect(during.error.code).toBe("TX_SEND_IN_PROGRESS");
    node.release?.();
    const first = await firstP;
    expect(first.error.outcome).toBe("unknown");
    expect((await send(PAY)).error.code).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
    expect(node.received).toHaveLength(1);
  });

  it("retries with the same idempotency key replay the recorded answer: nothing planned or sent again", async () => {
    node.next = { kind: "after", code: "RPC_TIMEOUT" };
    const first = await send({ ...PAY, idempotencyKey: "stage-1" });
    const again = await send({ ...PAY, idempotencyKey: "stage-1" });
    expect(again).toEqual(first);
    expect(node.plans).toBe(1);
    expect(node.received).toHaveLength(1);
  });

  it("after a restart the guard replays its log: unknown stays blocking, already-submitted and rejected do not; an outcome it does not know blocks", async () => {
    const guard = guardModule.sendGuardFor(node.cwd);
    const record = (outcome: string, to: string, txId: string) => {
      const body = { ...PAY, to };
      const begun = guard.begin(body, "simnet", true);
      expect(begun.ok).toBe(true);
      expect(guard.signed(begun.pending, txId)).toBe(true);
      guard.finish(begun.pending, outcome as any, txId, { status: 500, body: {} });
      return body;
    };
    const unknown = record("unknown", "u", "1".repeat(64));
    const already = record("already-submitted", "a", "2".repeat(64));
    const rejected = record("rejected", "r", "3".repeat(64));
    const strange = record("some-future-outcome", "s", "4".repeat(64));
    for (const restarted of [false, true]) {
      if (restarted) guardModule.__resetSendGuardForTests();
      const g = guardModule.sendGuardFor(node.cwd);
      expect(g.admit(unknown, "simnet", true).kind).toBe("refuse");
      expect(g.admit(strange, "simnet", true).kind).toBe("refuse");
      expect(g.admit(already, "simnet", true).kind).toBe("proceed");
      expect(g.admit(rejected, "simnet", true).kind).toBe("proceed");
    }
  });

  it("the property, over every scenario: the node received this request's transaction ⇒ the answer is not 'not-sent', and a blocked payment never reaches the node twice", async () => {
    const scenarios: Next[] = [
      { kind: "accept" },
      ...NEW_NOT_SENT.map((code) => ({ kind: "before" as const, code })),
      ...[...NEW_NOT_SENT, ...OLD_NOT_SENT].map((code) => ({ kind: "after" as const, code })),
      { kind: "rejected" },
      { kind: "forged-rejected", code: "RPC_TIMEOUT" },
      { kind: "already" },
      { kind: "tx-already" },
      { kind: "returned-then-broken" },
      { kind: "unreadable-mark" }
    ];
    for (const scenario of scenarios) {
      guardModule.__resetSendGuardForTests();
      node.cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hk-send-stage-"));
      node.received = [];
      node.next = scenario;
      const first = await send(PAY);
      const reached = node.received.length > 0;
      if (reached) expect(outcomeOf(first), JSON.stringify(scenario)).not.toBe("not-sent");
      const blocked = outcomeOf(first) === "unknown";
      const second = await send(PAY);
      if (blocked) {
        expect(second.error?.code, JSON.stringify(scenario)).toBe("PRIOR_SEND_OUTCOME_UNKNOWN");
        expect(node.received.length, JSON.stringify(scenario)).toBe(reached ? 1 : 0);
      }
    }
  });
});
