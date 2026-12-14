import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1: the console device is played by the test (nothing in HardKAS answers the question), and the time
// limits are short. The send's own connection is the real one (kaspa-wasm's RpcClient), to a loopback stand-in node.
vi.mock("../src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("./helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("../src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 1500,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 5000,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 2500
}));
// The send's own check of the inputs (payment-preflight.ts) runs as it is. One test hands the send another reading the
// second time it asks (see "the two readings"); every other test leaves `alter` unset.
const preflight = vi.hoisted(() => ({ calls: 0, alter: undefined as undefined | ((reading: any, call: number) => any) }));
vi.mock("../src/payment-preflight.js", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    preflightPaymentSend: async (input: unknown) => {
      const reading = await actual.preflightPaymentSend(input);
      const call = ++preflight.calls;
      return preflight.alter ? preflight.alter(reading, call) : reading;
    }
  };
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { STALE_ARTIFACT_MAX_AGE_HOURS } from "@hardkas/artifacts";
import { officialTxIdOf } from "@hardkas/kaspa-rpc";
import { Hardkas, completeWalletPayment, connectBrowserWallet, isAuthoredPlan, prepareWalletPayment, recordAuthoredPlan } from "../src/index.js";
import { isPlannerAuthoredPlan, plannerRecordedAt, recordPlanAuthoredHere } from "../src/plan-authorship.js";
import { clearBroadcastAttempt, noteBroadcastAttempt, type BroadcastAttemptNote } from "../src/payment-guard.js";
import { frozen, frozenSignedArtifactCopy } from "../src/mainnet-door/send-checks.js";
import { consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import { fakeKaswareWindow, kaspa, mainnetAddressOf, makeMainnetWorkspace, randomKey, spkHex, startMainnetStandIn, walletPayment } from "./helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// The six test gaps of the adversarial audit of 2026-12-12 (REVIEW.md 18.5). Each of these rules had a purpose of its
// own and no test: it could be lost without a test failing. None was a way in.
//  A46 · an authorship record past its expiry does not count.
//  A28 · the inputs the send's check reads after the answer are the ones it read before the question
//        (MAINNET_INPUTS_CHANGED).
//  A42 · after the answer the node is asked again whether it already holds the transaction.
//  A41 · after the answer, a send of the same payment started meanwhile is dated against the planner's record of the
//        plan, never the plan's own `createdAt`.
//  A26 · on mainnet the plan is read once into a private copy: what the store's object says later reaches nothing.
//  A07 · the copy of a signed artifact (and of a plan) a mainnet send works on is deep-frozen.
// No node and no network: a loopback stand-in that says it serves mainnet; every key is a throwaway key made here.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const made: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let restoreStdin: (() => void) | undefined;

beforeAll(() => {
  kaspa();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-door-authored-"));
  made.push(authored);
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
});
beforeEach(() => {
  consoleFake.reset();
  preflight.calls = 0;
  preflight.alter = undefined;
  restoreStdin = stdinIsTerminal();
});
afterEach(() => {
  restoreStdin?.();
  restoreStdin = undefined;
  preflight.alter = undefined;
  vi.restoreAllMocks();
});
afterAll(() => {
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const openMainnet = (cwd: string) => Hardkas.open({ cwd, network: "mainnet", policy: { allowPublic: true } });

/** What a send did: its result, or the error it threw. */
async function outcomeOf(run: () => Promise<unknown>): Promise<{ sent?: any; code?: string; error?: any }> {
  try {
    return { sent: await run() };
  } catch (e: any) {
    return { code: typeof e?.code === "string" ? e.code : `(no code) ${String(e?.message ?? e)}`, error: e };
  }
}

describe("A46 · an authorship record counts until its expiry, and not after it", () => {
  it("a caller's record and the planner's: both count at the instant of their expiry and neither one millisecond later; the planner's time is gone with it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-authorship-expiry-"));
    made.push(dir);
    const recordOf = (hash: string) => JSON.parse(fs.readFileSync(path.join(dir, hash.slice(0, 2), hash), "utf8"));
    const theirs = { contentHash: "56".repeat(32), planId: "plan-theirs", networkId: "testnet-10" };
    const planned = { contentHash: "78".repeat(32), planId: "plan-planned", networkId: "mainnet" };
    const before = Date.now();
    recordAuthoredPlan(theirs, dir);
    recordPlanAuthoredHere(planned, dir);
    const after = Date.now();

    // a record lives as long as an artifact is fresh (STALE_ARTIFACT_MAX_AGE_HOURS), from the moment it was written
    const lifetime = STALE_ARTIFACT_MAX_AGE_HOURS * 60 * 60 * 1000;
    const expiries = [recordOf(theirs.contentHash).expiresAt, recordOf(planned.contentHash).expiresAt] as number[];
    for (const expiresAt of expiries) {
      expect(expiresAt).toBeGreaterThanOrEqual(before + lifetime);
      expect(expiresAt).toBeLessThanOrEqual(after + lifetime);
    }
    const state = () => [isAuthoredPlan(theirs, dir), isAuthoredPlan(planned, dir), isPlannerAuthoredPlan(planned, dir), typeof plannerRecordedAt(planned, dir)];
    expect(state()).toEqual([true, true, true, "string"]);

    const clock = vi.spyOn(Date, "now");
    try {
      // the last instant of both records
      clock.mockReturnValue(Math.min(...expiries));
      expect(state()).toEqual([true, true, true, "string"]);
      // one millisecond past the later expiry: neither counts, as this user's or as the planner's
      clock.mockReturnValue(Math.max(...expiries) + 1);
      expect(state()).toEqual([false, false, false, "undefined"]);
      // a day later, the same
      clock.mockReturnValue(Math.max(...expiries) + 24 * 60 * 60 * 1000);
      expect(state()).toEqual([false, false, false, "undefined"]);
    } finally {
      clock.mockRestore();
    }
    // the files were not touched: with the clock back, the records count again
    expect(state()).toEqual([true, true, true, "string"]);
  });
});

describe("A07 · the copy a mainnet send works on cannot be changed", () => {
  it("frozenSignedArtifactCopy: a plain copy read once, deep-frozen; a change to it throws and changes nothing, and a change to the caller's object does not reach it", () => {
    let reads = 0;
    const plain = {
      schema: "hardkas.signedTx",
      txId: "ab".repeat(32),
      signedTransaction: { format: "kaspa-rpc-json", payload: { version: 0, inputs: [{ previousOutpoint: { transactionId: "0f".repeat(32), index: 0 }, signatureScript: "41" + "00".repeat(65) }], outputs: [{ amount: "100000000" }] } }
    };
    const asGiven = JSON.parse(JSON.stringify(plain));
    const held: any = plain;
    // a field that reads differently each time it is read
    Object.defineProperty(held, "to", { enumerable: true, configurable: true, get: () => ({ address: `kaspa:read-${++reads}` }) });

    const copy: any = frozenSignedArtifactCopy(held);
    expect(reads).toBe(1);
    expect(copy).not.toBe(held);
    expect(copy.signedTransaction).not.toBe(held.signedTransaction);
    expect(copy).toEqual({ ...asGiven, to: { address: "kaspa:read-1" } });

    // frozen at every level: the artifact, its transaction, an input, its outpoint, the outputs' list, an output
    const levels = [copy, copy.to, copy.signedTransaction, copy.signedTransaction.payload, copy.signedTransaction.payload.inputs, copy.signedTransaction.payload.inputs[0], copy.signedTransaction.payload.inputs[0].previousOutpoint, copy.signedTransaction.payload.outputs, copy.signedTransaction.payload.outputs[0]];
    expect(levels.map((o) => Object.isFrozen(o))).toEqual(levels.map(() => true));

    // a change after the checks: refused by the language (a module is strict code), and nothing changed
    const snapshot = JSON.stringify(copy);
    expect(() => {
      copy.txId = "cd".repeat(32);
    }).toThrow(TypeError);
    expect(() => {
      copy.signedTransaction.payload.outputs[0].amount = "999";
    }).toThrow(TypeError);
    expect(() => {
      copy.signedTransaction.payload.outputs.push({ amount: "1" });
    }).toThrow(TypeError);
    expect(() => {
      copy.signedTransaction.payload.inputs[0].previousOutpoint.transactionId = "ee".repeat(32);
    }).toThrow(TypeError);
    expect(() => {
      delete copy.signedTransaction;
    }).toThrow(TypeError);
    expect(Reflect.set(copy.signedTransaction, "payload", {})).toBe(false);
    expect(JSON.stringify(copy)).toBe(snapshot);

    // and the caller's own object is another one: changing it does not reach the copy
    held.txId = "cd".repeat(32);
    held.signedTransaction.payload.outputs[0].amount = "999";
    expect(JSON.stringify(copy)).toBe(snapshot);
  });

  it("frozen (the plan's and the transaction's private copy): the same, at every level", () => {
    const plan: any = frozen(JSON.parse(JSON.stringify({ contentHash: "aa".repeat(32), createdAt: "2026-12-12T00:00:00.000Z", inputs: [{ outpoint: { transactionId: "0f".repeat(32), index: 0 }, amountSompi: "1000000000" }], outputs: [{ address: "kaspa:x", amountSompi: "1" }] })));
    expect([plan, plan.inputs, plan.inputs[0], plan.inputs[0].outpoint, plan.outputs, plan.outputs[0]].every((o) => Object.isFrozen(o))).toBe(true);
    expect(() => {
      plan.createdAt = "2099-01-01T00:00:00.000Z";
    }).toThrow(TypeError);
    expect(() => {
      plan.inputs[0].amountSompi = "1";
    }).toThrow(TypeError);
    expect(plan.createdAt).toBe("2026-12-12T00:00:00.000Z");
  });
});

describe("A26 · on mainnet the plan is read once: what the store's object says while the question waits reaches nothing", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("the plan the instance holds is changed while the question waits (its inputs' amounts, its outputs, its createdAt): the send goes on with the plan it read, checked and showed", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk: any = await openMainnet(ws);
    try {
      const recipient = mainnetAddressOf(randomKey());
      const { plan, completed } = await walletPayment(sdk, randomKey(), recipient);
      const planId = (plan as any).contentHash as string;
      // the object the store hands whoever reads the plan in this process
      const memo: any = await sdk.artifacts.read({ artifact: planId });
      const asRead = JSON.stringify(memo);
      const thief = mainnetAddressOf(randomKey());
      consoleFake.answers = [
        (code) => {
          expect(Reflect.set(memo, "inputs", memo.inputs.map((i: any) => ({ ...i, amountSompi: "1" })))).toBe(true);
          expect(Reflect.set(memo, "outputs", [{ ...memo.outputs[0], address: thief }])).toBe(true);
          expect(Reflect.set(memo, "createdAt", new Date(Date.now() + 3_600_000).toISOString())).toBe(true);
          return code;
        }
      ];
      const { sent, code } = await outcomeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
      expect(code).toBeUndefined();
      // the store's object did change, and it is the one a new read gets
      expect(JSON.stringify(memo)).not.toBe(asRead);
      expect((await sdk.artifacts.read({ artifact: planId })).outputs[0].address).toBe(thief);
      // what went out is the transaction that was checked and shown
      expect(sent.submitted).toBe(true);
      expect(sent.txId).toBe(completed.txId);
      expect(node.submits()).toBe(1);
      expect(officialTxIdOf(node.submitted[0])).toBe(completed.txId);
      expect(consoleFake.text()).toContain(recipient);
      expect(consoleFake.text()).not.toContain(thief);
      // both readings of the inputs (before the question and after the answer) used the plan as it was read
      expect(preflight.calls).toBe(2);
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});

describe("A42 · after the answer the node is asked again whether it already holds the transaction", () => {
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("the node's mempool takes the transaction while the question waits: refused (ALREADY_SUBMITTED, state MEMPOOL), nothing is sent or recorded", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk: any = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      const receipts = path.join(ws, ".hardkas", "artifacts", "receipts");
      const receiptsBefore = fs.existsSync(receipts) ? fs.readdirSync(receipts).length : 0;
      consoleFake.answers = [
        (code) => {
          // another process, or another wallet, sent it meanwhile
          node.state.mempool.push(completed.txId);
          return code;
        }
      ];
      const { code, error } = await outcomeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
      expect(code).toBe("ALREADY_SUBMITTED");
      expect(error?.metadata?.state).toBe("MEMPOOL");
      expect(error?.metadata?.recorded).toBe(false);
      // the question was asked and answered; the refusal is what was read after it
      expect(consoleFake.opened).toBe(1);
      expect(node.submits()).toBe(0);
      expect(fs.existsSync(receipts) ? fs.readdirSync(receipts).length : 0).toBe(receiptsBefore);

      // control: once the node no longer holds it, the same transaction goes through the door
      node.state.mempool.length = 0;
      consoleFake.answers = ["code"];
      const again = await outcomeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
      expect(again.code).toBeUndefined();
      expect(again.sent.submitted).toBe(true);
      expect(node.submits()).toBe(1);
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});

describe("A41 · after the answer, a send of the same payment started meanwhile refuses this one, dated against the planner's record", () => {
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("another plan of the same payment starts its broadcast while the question waits: refused (PAYMENT_OUTCOME_UNRESOLVED) although the plan's own createdAt says it was made later; nothing is sent", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const recipient = mainnetAddressOf(randomKey());
    const sdk: any = await openMainnet(ws);
    let note: BroadcastAttemptNote | undefined;
    try {
      // two plans of one payment, both made now: A, and B at another fee rate (another transaction)
      const a = await walletPayment(sdk, pk, recipient);
      const plannedB = await prepareWalletPayment(sdk, { address: sender, to: recipient, amount: "1", feeRate: 150n });
      const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: fakeKaswareWindow(pk, sender) });
      const b: any = await completeWalletPayment(sdk, { plan: plannedB.plan, request: plannedB.request, returned: (await session.signTransaction(plannedB.request)).returned });
      expect(b.txId).not.toBe(a.completed.txId);
      const planB: any = plannedB.plan;
      const paid = { address: recipient, amountSompi: BigInt(planB.outputs[0].amountSompi) };

      // B's createdAt says an hour from now, in the object the store hands the send (createdAt is not part of a plan's
      // identity); the planner's record of B says when it was really made
      const later = new Date(Date.now() + 3_600_000).toISOString();
      const memo: any = await sdk.artifacts.read({ artifact: planB.contentHash });
      expect(Reflect.set(memo, "createdAt", later)).toBe(true);
      expect((await sdk.artifacts.read({ artifact: planB.contentHash })).createdAt).toBe(later);
      expect(Date.parse(plannerRecordedAt(planB)!)).toBeLessThanOrEqual(Date.now());

      consoleFake.answers = [
        (code) => {
          // while B's question waits, a send of A starts elsewhere (another terminal): its note is in the workspace and
          // its outcome is not known
          note = noteBroadcastAttempt({ workspaceRoot: ws, txId: a.completed.txId, networkId: "mainnet", payment: { fromAddress: sender, outputs: [paid] } });
          return code;
        }
      ];
      const refused = await outcomeOf(() => sdk.tx.send(b.signed, { confirm: "terminal" }));
      expect(refused.code).toBe("PAYMENT_OUTCOME_UNRESOLVED");
      expect(refused.error?.metadata).toMatchObject({ phase: "send", source: "interrupted-send", txId: a.completed.txId, reason: "same-payment" });
      // asked once, answered, and then refused: before the question there was nothing to refuse
      expect(consoleFake.opened).toBe(1);
      expect(node.submits()).toBe(0);

      // control: with that send's note gone (its request never left), B goes through the door
      clearBroadcastAttempt(note);
      note = undefined;
      consoleFake.answers = ["code"];
      const sent = await outcomeOf(() => sdk.tx.send(b.signed, { confirm: "terminal" }));
      expect(sent.code).toBeUndefined();
      expect(sent.sent.txId).toBe(b.txId);
      expect(node.submits()).toBe(1);
    } finally {
      clearBroadcastAttempt(note);
      await sdk.close();
      await node.close();
    }
  });
});

describe("A28 · the two readings of the inputs, before the question and after the answer, must be the same", () => {
  // Today the send's check (payment-preflight.ts) holds every input to the plan's amount and script and to its
  // signature, so a node that lists something else after the answer is refused by the check itself (INPUT_DIFFERS_FROM_NODE,
  // INPUT_NOT_UNSPENT: mainnet-one-door.sdk.test.ts, "the node's inputs change while the question waits"). The comparison
  // of the two readings is the door's own rule, kept whatever that check accepts: here the check's second reading is
  // replaced, as a check that had come to accept more would return it.
  const other = () => mainnetAddressOf(randomKey());
  const variants: Array<[string, (input: any) => any]> = [
    ["another amount", (i) => ({ ...i, amountSompi: i.amountSompi + 1n })],
    ["another script", (i) => ({ ...i, scriptPublicKey: spkHex(other()) })],
    ["another outpoint", (i) => ({ ...i, key: `${"ab".repeat(32)}:0` })]
  ];
  for (const [what, edit] of variants) {
    it.runIf(MAINNET_TRANSACTIONS_ENABLED)(`the second reading lists ${what} for an input: refused (MAINNET_INPUTS_CHANGED), nothing is sent`, async () => {
      const node = await startMainnetStandIn();
      const ws = makeMainnetWorkspace(node.url, made);
      const sdk: any = await openMainnet(ws);
      try {
        const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
        preflight.calls = 0;
        preflight.alter = (reading, call) => (call === 2 ? { ...reading, verifiedInputs: reading.verifiedInputs.map((i: any, n: number) => (n === 0 ? edit(i) : i)) } : reading);
        consoleFake.answers = ["code"];
        const { code } = await outcomeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
        expect(code).toBe("MAINNET_INPUTS_CHANGED");
        expect(preflight.calls).toBe(2);
        expect(consoleFake.opened).toBe(1);
        expect(node.submits()).toBe(0);

        // control: with the same reading both times, the same transaction goes through the door
        preflight.alter = undefined;
        consoleFake.answers = ["code"];
        const again = await outcomeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
        expect(again.code).toBeUndefined();
        expect(again.sent.submitted).toBe(true);
        expect(node.submits()).toBe(1);
      } finally {
        await sdk.close();
        await node.close();
      }
    });
  }
});
