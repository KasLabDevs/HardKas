import { describe, it, expect, vi, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { TxPlanService } from "../src/service.js";
import { planWithGenerator } from "../src/generator-plan.js";
import { verifyTxPlanSemantics } from "../src/verify.js";
import type { Utxo } from "../src/index.js";

vi.setConfig({ testTimeout: 120_000 });

/*
 * SWEEP-ONE-UTXO (2026-12-02). HardKAS planned every sweep and consolidation with the Generator's compound mode (no
 * outputs, everything to the change address = the destination). rusty-kaspa 2.1.0 makes that a no-op below two UTXOs
 * (wallet/core generator.rs `if context.aggregated_utxos < 2 { NoOp }`; upstream test
 * `test_generator_sweep_single_utxo_noop`), so a wallet holding one UTXO could never be swept: UPSTREAM_PLANNER_EMPTY.
 *
 * Now a single UTXO goes to another address as one output of its whole value, the fee taken from that output
 * (FeeSource.ReceiverPays); to its own address it is CONSOLIDATION_NOT_REQUIRED. Two or more UTXOs are planned exactly
 * as before, except that a remainder the Generator calls dust (it builds nothing) is OUTPUT_BELOW_STANDARD_AMOUNT, like
 * any remainder too small for a standard output. In receiver-pays mode the pinned Generator PANICS (kaspa-wasm
 * `RuntimeError: unreachable`, which ends the Node process) when the UTXO does not cover the fee, so HardKAS computes
 * that fee first and refuses: the edge cases run in child processes, where a panic would end the child and fail the
 * test instead of the test runner.
 */

const k: any = loadManagedKaspaWasmSync();
const NET = "simnet";
const KAS = 100_000_000n;
const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const addrOf = (name: string): string => new k.PrivateKey(hex(`hk-sweep-one-utxo-${name}`)).toPublicKey().toAddress(NET).toString();
const scriptOf = (address: string): string => String(k.payToAddressScript(address).script);
const FROM = addrOf("from");
const TO = addrOf("to");

let serial = 0;
const utxo = (amountSompi: bigint, extra: Partial<Utxo> = {}): Utxo => ({
  outpoint: { transactionId: hex(`sweep-one-utxo-${serial++}`), index: 0 },
  address: FROM,
  amountSompi,
  scriptPublicKey: scriptOf(FROM),
  blockDaaScore: 0n,
  isCoinbase: false,
  ...extra
});
const service = (virtualDaaScore?: bigint) =>
  new TxPlanService({ getUtxos: async () => [], ...(virtualDaaScore !== undefined ? { getVirtualDaaScore: async () => virtualDaaScore } : {}) });
const settle = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as any }), (error) => ({ value: undefined as T | undefined, error }));

/** The SDK's compute mass of one input and `outputs` P2PK outputs (amounts so large that storage mass vanishes). */
function sdkComputeMass(outputs: readonly string[]): bigint {
  const SHAPE = 100_000_000_000_000n;
  const tx = new k.Transaction({
    version: 0,
    inputs: [
      {
        previousOutpoint: { transactionId: hex("shape"), index: 0 },
        signatureScript: "",
        sequence: 0n,
        sigOpCount: 1,
        utxo: { outpoint: { transactionId: hex("shape"), index: 0 }, amount: SHAPE, scriptPublicKey: new k.ScriptPublicKey(0, scriptOf(FROM)), blockDaaScore: 0n, isCoinbase: false }
      }
    ],
    outputs: outputs.map((a) => ({ value: SHAPE / BigInt(outputs.length + 1), scriptPublicKey: k.payToAddressScript(a) })),
    lockTime: 0n,
    subnetworkId: "0000000000000000000000000000000000000000",
    gas: 0n,
    payload: ""
  });
  return BigInt(k.calculateTransactionMass(NET, tx, 1));
}
// The fee the Generator charges in receiver-pays mode at the relay minimum (100 sompi/gram): one input, the output and the
// change output it reserves room for. Measured independently of HardKAS's own helper.
const FEE_AT_MINIMUM = 100n * sdkComputeMass([TO, FROM]);

describe("SWEEP-ONE-UTXO · a single UTXO is swept to another address", () => {
  it("S1-1: one 50 KAS UTXO → one input, one output to the destination of 50 KAS less the fee, no change; valid", async () => {
    expect(FEE_AT_MINIMUM).toBe(203_600n);
    const only = utxo(50n * KAS);
    const r = await service().planConsolidation({ fromAddress: FROM, selectedUtxos: [only], toAddress: TO, networkId: NET });
    expect(r.plannerAuthority).toBe("KASPA_WASM_GENERATOR");
    expect(r.plan.inputs).toEqual([only]);
    expect(r.plan.change).toBeUndefined();
    expect(r.plan.estimatedFeeSompi).toBe(FEE_AT_MINIMUM);
    expect(r.plan.outputs).toEqual([{ address: TO, amountSompi: 50n * KAS - FEE_AT_MINIMUM }]);
    // the transaction itself has one output: its mass is the SDK's for one input and one output
    expect(r.plan.estimatedMass).toBe(sdkComputeMass([TO]));
    const v = verifyTxPlanSemantics({ ...r.plan, networkId: NET } as any);
    expect(v.issues.filter((i) => i.severity === "critical" || i.severity === "error"), JSON.stringify(v.issues)).toEqual([]);
  });

  it("S1-2: a priority rate (200 sompi/gram) is charged on the same compute mass", async () => {
    const only = utxo(50n * KAS);
    const r = await service().planConsolidation({ fromAddress: FROM, selectedUtxos: [only], toAddress: TO, networkId: NET, feeRate: 200n });
    expect(r.plan.estimatedFeeSompi).toBe(2n * FEE_AT_MINIMUM);
    expect(r.plan.outputs).toEqual([{ address: TO, amountSompi: 50n * KAS - 2n * FEE_AT_MINIMUM }]);
  });

  it("S1-3: an immature coinbase is left out first; the one UTXO left is swept the same way", async () => {
    const ordinary = utxo(50n * KAS);
    const immature = utxo(500n * KAS, { isCoinbase: true, blockDaaScore: 1995n });
    const r = await service(2000n).planConsolidation({ fromAddress: FROM, selectedUtxos: [immature, ordinary], toAddress: TO, networkId: NET });
    expect(r.plan.inputs).toEqual([ordinary]);
    expect(r.plan.outputs).toEqual([{ address: TO, amountSompi: 50n * KAS - FEE_AT_MINIMUM }]);
    expect(r.utxoSelection.warnings?.join(" ")).toMatch(/1 immature coinbase UTXO\(s\) left out/);
  });

  it("S1-4: one UTXO to the address that holds it → CONSOLIDATION_NOT_REQUIRED (alone, or left alone by the coinbase filter)", async () => {
    const alone = await settle(service().planConsolidation({ fromAddress: FROM, selectedUtxos: [utxo(50n * KAS)], toAddress: FROM, networkId: NET }));
    expect(alone.error?.code, String(alone.error?.message)).toBe("CONSOLIDATION_NOT_REQUIRED");
    const left = await settle(
      service(2000n).planConsolidation({
        fromAddress: FROM,
        selectedUtxos: [utxo(500n * KAS, { isCoinbase: true, blockDaaScore: 1995n }), utxo(50n * KAS)],
        toAddress: FROM,
        networkId: NET
      })
    );
    expect(left.error?.code, String(left.error?.message)).toBe("CONSOLIDATION_NOT_REQUIRED");
  });

  it("S1-5: the simulator's UTXO (synthetic identities) is swept the same way", async () => {
    const sim: Utxo = { outpoint: { transactionId: `synthetic-${hex("sim-1")}`, index: 0 }, address: "kaspa:sim_alice", amountSompi: 5n * KAS, scriptPublicKey: "mock-script" };
    const r = await service().planConsolidation({ fromAddress: "kaspa:sim_alice", selectedUtxos: [sim], toAddress: "kaspa:sim_bob", networkId: "simulated", simulated: true });
    expect(r.plannerAuthority).toBe("SYNTHETIC_SIMULATOR");
    expect(r.plan.inputs).toEqual([sim]);
    expect(r.plan.outputs).toEqual([{ address: "kaspa:sim_bob", amountSompi: 5n * KAS - r.plan.estimatedFeeSompi }]);
    expect(r.plan.estimatedFeeSompi).toBe(FEE_AT_MINIMUM);
  });

  it("S1-6: the fee-from-output mode is refused for anything but one UTXO into one output of its whole value", async () => {
    const one = utxo(5n * KAS);
    for (const request of [
      { utxos: [one, utxo(5n * KAS)], outputs: [{ address: TO, amountSompi: 10n * KAS }] },
      { utxos: [one], outputs: [{ address: TO, amountSompi: 4n * KAS }] },
      { utxos: [one], outputs: [{ address: TO, amountSompi: 2n * KAS }, { address: TO, amountSompi: 3n * KAS }] }
    ]) {
      const r = await settle(planWithGenerator({ networkId: NET, changeAddress: FROM, feeFromOutput: true, ...request }));
      expect(r.error?.code, String(r.error?.message)).toBe("GENERATOR_PLAN_REQUEST_INVALID");
    }
  });
});

describe("SWEEP-ONE-UTXO · two or more UTXOs are planned exactly as before (compound)", () => {
  it("S2-1: 50 + 30 KAS → one output of the total less the fee; the same fee and mass as the Generator's compound", async () => {
    const two = [utxo(50n * KAS), utxo(30n * KAS)];
    const r = await service().planConsolidation({ fromAddress: FROM, selectedUtxos: two, toAddress: TO, networkId: NET });
    expect(r.plan.inputs).toEqual(two);
    expect(r.plan.change).toBeUndefined();
    // measured with the raw Generator (no outputs, change to the destination): fee 274,200 sompi, mass 2742
    expect(r.plan.estimatedFeeSompi).toBe(274_200n);
    expect(r.plan.estimatedMass).toBe(2742n);
    expect(r.plan.outputs).toEqual([{ address: TO, amountSompi: 80n * KAS - 274_200n }]);
  });

  it("S2-2: two UTXOs whose value after the fee is dust (the Generator builds nothing) → OUTPUT_BELOW_STANDARD_AMOUNT, like a remainder above dust that is still too small", async () => {
    // 2 × 150,000 less the 274,200 fee leaves 25,800 sompi: dust for the Generator (no transaction)
    const dust = await settle(service().planConsolidation({ fromAddress: FROM, selectedUtxos: [utxo(150_000n), utxo(150_000n)], toAddress: TO, networkId: NET }));
    expect(dust.error?.code, String(dust.error?.message)).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
    expect(String(dust.error?.message)).toMatch(/2 UTXOs \(300000 sompi\) hold after the network fee is dust/);
    // 2 × 180,000 leaves 85,800: not dust, but its storage mass is above the standard maximum (the Generator's mass error)
    const small = await settle(service().planConsolidation({ fromAddress: FROM, selectedUtxos: [utxo(180_000n), utxo(180_000n)], toAddress: TO, networkId: NET }));
    expect(small.error?.code, String(small.error?.message)).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
  });

  it("S2-3: a compound handed one UTXO directly (planConsolidation never does) is still UPSTREAM_PLANNER_EMPTY, saying why", async () => {
    const r = await settle(planWithGenerator({ networkId: NET, utxos: [utxo(50n * KAS)], outputs: [], changeAddress: TO }));
    expect(r.error?.code, String(r.error?.message)).toBe("UPSTREAM_PLANNER_EMPTY");
    expect(String(r.error?.message)).toMatch(/spends two or more UTXOs; 1 given/);
  });
});

/*
 * The edge of the guard, in child processes (a panic of the Generator ends the process it runs in). Each child plans a
 * one-UTXO sweep of each given value through the same source (tsx) and prints one RESULT line per value; a child that
 * dies prints fewer lines and exits non-zero.
 */
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const serviceSource = pathToFileURL(fileURLToPath(new URL("../src/service.ts", import.meta.url))).href;
const adapterSource = pathToFileURL(fileURLToPath(new URL("../src/kaspa-wallet-adapter.ts", import.meta.url))).href;
let childDir = "";
beforeAll(() => {
  childDir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sweep-one-utxo-"));
  fs.writeFileSync(
    path.join(childDir, "plan.mts"),
    `const [, , src, from, to, script, rate, ...values] = process.argv;
const { TxPlanService } = await import(src);
const svc = new TxPlanService({ getUtxos: async () => [] });
let i = 0;
for (const v of values) {
  const utxo = { outpoint: { transactionId: String(++i).padStart(64, "0"), index: 0 }, address: from, amountSompi: BigInt(v), scriptPublicKey: script, blockDaaScore: 0n, isCoinbase: false };
  try {
    const r = await svc.planConsolidation({ fromAddress: from, selectedUtxos: [utxo], toAddress: to, networkId: "simnet", ...(rate === "-" ? {} : { feeRate: BigInt(rate) }) });
    console.log("RESULT " + v + " PLANNED fee=" + r.plan.estimatedFeeSompi + " out=" + r.plan.outputs[0].amountSompi);
  } catch (e) {
    const figures = e?.feeSompi !== undefined ? " fee=" + e.feeSompi + " total=" + e.totalSompi : "";
    console.log("RESULT " + v + " " + (e?.code ?? "ERR " + String(e?.message ?? e).slice(0, 120)) + figures);
  }
}
`
  );
  fs.writeFileSync(
    path.join(childDir, "raw-receiver-pays.mts"),
    `const [, , src, from, to, script, source, value] = process.argv;
const { buildTransactions } = await import(src);
const entries = [{ address: from, outpoint: { transactionId: "1".padStart(64, "0"), index: 0 }, amount: BigInt(value), scriptPublicKey: "0000" + script, blockDaaScore: 0n, isCoinbase: false }];
for await (const pt of buildTransactions({ networkId: "simnet", entries, outputs: [{ address: to, amount: BigInt(value) }], priorityFee: { amount: 0n, source: Number(source) }, changeAddress: from })) {
  console.log("RESULT built " + pt.feeAmount);
}
console.log("RESULT done");
`
  );
  return () => fs.rmSync(childDir, { recursive: true, force: true });
});

function planInChild(rate: bigint | undefined, values: readonly bigint[]): { status: number | null; results: Map<string, string>; stderr: string } {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(childDir, "plan.mts"), serviceSource, FROM, TO, scriptOf(FROM), rate === undefined ? "-" : String(rate), ...values.map(String)],
    { cwd: repoRoot, encoding: "utf-8", timeout: 90_000 }
  );
  const results = new Map<string, string>();
  for (const line of (res.stdout ?? "").split(/\r?\n/)) {
    const m = /^RESULT (\d+) (.+)$/.exec(line);
    if (m) results.set(m[1]!, m[2]!);
  }
  return { status: res.status, results, stderr: res.stderr ?? "" };
}

describe("SWEEP-ONE-UTXO · the fee is checked before the Generator runs (child processes)", () => {
  it("E-1: at the relay minimum: up to the fee → INSUFFICIENT_FUNDS_UPSTREAM; up to 1,000,000 sompi more → OUTPUT_BELOW_STANDARD_AMOUNT; the process lives", () => {
    const F = FEE_AT_MINIMUM;
    const r = planInChild(undefined, [F - 1n, F, F + 1n, F + 1_000_000n, F + 1_000_001n, 3_000_000n]);
    expect(r.status, r.stderr).toBe(0);
    // the refusal carries the fee and what the UTXO holds (a caller can say how much is missing)
    expect(r.results.get(String(F - 1n))).toBe(`INSUFFICIENT_FUNDS_UPSTREAM fee=${F} total=${F - 1n}`);
    expect(r.results.get(String(F))).toBe(`INSUFFICIENT_FUNDS_UPSTREAM fee=${F} total=${F}`);
    expect(r.results.get(String(F + 1n))).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
    expect(r.results.get(String(F + 1_000_000n))).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
    // past the margin the Generator itself refuses, cleanly (storage mass above the standard maximum)
    expect(r.results.get(String(F + 1_000_001n))).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
    // 0.03 KAS: planned (measured with the raw Generator: fee 203,600, output 2,796,400)
    expect(r.results.get("3000000")).toBe(`PLANNED fee=${F} out=${3_000_000n - F}`);
  });

  it("E-2: with a priority rate (1000 sompi/gram) the edge moves with the fee", () => {
    const F = 10n * FEE_AT_MINIMUM; // 1000 sompi/gram over the same 2036 g
    const r = planInChild(1000n, [F, F + 1n, 10_000_000n]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.results.get(String(F))).toBe(`INSUFFICIENT_FUNDS_UPSTREAM fee=${F} total=${F}`);
    expect(r.results.get(String(F + 1n))).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
    expect(r.results.get("10000000")).toBe(`PLANNED fee=${F} out=${10_000_000n - F}`);
  });

  it("E-3 (control): the pinned Generator, asked directly in receiver-pays mode for a UTXO of exactly the fee, ends its process", () => {
    const res = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(childDir, "raw-receiver-pays.mts"), adapterSource, FROM, TO, scriptOf(FROM), String(k.FeeSource.ReceiverPays), String(FEE_AT_MINIMUM)],
      { cwd: repoRoot, encoding: "utf-8", timeout: 90_000 }
    );
    expect(res.status, `stdout: ${res.stdout}\nstderr: ${res.stderr}`).not.toBe(0);
    expect(res.stdout ?? "").not.toMatch(/RESULT/);
    expect(res.stderr ?? "").toMatch(/unreachable/);
  });
});
