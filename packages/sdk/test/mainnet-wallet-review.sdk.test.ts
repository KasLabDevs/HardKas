import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { encodeKaspaAddress } from "@hardkas/core";
import { mainnetWalletReviewText, reviewMainnetWalletPlan } from "../src/mainnet-door/wallet-review.js";

// -----------------------------------------------------------------------------
// MAINNET-ONE-DOOR-1 (R-14) · the wallet route's review, unit by unit. What `hardkas pskt export` shows before a wallet
// is asked to sign, and `pskt sign --external-signed` after its signatures are imported: every output read from the
// transaction itself (amount, destination, payment or change), the inputs one for one the plan's, and the fee. Built
// from the transaction and the checked plan, never from a session file's summary; anything it cannot place refuses
// (MAINNET_REVIEW_UNREADABLE). Pure functions: no node, no store, throwaway keys.
// -----------------------------------------------------------------------------

const randomX = (): string => {
  // any 32 bytes stand for an x coordinate here: the review reads scripts and addresses, it never checks a key
  return crypto.randomBytes(32).toString("hex");
};
const addressOf = (x: string): string => encodeKaspaAddress({ prefix: "kaspa", version: "PubKey", payload: x });
const scriptOf = (x: string): string => `000020${x}ac`;

const PAYER_X = randomX();
const DEST_X = randomX();
const SECOND_X = randomX();
const ATTACKER_X = randomX();
const PAYER = addressOf(PAYER_X);
const DEST = addressOf(DEST_X);
const SECOND = addressOf(SECOND_X);
const ATTACKER = addressOf(ATTACKER_X);
const TXID = "ef".repeat(32);
const IN_A = { transactionId: "aa".repeat(32), index: 0 };
const IN_B = { transactionId: "bb".repeat(32), index: 2 };

/** A checked plan as `tx.checkMainnetWalletPlan` returns it (the fields the review reads). */
function plan(over: Record<string, unknown> = {}) {
  return {
    networkId: "mainnet",
    contentHash: "cd".repeat(32),
    from: { address: PAYER },
    inputs: [
      { outpoint: IN_A, amountSompi: "300000000" },
      { outpoint: IN_B, amountSompi: "100002036" }
    ],
    outputs: [{ address: DEST, amountSompi: "150000000" }],
    change: { address: PAYER, amountSompi: "250000000" },
    ...over
  };
}

/** The plan's transaction as kaspa-wasm's serializeToObject() gives it. */
function transaction(over: { inputs?: unknown[]; outputs?: unknown[]; version?: unknown } = {}) {
  return {
    version: "version" in over ? over.version : 0,
    inputs: over.inputs ?? [
      { previousOutpoint: IN_A, signatureScript: "", sequence: 0n, sigOpCount: 1 },
      { previousOutpoint: IN_B, signatureScript: "", sequence: 0n, sigOpCount: 1 }
    ],
    outputs: over.outputs ?? [
      { value: 150000000n, scriptPublicKey: scriptOf(DEST_X) },
      { value: 250000000n, scriptPublicKey: scriptOf(PAYER_X) }
    ]
  };
}

function refusal(run: () => unknown): any {
  try {
    run();
  } catch (e) {
    return e;
  }
  throw new Error("expected a refusal, the review was built");
}

function expectUnreadable(run: () => unknown, why: string | RegExp) {
  const e = refusal(run);
  expect(e?.code, String(e?.message)).toBe("MAINNET_REVIEW_UNREADABLE");
  const message = String(e.message);
  expect(message.startsWith("Refusing to hand this mainnet plan to a wallet: the transaction cannot be shown for review (")).toBe(true);
  expect(message.endsWith("Nothing was exported or imported.")).toBe(true);
  if (typeof why === "string") expect(message).toContain(why);
  else expect(message).toMatch(why);
}

describe("MAINNET-ONE-DOOR-1 · the wallet route's review (R-14)", () => {
  it("every output read from the transaction, each placed as the plan's payment or its change; the inputs the plan's, the fee what they hold above the outputs", () => {
    const review = reviewMainnetWalletPlan({ plan: plan(), transaction: transaction(), txId: TXID });
    expect(review).toEqual({
      networkId: "mainnet",
      from: PAYER,
      planContentHash: "cd".repeat(32),
      txId: TXID,
      outputs: [
        { amountSompi: 150000000n, destination: DEST, role: "payment" },
        { amountSompi: 250000000n, destination: PAYER, role: "change" }
      ],
      inputs: { count: 2, totalSompi: 400002036n },
      feeSompi: 2036n
    });
    const text = mainnetWalletReviewText(review);
    const lines = text.split("\n");
    expect(lines[0]).toBe("MAINNET - real funds. The transaction the wallet signs:");
    expect(text).toContain(`  Payer:         ${PAYER}`);
    expect(text).toContain(`  Plan:          ${"cd".repeat(32)} (planned by this user on this computer)`);
    expect(text).toContain(`  Transaction:   ${TXID}`);
    expect(text).toContain("  Inputs:        2, holding 4.00002036 KAS (400002036 sompi), as the plan states them (the send checks them at the node)");
    expect(text).toContain("  Outputs:       2 (read from the transaction itself)");
    expect(text).toContain(`    1. payment 1.5 KAS (150000000 sompi) -> ${DEST}`);
    expect(text).toContain(`    2. change  2.5 KAS (250000000 sompi) -> ${PAYER}`);
    expect(text).toContain("  Outputs total: 4 KAS (400000000 sompi)");
    expect(text).toContain("  Fee:           0.00002036 KAS (2036 sompi) = what the inputs hold above the outputs total; it goes to the miners");
    expect(mainnetWalletReviewText(review, "MAINNET - real funds. The transaction the wallet signed (verified; not sent):").split("\n")[0]).toBe(
      "MAINNET - real funds. The transaction the wallet signed (verified; not sent):"
    );
  });

  it("several payments, each in its place; a plan with no change; the input amounts the transaction states are checked against the plan's", () => {
    const twoPayments = plan({
      outputs: [
        { address: DEST, amountSompi: "150000000" },
        { address: SECOND, amountSompi: "200000000" }
      ],
      change: undefined
    });
    const tx = transaction({
      inputs: [
        { previousOutpoint: IN_A, utxo: { amount: 300000000n } },
        { previousOutpoint: IN_B, utxoEntry: { amount: "100002036" } }
      ],
      outputs: [
        { value: 150000000n, scriptPublicKey: scriptOf(DEST_X) },
        { value: "200000000", scriptPublicKey: { version: 0, script: `20${SECOND_X}ac` } }
      ]
    });
    const review = reviewMainnetWalletPlan({ plan: twoPayments, transaction: tx, txId: TXID });
    expect(review.outputs.map((o) => [o.role, o.destination, o.amountSompi])).toEqual([
      ["payment", DEST, 150000000n],
      ["payment", SECOND, 200000000n]
    ]);
    expect(review.feeSompi).toBe(50002036n);
    // the outpoint as kaspa-wasm may write it on the input itself, with the index as text or a bigint
    const flat = transaction({
      inputs: [
        { transactionId: IN_A.transactionId, index: "0" },
        { transactionId: IN_B.transactionId.toUpperCase(), index: 2n }
      ]
    });
    expect(reviewMainnetWalletPlan({ plan: plan(), transaction: flat, txId: TXID }).inputs).toEqual({ count: 2, totalSompi: 400002036n });
  });

  it("an output the plan does not account for, a payment that is not the plan's (another payee or amount), or a change of another amount or address: refused, never shown as the plan's", () => {
    const attackerExtra = transaction({
      outputs: [
        { value: 150000000n, scriptPublicKey: scriptOf(DEST_X) },
        { value: 200000000n, scriptPublicKey: scriptOf(PAYER_X) },
        { value: 50000000n, scriptPublicKey: scriptOf(ATTACKER_X) }
      ]
    });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: attackerExtra, txId: TXID }), "output 2 is neither one of the plan's payments nor its change");
    const otherPayee = transaction({
      outputs: [
        { value: 150000000n, scriptPublicKey: scriptOf(ATTACKER_X) },
        { value: 250000000n, scriptPublicKey: scriptOf(PAYER_X) }
      ]
    });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: otherPayee, txId: TXID }), "output 1 is not the plan's payment 1");
    const otherAmount = transaction({
      outputs: [
        { value: 160000000n, scriptPublicKey: scriptOf(DEST_X) },
        { value: 240000000n, scriptPublicKey: scriptOf(PAYER_X) }
      ]
    });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: otherAmount, txId: TXID }), /output (1 is not the plan's payment 1|2 is neither)/);
    const changeElsewhere = transaction({
      outputs: [
        { value: 150000000n, scriptPublicKey: scriptOf(DEST_X) },
        { value: 250000000n, scriptPublicKey: scriptOf(ATTACKER_X) }
      ]
    });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: changeElsewhere, txId: TXID }), "output 2 is neither one of the plan's payments nor its change");
    const changeOtherAmount = transaction({
      outputs: [
        { value: 150000000n, scriptPublicKey: scriptOf(DEST_X) },
        { value: 250000001n, scriptPublicKey: scriptOf(PAYER_X) }
      ]
    });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: changeOtherAmount, txId: TXID }), "output 2 is neither one of the plan's payments nor its change");
  });

  it("inputs that are not the plan's, one for one, holding what it says: refused", () => {
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ inputs: [{ previousOutpoint: IN_A }] }), txId: TXID }), "it spends 1 input(s) and its plan 2");
    expectUnreadable(
      () => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ inputs: [{ previousOutpoint: IN_A }, { previousOutpoint: { transactionId: "cc".repeat(32), index: 0 } }] }), txId: TXID }),
      "its input 2 is not one of its plan's inputs"
    );
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ inputs: [{ previousOutpoint: IN_A }, { previousOutpoint: IN_A }] }), txId: TXID }), "its input 2 is not one of its plan's inputs");
    expectUnreadable(
      () => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ inputs: [{ previousOutpoint: IN_A, utxo: { amount: 300000001n } }, { previousOutpoint: IN_B }] }), txId: TXID }),
      "its input 1 states another amount than its plan's"
    );
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ inputs: [] }), txId: TXID }), "it spends 0 input(s) and its plan 2");
    expectUnreadable(
      () => reviewMainnetWalletPlan({ plan: plan({ inputs: [{ outpoint: IN_A, amountSompi: "300000000" }, { outpoint: IN_A, amountSompi: "100002036" }] }), transaction: transaction(), txId: TXID }),
      "the plan's input 2 has no readable, distinct outpoint and amount"
    );
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan({ inputs: [{ outpoint: IN_A }] }), transaction: transaction(), txId: TXID }), "the plan's input 1 has no readable, distinct outpoint and amount");
  });

  it("outputs above what the inputs hold, an amount that is negative or unreadable, a covenant, an unreadable script, no outputs: refused", () => {
    const tooMuch = plan({ inputs: [{ outpoint: IN_A, amountSompi: "300000000" }, { outpoint: IN_B, amountSompi: "1" }] });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: tooMuch, transaction: transaction(), txId: TXID }), "its outputs pay 400000000 sompi and its inputs hold 300000001");
    const out = (o: Record<string, unknown>) => transaction({ outputs: [{ scriptPublicKey: scriptOf(DEST_X), ...o }] });
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: out({ value: -1n }), txId: TXID }), "the amount of output 1 is negative");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: out({ value: "1.5" }), txId: TXID }), "the amount of output 1 cannot be read");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: out({ value: 150000000n, covenant: { id: "x" } }), txId: TXID }), "output 1 binds a covenant");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: out({ value: 150000000n, scriptPublicKey: "zz" }), txId: TXID }), "the script of output 1 cannot be read");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ outputs: [] }), txId: TXID }), "it has no outputs");
  });

  it("no plan, both a transaction and a PSKT, a PSKT that cannot be read, no transaction id, a version 1 transaction: refused", () => {
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: undefined, transaction: transaction(), txId: TXID }), "there is no plan to read it with");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction(), payload: "x" }), "it was given both a transaction and a PSKT to read");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), payload: "not a pskb" }), "the PSKT cannot be read: ");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction() }), "its transaction id cannot be computed");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction(), txId: "ab" }), "its transaction id cannot be computed");
    expectUnreadable(() => reviewMainnetWalletPlan({ plan: plan(), transaction: transaction({ version: 1 }), txId: TXID }), "it is a version 1 transaction; on mainnet a wallet is handed only version 0 payments");
  });

  it("the text is printable ASCII whatever the plan's own fields carry", () => {
    const review = reviewMainnetWalletPlan({ plan: plan({ networkId: "main\u001b[2Jnet‮", contentHash: "cd\u0007".repeat(3) }), transaction: transaction(), txId: TXID });
    const text = mainnetWalletReviewText(review);
    expect(/[^\x20-\x7e\n]/.test(text)).toBe(false);
  });
});
