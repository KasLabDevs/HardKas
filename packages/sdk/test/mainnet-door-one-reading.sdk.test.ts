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

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { officialTxIdOf, toPlainOfficialTransaction } from "@hardkas/kaspa-rpc";
import { Hardkas } from "../src/index.js";
import { sentTransactionMismatch } from "../src/sent-reading.js";
import { reviewOutputsOf } from "../src/mainnet-door/send-checks.js";
import { consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import { codeOf, kaspa, mainnetAddressOf, makeMainnetWorkspace, randomKey, spkHex, startMainnetStandIn, walletPayment } from "./helpers/mainnet-stand-in.js";
import { asRpcInstance } from "./helpers/rpc-instance.js";
import { nodeNamesReceived, reissueAsBroadcastable, withSignedPayload as withPayload } from "./helpers/official-signed-payload.js";

// -----------------------------------------------------------------------------
// R1-1 (review of MAINNET-ONE-DOOR-1, 2026-12-06) · one transaction, one reading. The plan check read a signed payload
// with HardKAS's artifact reader, and every HardKAS client sends the official reading of it: they take `amount`/`value`,
// `scriptPublicKey`/`script`, `txId`/`transaction_id` and a `tx` envelope in different orders, so a payload that states
// two things passed the check as one transaction and went out as another. Here each such payload is refused before
// anything is asked or sent, on mainnet (through the door) and off it (simnet here; testnet-10 in
// send-plan-binding-hk11.sdk.test.ts, a testnet-10 workspace whose payment kaspa-wasm signs); the payload as signed is
// sent. No node and no network: a loopback stand-in, or the instance's client stubbed; every key is a throwaway key.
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
  restoreStdin = stdinIsTerminal();
});
afterEach(() => {
  restoreStdin?.();
  restoreStdin = undefined;
  vi.restoreAllMocks();
});
afterAll(() => {
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const openMainnet = (cwd: string) => Hardkas.open({ cwd, network: "mainnet", policy: { allowPublic: true } });

const SIG = "41" + "00".repeat(65);

/** A payment plan with standard addresses and the payload a signer writes for it (accounts' RPC shape). */
function planAndPayload() {
  const payer = mainnetAddressOf(randomKey());
  const payee = mainnetAddressOf(randomKey());
  const outpoint = { transactionId: "0f".repeat(32), index: 0 };
  const plan = {
    contentHash: "aa".repeat(32),
    inputs: [{ outpoint, amountSompi: "1000000000", address: payer }],
    outputs: [{ address: payee, amountSompi: "100000000" }],
    change: { address: payer, amountSompi: "899990000" }
  };
  const tx = {
    version: 0,
    inputs: [{ previousOutpoint: outpoint, signatureScript: SIG, sequence: 0, sigOpCount: 1, computeBudget: 0 }],
    outputs: [
      { amount: 100000000, scriptPublicKey: { version: 0, scriptPublicKey: spkHex(payee).slice(4) } },
      { amount: 899990000, scriptPublicKey: { version: 0, scriptPublicKey: spkHex(payer).slice(4) } }
    ],
    lockTime: 0,
    subnetworkId: "00".repeat(20),
    gas: 0,
    storageMass: 0,
    payload: ""
  };
  return { plan, tx, payer, payee };
}

const sentOf = (raw: unknown) => toPlainOfficialTransaction(raw).transaction;
const mismatchOf = (raw: unknown, plan: unknown, strict = true, version = 0) => sentTransactionMismatch(sentOf(raw), plan, raw, { version, strict });

describe("R1-1 · the transaction as it would be sent is the one the plan authorized (sent-reading.ts)", () => {
  it("a payload with one reading passes; each way of stating two transactions is named", () => {
    const { plan, tx } = planAndPayload();
    const attacker = spkHex(mainnetAddressOf(randomKey())).slice(4);
    const raw = JSON.stringify(tx);
    expect(mismatchOf(raw, plan)).toBeUndefined();
    expect(mismatchOf(tx, plan)).toBeUndefined();

    const out0 = tx.outputs[0]!;
    const cases: Array<[string, unknown, RegExp]> = [
      ["amount (checked) and value (sent)", { ...tx, outputs: [{ ...out0, value: 50000000 }, tx.outputs[1]] }, /^output 1 pays 50000000 sompi, and the plan authorizes 100000000$/],
      ["scriptPublicKey (checked) and script (sent)", { ...tx, outputs: [{ ...out0, scriptPublicKey: { ...out0.scriptPublicKey, script: attacker } }, tx.outputs[1]] }, /^output 1 pays another script than the plan's /],
      ["fields around a tx envelope", { ...tx, tx: { ...tx, outputs: [{ ...out0, scriptPublicKey: { version: 0, scriptPublicKey: attacker } }, tx.outputs[1]] } }, /^output 1 pays another script/],
      ["txId (checked) and transaction_id (sent)", { ...tx, inputs: [{ ...tx.inputs[0], previousOutpoint: { txId: "0f".repeat(32), transaction_id: "ab".repeat(32), index: 0 } }] }, /^input 1 spends (?:ab){32}:0, and the checks read (?:0f){32}:0$/],
      ["another sequence in the envelope", { ...tx, tx: { ...tx, inputs: [{ ...tx.inputs[0], sequence: 5 }] } }, /^input 1 carries another sequence than the checks read$/],
      ["another lock time in the envelope", { ...tx, tx: { ...tx, lockTime: 5 } }, /^its lock time is 5, and the plan authorizes 0$/],
      ["a version 1 transaction in the envelope", { ...tx, tx: { ...tx, version: 1 } }, /^it is a version 1 transaction, and the checks read version 0$/],
      ["a covenant binding in the envelope", { ...tx, tx: { ...tx, outputs: [{ ...out0, covenant: { authorizingInput: 0, covenantId: "cc".repeat(32) } }, tx.outputs[1]] } }, /^output 1 binds a covenant/],
      ["one output fewer in the envelope", { ...tx, tx: { ...tx, outputs: [out0] } }, /^it has 1 output\(s\), and the plan authorizes 2$/],
      // the artifact reader takes a bare standard script string for the script; the node reads its first 2 bytes as a version
      ["a bare script string", { ...tx, outputs: [{ ...out0, scriptPublicKey: out0.scriptPublicKey.scriptPublicKey }, tx.outputs[1]] }, /^output 1 pays another script/]
    ];
    for (const [what, payload, expected] of cases) {
      // the same on mainnet (strict) and off it
      for (const strict of [true, false]) {
        const why = mismatchOf(JSON.stringify(payload), plan, strict);
        expect({ what, strict, why }).toEqual({ what, strict, why: expect.stringMatching(expected) });
      }
    }
  });

  it("strict (mainnet): a destination that is not a standard address refuses; otherwise it keeps the artifact reader's comparison by address", () => {
    const { plan, tx } = planAndPayload();
    const simPlan = { ...plan, outputs: [{ address: "kaspa:sim_bob", amountSompi: "100000000" }] };
    const raw = JSON.stringify({ ...tx, outputs: [{ ...tx.outputs[0], address: "kaspa:sim_bob" }, tx.outputs[1]] });
    expect(mismatchOf(raw, simPlan, true)).toBe("output 1: the plan's destination kaspa:sim_bob is not a standard Kaspa address");
    expect(mismatchOf(raw, simPlan, false)).toBeUndefined();
    // the amount is compared either way
    const other = JSON.stringify({ ...tx, outputs: [{ ...tx.outputs[0], address: "kaspa:sim_bob", value: 1 }, tx.outputs[1]] });
    expect(mismatchOf(other, simPlan, false)).toMatch(/^output 1 pays 1 sompi/);
  });

  it("the review shows a role only for what the transaction pays as the node reads it: the plan's amount to another script is not the plan's payment, nor its change", () => {
    const { plan, tx, payer, payee } = planAndPayload();
    const attacker = mainnetAddressOf(randomKey());
    expect(reviewOutputsOf(sentOf(tx), plan).map((o) => [o.role, o.destination, o.amountSompi])).toEqual([
      ["payment", payee, 100000000n],
      ["change", payer, 899990000n]
    ]);
    const toAttacker = { version: 0, scriptPublicKey: spkHex(attacker).slice(4) };
    const payment = { ...tx, outputs: [{ ...tx.outputs[0], scriptPublicKey: toAttacker }, tx.outputs[1]] };
    const change = { ...tx, outputs: [tx.outputs[0], { ...tx.outputs[1], scriptPublicKey: toAttacker }] };
    const refusal = (payload: unknown) => {
      try {
        reviewOutputsOf(sentOf(payload), plan);
        return undefined;
      } catch (e: any) {
        return [e.code, String(e.message)];
      }
    };
    expect(refusal(payment)).toEqual(["MAINNET_REVIEW_UNREADABLE", expect.stringContaining("output 1 is not the plan's payment 1")]);
    expect(refusal(change)).toEqual(["MAINNET_REVIEW_UNREADABLE", expect.stringContaining("output 2 is neither one of the plan's payments nor its change")]);
    // and the plan's amount is part of the role: one sompi more is not the plan's payment
    expect(refusal({ ...tx, outputs: [{ ...tx.outputs[0], amount: 100000001 }, tx.outputs[1]] })).toEqual(["MAINNET_REVIEW_UNREADABLE", expect.stringContaining("output 1 is not the plan's payment 1")]);
  });
});

describe("R1-1 · on mainnet, through the door", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("a signed payload that states two transactions is refused before the question (SIGNED_PLAN_MISMATCH; a version 1 one MAINNET_V1_SEND_REFUSED): nothing asked, sent or recorded; the payload as signed is sent", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const attackerScript = spkHex(mainnetAddressOf(randomKey())).slice(4);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, pk, mainnetAddressOf(randomKey()));
      const first = (tx: any, f: (o: any) => any) => tx.outputs.map((o: any, i: number) => (i === 0 ? f(o) : o));
      const variants: Array<[string, (tx: any) => any, string]> = [
        ["amount and value", (tx) => ({ ...tx, outputs: first(tx, (o) => ({ ...o, value: String(BigInt(o.amount) - 50_000_000n) })) }), "SIGNED_PLAN_MISMATCH"],
        ["scriptPublicKey and script", (tx) => ({ ...tx, outputs: first(tx, (o) => ({ ...o, scriptPublicKey: { ...o.scriptPublicKey, script: attackerScript } })) }), "SIGNED_PLAN_MISMATCH"],
        ["fields around a tx envelope", (tx) => ({ ...tx, tx: { ...tx, outputs: first(tx, (o) => ({ ...o, scriptPublicKey: { version: 0, scriptPublicKey: attackerScript } })) } }), "SIGNED_PLAN_MISMATCH"],
        ["a version 1 transaction in the envelope", (tx) => ({ ...tx, tx: { ...tx, version: 1, inputs: tx.inputs.map((i: any) => ({ ...i, sigOpCount: 0 })) } }), "MAINNET_V1_SEND_REFUSED"]
      ];
      const receipts = path.join(ws, ".hardkas", "artifacts", "receipts");
      for (const [what, edit, code] of variants) {
        const forged = withPayload(completed.signed, edit);
        consoleFake.answers = ["code"];
        expect({ what, code: await codeOf(() => sdk.tx.send(forged, { confirm: "terminal" })) }).toEqual({ what, code });
      }
      expect(consoleFake.opened).toBe(0);
      expect(node.submits()).toBe(0);
      expect(fs.existsSync(receipts) ? fs.readdirSync(receipts) : []).toEqual([]);

      // nothing was recorded: the same transaction, as signed, goes through the door once
      consoleFake.answers = ["code"];
      const sent: any = await sdk.tx.send(completed.signed, { confirm: "terminal" });
      expect(sent.submitted).toBe(true);
      expect(node.submits()).toBe(1);
      expect(officialTxIdOf(node.submitted[0])).toBe(completed.txId);
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});

describe("R1-1 · off mainnet, the same check (the instance's client stubbed; nothing leaves the process)", () => {
  const LOOPBACK = "http://127.0.0.1:16110";
  // the simulator's plan, sent as simnet (its sim addresses are simnet's); testnet-10: send-plan-binding-hk11.sdk.test.ts
  for (const network of ["simnet"]) {
    it(`${network}: a signed payload that states two transactions is refused (SIGNED_PLAN_MISMATCH) and nothing is submitted or recorded; the payload as signed is sent`, async () => {
      const ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-one-reading-"));
      made.push(ws);
      const sdk: any = await Hardkas.create({ cwd: ws, autoBootstrap: true, network: "simulated" });
      try {
        Object.defineProperty(sdk, "network", { get: () => network, configurable: true });
        const plan = await sdk.tx.plan({ from: "alice", to: "bob", amount: "1" } as any);
        const signed = reissueAsBroadcastable(await sdk.tx.sign(plan as any, "alice"), plan);
        asRpcInstance(sdk, LOOPBACK, network);
        const submit = vi.spyOn(sdk.rpc, "submitTransaction").mockImplementation((async (tx: unknown) => nodeNamesReceived(tx)) as any);
        const first = (tx: any, f: (o: any) => any) => tx.outputs.map((o: any, i: number) => (i === 0 ? f(o) : o));
        const variants: Array<[string, (tx: any) => any]> = [
          ["amount and value", (tx) => ({ ...tx, outputs: first(tx, (o) => ({ ...o, amount: o.value, value: String(BigInt(o.value) - 1_000n) })) })],
          ["fields around a tx envelope", (tx) => ({ ...tx, tx: { ...tx, outputs: first(tx, (o) => ({ ...o, value: String(BigInt(o.value) - 1_000n) })) } })],
          [
            "txId and transaction_id",
            (tx) => ({
              ...tx,
              inputs: tx.inputs.map((i: any, n: number) =>
                n === 0 ? { ...i, previousOutpoint: { txId: i.previousOutpoint.transactionId, transaction_id: "ab".repeat(32), index: i.previousOutpoint.index } } : i
              )
            })
          ]
        ];
        const receipts = path.join(ws, ".hardkas", "artifacts", "receipts");
        const receiptsBefore = fs.existsSync(receipts) ? fs.readdirSync(receipts).length : 0;
        for (const [what, edit] of variants) {
          const forged = withPayload(signed, edit);
          expect({ what, code: await codeOf(() => sdk.tx.send(forged, { url: LOOPBACK })) }).toEqual({ what, code: "SIGNED_PLAN_MISMATCH" });
        }
        expect(submit).not.toHaveBeenCalled();
        expect(fs.existsSync(receipts) ? fs.readdirSync(receipts).length : 0).toBe(receiptsBefore);

        const result: any = await sdk.tx.send(signed, { url: LOOPBACK });
        expect(submit).toHaveBeenCalledTimes(1);
        expect(result.submission?.submitResult?.accepted).toBe(true);
      } finally {
        await sdk.close?.();
      }
    });
  }
});
