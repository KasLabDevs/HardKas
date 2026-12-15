import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hardkas } from "../src/index.js";
import { expectedScriptPublicKeyHex } from "@hardkas/artifacts";

vi.setConfig({ testTimeout: 90_000 });

// FOLLOWUP-CHECK 2026-12-02 (4c). sdk.tx.createConsolidationPlan resolved its `destination` (and checked it against the
// instance's world) but then handed the input as given to the planner and wrote it as the plan's `to.address`: an
// account name went through unresolved. The destination is now the resolved account's address, as in tx.plan.
// An instance opened on simnet (localnet mode), the workspace-authority-2 X5 setup; nothing is sent, no node is needed
// (no coinbase among the UTXOs).

const FROM = "kaspasim:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes65ue9mw6";
const TO = "kaspasim:qrrqglu5g8kh6mfsg4qxa9wq0nv9cauwfwxw70984wkqnw2uwz0w27rvnw0sc";
const TARGETS =
  'targets: { simulator: { mode: "simulator", domain: "kaspa-l1", network: "simulated" }, localnet: { mode: "localnet", domain: "kaspa-l1", network: "simnet" } }';
const CONFIG = `export default { execution: { default: "localnet", ${TARGETS} }, network: { allowPublic: false }, accounts: { payee: { kind: "external-wallet", address: "${TO}" } } };\n`;
const external = { name: FROM, kind: "external-wallet", network: "simnet", address: FROM } as any;
const utxos = () => [
  { outpoint: { transactionId: "a".repeat(64), index: 0 }, address: FROM, amountSompi: 1_000_000_000n, scriptPublicKey: expectedScriptPublicKeyHex(FROM), blockDaaScore: 1000n, isCoinbase: false },
  { outpoint: { transactionId: "b".repeat(64), index: 1 }, address: FROM, amountSompi: 500_000_000n, scriptPublicKey: expectedScriptPublicKeyHex(FROM), blockDaaScore: 1200n, isCoinbase: false }
];

async function withSimnetSdk<T>(run: (sdk: Hardkas) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-consol-dest-"));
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

const outputAddresses = (plan: any): string[] => (plan?.outputs ?? []).map((o: any) => o.address);

describe("FOLLOWUP-CHECK 2026-12-02 (4c) · createConsolidationPlan pays the resolved destination", () => {
  it("CD-1: a destination given by account name is planned to that account's address", async () => {
    await withSimnetSdk(async (sdk) => {
      const plan: any = await sdk.tx.createConsolidationPlan({ account: external, selectedUtxos: utxos(), destination: "payee" });
      expect(plan.to).toMatchObject({ input: "payee", address: TO });
      expect(outputAddresses(plan)).toEqual([TO]);
      expect(plan.inputs).toHaveLength(2);
    });
  });

  it("CD-2 (control): a destination given by address is planned as before", async () => {
    await withSimnetSdk(async (sdk) => {
      const plan: any = await sdk.tx.createConsolidationPlan({ account: external, selectedUtxos: utxos(), destination: TO });
      expect(plan.to).toMatchObject({ input: TO, address: TO });
      expect(outputAddresses(plan)).toEqual([TO]);
    });
  });
});
