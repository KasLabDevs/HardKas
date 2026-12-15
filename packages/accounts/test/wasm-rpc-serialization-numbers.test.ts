import { describe, it, expect } from "vitest";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { parseWasmTxToRpc } from "../src/internal/wasm-rpc-serialization.js";

// FINDINGS-CHECK 2026-12-02 (P0) · parseWasmTxToRpc, the shape every signed payload is written in:
//  - integer fields: only a bigint above 2^53 used to be refused. A decimal string or a JS number above it was rounded
//    (`Number("18446744073709551615")` is 18446744073709551616: a sequence, lock time or gas other than the one signed)
//    and a non-numeric string became NaN. Now every type is held to one rule: an exact integer from 0 to 2^53 - 1.
//  - output amounts: kept exact as decimal strings; a JS number past 2^53, a fraction or a non-numeric value is refused.
//  - compute budgets: a plan's budget used to be written over every input's own budget in the payload, unchecked. Now the
//    payload carries the budget the transaction was built and signed with, and a budget the plan states is checked
//    against it (RPC_COMPUTE_BUDGET_MISMATCH / RPC_COMPUTE_BUDGET_INVALID).

const k: any = loadManagedKaspaWasmSync();
const OP = { transactionId: "ab".repeat(32), index: 0 };
const OP2 = { transactionId: "cd".repeat(32), index: 1 };
const SIG = "41" + "00".repeat(65);

/** A kaspa-wasm transaction (one or two inputs) as `serializeToObject()` gives it: the shape the signer serializes. */
function serialized(opts: { version?: number; budgets?: number[]; sequence?: bigint } = {}): any {
  const version = opts.version ?? 1;
  const budgets = opts.budgets ?? [version === 1 ? 10 : 0];
  const spk = () => new k.ScriptPublicKey(0, "20" + "11".repeat(32) + "ac");
  const tx = new k.Transaction({
    version,
    inputs: budgets.map((b, n) => {
      const op = n === 0 ? OP : OP2;
      return {
        previousOutpoint: op,
        signatureScript: SIG,
        sequence: opts.sequence ?? 0n,
        sigOpCount: version === 1 ? 0 : 1,
        computeBudget: b,
        utxo: { outpoint: op, amount: 5_000_000_000n, scriptPublicKey: spk(), blockDaaScore: 0n, isCoinbase: false }
      };
    }),
    outputs: [{ value: 1_000_000_000n, scriptPublicKey: new k.ScriptPublicKey(0, "20" + "22".repeat(32) + "ac") }],
    lockTime: 0n,
    subnetworkId: "0000000000000000000000000000000000000000",
    gas: 0n,
    payload: ""
  });
  tx.storageMass = 1234n;
  return tx.serializeToObject();
}

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (e: any) {
    return e?.code ?? String(e?.message ?? e);
  }
};

describe("FINDINGS-CHECK 2026-12-02 (P0) · integer fields are exact or refused, whatever their type", () => {
  it("RN-1 control: bigint, safe number and decimal string values serialize exactly", () => {
    const rpc = parseWasmTxToRpc(serialized({ sequence: 500n }));
    expect([rpc.inputs[0].sequence, rpc.lockTime, rpc.gas, rpc.storageMass, rpc.version]).toEqual([500, 0, 0, 1234, 1]);
    const asText = serialized();
    asText.inputs[0].sequence = "4294967295";
    asText.lockTime = "1700000000000";
    asText.gas = 0;
    const text = parseWasmTxToRpc(asText);
    expect([text.inputs[0].sequence, text.lockTime]).toEqual([4294967295, 1700000000000]);
    // 2^53 - 1 is the last value kept as a JSON number
    const edge = serialized();
    edge.lockTime = String(Number.MAX_SAFE_INTEGER);
    expect(parseWasmTxToRpc(edge).lockTime).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("RN-2 a u64 above 2^53 is refused as a bigint (as before), a decimal string and a JS number (they were rounded)", () => {
    const cases: Array<[string, (tx: any) => void]> = [
      ["sequence u64::MAX as a bigint", (tx) => (tx.inputs[0].sequence = 18446744073709551615n)],
      ["sequence u64::MAX as a decimal string", (tx) => (tx.inputs[0].sequence = "18446744073709551615")],
      ["sequence 2^63 as a decimal string", (tx) => (tx.inputs[0].sequence = (1n << 63n).toString())],
      ["lock time 2^53 + 1 as a decimal string", (tx) => (tx.lockTime = "9007199254740993")],
      ["lock time 2^60 as a JS number", (tx) => (tx.lockTime = 2 ** 60)],
      ["gas 2^53 as a JS number", (tx) => (tx.gas = 2 ** 53)],
      ["storage mass 2^53 + 1 as a decimal string", (tx) => (tx.storageMass = "9007199254740993")]
    ];
    for (const [name, mutate] of cases) {
      const tx = serialized();
      mutate(tx);
      expect(codeOf(() => parseWasmTxToRpc(tx)), name).toBe("RPC_SERIALIZATION_UNSAFE_INTEGER");
    }
  });

  it("RN-3 a negative value, a fraction, NaN or a non-decimal string is refused, never read as 0 or NaN", () => {
    const cases: Array<[string, (tx: any) => void]> = [
      ["negative sequence", (tx) => (tx.inputs[0].sequence = -1n)],
      ["negative lock time as a number", (tx) => (tx.lockTime = -5)],
      ["negative lock time as a string", (tx) => (tx.lockTime = "-5")],
      ["fractional gas", (tx) => (tx.gas = 1.5)],
      ["NaN sequence", (tx) => (tx.inputs[0].sequence = Number.NaN)],
      ["non-numeric lock time", (tx) => (tx.lockTime = "abc")],
      ["hex lock time", (tx) => (tx.lockTime = "0x10")],
      // (kaspa-wasm's serializeToObject() puts an input's outpoint fields on the input itself)
      ["object index", (tx) => ((tx.inputs[0].previousOutpoint ?? tx.inputs[0]).index = { n: 1 })]
    ];
    for (const [name, mutate] of cases) {
      const tx = serialized();
      mutate(tx);
      expect(codeOf(() => parseWasmTxToRpc(tx)), name).toBe("RPC_SERIALIZATION_INVALID_INTEGER");
    }
  });

  it("RN-4 output amounts stay exact decimal strings; a JS number past 2^53, a fraction or a non-numeric amount is refused", () => {
    const big = serialized();
    big.outputs[0].value = 2_899_999_999_999_999_999n; // above 2^53: exact as a bigint
    expect(parseWasmTxToRpc(big).outputs[0].amount).toBe("2899999999999999999");
    const text = serialized();
    text.outputs[0].value = "2899999999999999999";
    expect(parseWasmTxToRpc(text).outputs[0].amount).toBe("2899999999999999999");
    const cases: Array<[string, unknown, string]> = [
      ["a JS number past 2^53", 2 ** 60, "RPC_SERIALIZATION_UNSAFE_INTEGER"],
      ["past u64", (1n << 64n).toString(), "RPC_SERIALIZATION_UNSAFE_INTEGER"],
      ["a fraction", 1.5, "RPC_SERIALIZATION_INVALID_INTEGER"],
      ["non-numeric", "1e21", "RPC_SERIALIZATION_INVALID_INTEGER"],
      ["negative", -1n, "RPC_SERIALIZATION_INVALID_INTEGER"]
    ];
    for (const [name, value, code] of cases) {
      const tx = serialized();
      tx.outputs[0].value = value;
      expect(codeOf(() => parseWasmTxToRpc(tx)), name).toBe(code);
    }
  });
});

describe("FINDINGS-CHECK 2026-12-02 (P0) · the payload carries each input's own compute budget; a plan's is checked, never written over it", () => {
  it("CB-1 per-input budgets are kept (a plan-level value used to replace them all)", () => {
    const tx = serialized({ budgets: [10, 300] });
    const rpc = parseWasmTxToRpc(tx, undefined, undefined, { txVersion: 1, inputs: [{ computeBudget: 10 }, { computeBudget: 300 }] });
    expect(rpc.inputs.map((i: any) => i.computeBudget)).toEqual([10, 300]);
    // without a plan: the transaction's own budgets, as before
    expect(parseWasmTxToRpc(serialized({ budgets: [10, 300] })).inputs.map((i: any) => i.computeBudget)).toEqual([10, 300]);
  });

  it("CB-2 a plan whose budget differs from the transaction's is RPC_COMPUTE_BUDGET_MISMATCH (it was written into the payload)", () => {
    expect(codeOf(() => parseWasmTxToRpc(serialized({ budgets: [10, 300] }), undefined, undefined, { txVersion: 1, computeBudget: "10" }))).toBe("RPC_COMPUTE_BUDGET_MISMATCH");
    expect(codeOf(() => parseWasmTxToRpc(serialized({ budgets: [10] }), undefined, undefined, { txVersion: 1, inputs: [{ computeBudget: 11 }] }))).toBe("RPC_COMPUTE_BUDGET_MISMATCH");
    // a plan-level budget equal to every input's: accepted (the legacy v1 plan form the signer still reads)
    expect(parseWasmTxToRpc(serialized({ budgets: [12, 12] }), undefined, undefined, { txVersion: 1, computeBudget: "12" }).inputs.map((i: any) => i.computeBudget)).toEqual([12, 12]);
    // v0: only the plan-level budget is the plan's (as the signer reads it)
    expect(codeOf(() => parseWasmTxToRpc(serialized({ version: 0, budgets: [0] }), undefined, undefined, { txVersion: 0, computeBudget: "7" }))).toBe("RPC_COMPUTE_BUDGET_MISMATCH");
    expect(parseWasmTxToRpc(serialized({ version: 0, budgets: [0] }), undefined, undefined, { txVersion: 0, inputs: [{ computeBudget: 7 }] }).inputs[0].computeBudget).toBe(0);
  });

  it("CB-3 a plan budget that is not a u16, or a serialized budget past u16, is RPC_COMPUTE_BUDGET_INVALID (NaN, a fraction or 70000 used to pass unchecked)", () => {
    for (const bad of ["abc", "70000", 70_000, 1.5, -1, "1.5"]) {
      expect(codeOf(() => parseWasmTxToRpc(serialized({ budgets: [10] }), undefined, undefined, { txVersion: 1, computeBudget: bad })), String(bad)).toBe("RPC_COMPUTE_BUDGET_INVALID");
    }
    const past = serialized({ budgets: [10] });
    past.inputs[0].computeBudget = 70_000;
    expect(codeOf(() => parseWasmTxToRpc(past))).toBe("RPC_COMPUTE_BUDGET_INVALID");
  });
});
