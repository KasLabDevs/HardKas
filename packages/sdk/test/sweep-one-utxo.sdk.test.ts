import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hardkas } from "../src/index.js";
import { expectedScriptPublicKeyHex, verifyFeeSemantics } from "@hardkas/artifacts";

vi.setConfig({ testTimeout: 90_000 });

// SWEEP-ONE-UTXO (2026-12-02). sdk.tx.createConsolidationPlan (and tx.plan({ amount: "all" }), which calls it with the
// account's spendable UTXOs) could not plan one UTXO: the Generator's compound mode is a no-op below two UTXOs
// (UPSTREAM_PLANNER_EMPTY). One UTXO to another address is now one output of its whole value less the network fee; to
// the account itself it is CONSOLIDATION_NOT_REQUIRED. An instance opened on simnet (localnet mode), as in
// consolidation-destination-followup.test.ts; nothing is sent, no node is needed (no coinbase among the UTXOs; SD-3
// stubs the instance's read of the account's spendable UTXOs).

const FROM = "kaspasim:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes65ue9mw6";
const TO = "kaspasim:qrrqglu5g8kh6mfsg4qxa9wq0nv9cauwfwxw70984wkqnw2uwz0w27rvnw0sc";
const TARGETS =
  'targets: { simulator: { mode: "simulator", domain: "kaspa-l1", network: "simulated" }, localnet: { mode: "localnet", domain: "kaspa-l1", network: "simnet" } }';
const CONFIG = `export default { execution: { default: "localnet", ${TARGETS} }, network: { allowPublic: false }, accounts: { payee: { kind: "external-wallet", address: "${TO}" } } };\n`;
const external = { name: FROM, kind: "external-wallet", network: "simnet", address: FROM } as any;
const VALUE = 1_000_000_000n;
const one = () => [
  { outpoint: { transactionId: "c".repeat(64), index: 0 }, address: FROM, amountSompi: VALUE, scriptPublicKey: expectedScriptPublicKeyHex(FROM), blockDaaScore: 1000n, isCoinbase: false }
];
// the fee at the relay minimum: one input, the output and the change output the Generator reserves room for (2036 g)
const FEE = 203_600n;

async function withSimnetSdk<T>(run: (sdk: Hardkas) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sweep-one-"));
  try {
    fs.writeFileSync(path.join(dir, "hardkas.config.ts"), CONFIG);
    fs.mkdirSync(path.join(dir, ".hardkas"));
    const sdk = await Hardkas.open({ cwd: dir, network: "simnet" });
    try {
      return await run(sdk);
    } finally {
      await sdk.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("SWEEP-ONE-UTXO · createConsolidationPlan of one UTXO", () => {
  it("SD-1: to another account → one input, one output of the value less the fee, no change; the fee audit passes", async () => {
    await withSimnetSdk(async (sdk) => {
      const plan: any = await sdk.tx.createConsolidationPlan({ account: external, selectedUtxos: one(), destination: "payee" });
      expect(plan.inputs).toHaveLength(1);
      expect((plan.outputs ?? []).map((o: any) => [o.address, BigInt(o.amountSompi)])).toEqual([[TO, VALUE - FEE]]);
      expect(plan.change).toBeUndefined();
      expect(BigInt(plan.estimatedFeeSompi)).toBe(FEE);
      expect(BigInt(plan.amountSompi)).toBe(VALUE - FEE);
      const audit = verifyFeeSemantics(plan);
      expect(audit.issues, JSON.stringify(audit.issues)).toEqual([]);
      expect(audit.ok).toBe(true);
    });
  });

  it("SD-2: to the account itself → CONSOLIDATION_NOT_REQUIRED, nothing planned", async () => {
    await withSimnetSdk(async (sdk) => {
      const err: any = await sdk.tx.createConsolidationPlan({ account: external, selectedUtxos: one(), destination: FROM }).catch((e) => e);
      expect(err?.code, String(err?.message)).toBe("CONSOLIDATION_NOT_REQUIRED");
    });
  });

  it('SD-3: tx.plan({ amount: "all" }) of an account holding one UTXO → the same plan, from its spendable UTXOs', async () => {
    await withSimnetSdk(async (sdk) => {
      // the account's spendable UTXOs, as the node would list them (no node in this test)
      const read = vi.spyOn(sdk.query, "getSpendableUtxos").mockResolvedValue({ data: one() } as any);
      const payee = { name: "payee", kind: "external-wallet", network: "simnet", address: TO } as any;
      const plan: any = await sdk.tx.plan({ from: external, to: payee, amount: "all" });
      expect(read).toHaveBeenCalledTimes(1);
      expect(plan.inputs).toHaveLength(1);
      expect((plan.outputs ?? []).map((o: any) => [o.address, BigInt(o.amountSompi)])).toEqual([[TO, VALUE - FEE]]);
      expect(plan.change).toBeUndefined();
      expect(BigInt(plan.estimatedFeeSompi)).toBe(FEE);
      expect(verifyFeeSemantics(plan).ok).toBe(true);
    });
  });
});
