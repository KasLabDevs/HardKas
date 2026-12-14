import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expectedScriptPublicKeyHex } from "@hardkas/artifacts";
import { buildHardkasProgram } from "../src/program.js";

vi.setConfig({ testTimeout: 120_000 });

// CONSOLIDATE-BATCH-FITS (2026-12-04). `hardkas accounts consolidate` batched 256 UTXOs by default ("max 512"), and each
// batch is one transaction planned by the kaspa-wasm Generator (sdk.tx.createConsolidationPlan →
// TxPlanService.planConsolidation). One standard transaction holds at most 88 Schnorr P2PK inputs (506 + 1,118 grams per
// input against 100,000), so the default batch of an account with more than 88 UTXOs was refused when planned
// (MULTI_TRANSACTION_PLAN_REQUIRED): the command, as the guides give it, could not consolidate the wallets it exists for.
// The default is now 70, the same as WalletToolkit.consolidate(). Here the runner plans with the real planner behind a
// stand-in SDK (the call the SDK makes); nothing is signed for real and no node is contacted.

const FROM = "kaspasim:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes65ue9mw6";
const SPK = expectedScriptPublicKeyHex(FROM);
const COUNT = 300;
const nodeUtxos = Array.from({ length: COUNT }, (_, i) => ({
  outpoint: { transactionId: i.toString(16).padStart(64, "0"), index: 0 },
  address: FROM,
  amountSompi: BigInt(100_000_000 + i * 1_000_000),
  scriptPublicKey: SPK,
  isCoinbase: false,
  blockDaaScore: 1000n
}));
const planned: Array<{ inputs: number; mass: bigint; fee: bigint }> = [];
const asked: number[] = [];
let signed = 0;
let sent = 0;
// the runner reloads the localnet state of the workspace at the end: a workspace of the test's own, never the repo root
const WS = fs.mkdtempSync(path.join(os.tmpdir(), "hk-consolidate-batch-"));
(globalThis as any).__hkConsolidateBatchWorkspace = WS;
afterAll(() => fs.rmSync(WS, { recursive: true, force: true }));

vi.mock("@hardkas/kaspa-rpc", async () => {
  const actual: any = await vi.importActual("@hardkas/kaspa-rpc");
  class ScriptedClient {
    async getUtxosByAddress() {
      return nodeUtxos.map((u) => ({ ...u }));
    }
    async getBlockDagInfo() {
      return { networkId: "simnet", virtualDaaScore: 5000n };
    }
    async close() {}
  }
  return { ...actual, JsonWrpcKaspaClient: ScriptedClient };
});

vi.mock("@hardkas/sdk", async () => {
  const actual: any = await vi.importActual("@hardkas/sdk");
  const { TxPlanService }: any = await vi.importActual("@hardkas/tx-builder");
  const service = new TxPlanService({ getUtxos: async () => [] }, {});
  const standIn = {
    config: { config: { networks: { simnet: { kind: "kaspa-node", network: "simnet", rpcUrl: "ws://127.0.0.1:1" } } } },
    network: "simnet",
    execution: { mode: "localnet" },
    get workspace() {
      return { root: (globalThis as any).__hkConsolidateBatchWorkspace as string };
    },
    accounts: { resolve: async () => ({ name: "miner", address: FROM }) },
    tx: {
      // what sdk.tx.createConsolidationPlan asks the planner (packages/sdk/src/tx.ts), with the real planner
      createConsolidationPlan: async (o: any) => {
        asked.push(o.selectedUtxos.length);
        const r = await service.planConsolidation({ fromAddress: FROM, selectedUtxos: o.selectedUtxos, toAddress: o.destination, networkId: "simnet" });
        planned.push({ inputs: r.plan.inputs.length, mass: BigInt(r.plan.estimatedMass), fee: BigInt(r.plan.estimatedFeeSompi) });
        return r.plan;
      },
      sign: async () => {
        signed++;
        return { signed: true };
      },
      // as sdk.tx.send answers for a transaction the node accepted (`submitted: true`)
      send: async () => {
        sent++;
        return { receipt: { txId: sent.toString(16).padStart(64, "0") }, submitted: true };
      },
      simulate: async () => ({ receipt: { txId: "f".repeat(64) } })
    },
    close: async () => {}
  };
  return { ...actual, Hardkas: { open: async () => standIn } };
});

const defaultBatchSize = (): number => {
  const accounts = buildHardkasProgram({ forDocs: true }).commands.find((c) => c.name() === "accounts")!;
  const consolidate = accounts.commands.find((c) => c.name() === "consolidate")!;
  return parseInt(String(consolidate.options.find((o) => o.long === "--batch-size")!.defaultValue), 10);
};
const run = async (batchSize: number) => {
  const { runAccountsConsolidate } = await import("../src/runners/accounts-consolidate-runner.js");
  return runAccountsConsolidate({
    account: "miner",
    network: "simnet",
    url: "ws://127.0.0.1:1",
    targetUtxos: 20,
    batchSize,
    dryRun: false,
    execute: true,
    yes: true,
    allowMainnet: false,
    json: true
  });
};

describe("CONSOLIDATE-BATCH-FITS · accounts consolidate batches fit one standard transaction", () => {
  beforeEach(() => {
    planned.length = 0;
    asked.length = 0;
    signed = 0;
    sent = 0;
  });

  it("CB-1: the default --batch-size plans every batch of a 300-UTXO account with the real planner (it was 256: refused)", async () => {
    const size = defaultBatchSize();
    expect(size).toBe(70);
    await run(size);
    expect(planned.map((p) => p.inputs)).toEqual([70, 70, 70, 70, 20]);
    // 506 + 1,118 grams per Schnorr P2PK input, one output: the mass the Generator reports
    expect(planned[0]!.mass).toBe(78_766n);
    for (const p of planned) expect(p.mass).toBeLessThanOrEqual(100_000n);
    expect(signed).toBe(5);
    expect(sent).toBe(5);
  });

  it("CB-2: 88 inputs are the most one batch holds; 89 are refused when planned (MULTI_TRANSACTION_PLAN_REQUIRED), before anything is signed or sent", async () => {
    const err: any = await run(89).catch((e) => e);
    expect(err?.code, String(err?.message)).toBe("MULTI_TRANSACTION_PLAN_REQUIRED");
    expect(asked).toEqual([89]);
    expect(planned).toEqual([]);
    expect(signed).toBe(0);
    expect(sent).toBe(0);

    await run(88);
    expect(planned[0]!.inputs).toBe(88);
    expect(planned[0]!.mass).toBe(98_890n);
  });

  it("CB-3: the old default (256) is refused the same way: nothing signed, nothing sent", async () => {
    const err: any = await run(256).catch((e) => e);
    expect(err?.code, String(err?.message)).toBe("MULTI_TRANSACTION_PLAN_REQUIRED");
    expect(asked).toEqual([256]);
    expect(signed).toBe(0);
    expect(sent).toBe(0);
  });

  it("CB-4: the help says the default and what does not fit, and no longer promises 512", () => {
    const accounts = buildHardkasProgram({ forDocs: true }).commands.find((c) => c.name() === "accounts")!;
    const option = accounts.commands.find((c) => c.name() === "consolidate")!.options.find((o) => o.long === "--batch-size")!;
    expect(option.description).toMatch(/one transaction each.*at most 88 Schnorr inputs.*MULTI_TRANSACTION_PLAN_REQUIRED/);
    expect(option.description).not.toMatch(/max 512/);
  });
});
