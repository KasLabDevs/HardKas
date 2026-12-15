import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HardkasSchemas, expectedScriptPublicKeyHex } from "@hardkas/artifacts";

vi.setConfig({ testTimeout: 120_000 });

// CONSOLIDATE-SEND-OUTCOME (2026-12-04). sdk.tx.send does not throw when the node refuses a transaction, or when the
// submit call fails without an answer: it records the attempt and returns it with `submitted: false`. `hardkas accounts
// consolidate --execute` took every return for a sent batch: a refused batch was printed as "Submitted batch", the next
// batches were sent, and the command ended "Consolidation complete." with exit code 0 and the refused transaction among
// its `receipts`. Found on the packed CLI against a stand-in node that refuses every submission (five batches "sent",
// exit 0). A batch the node did not accept now stops the command with tx send's own codes (TX_SUBMISSION_REJECTED,
// TX_SUBMISSION_OUTCOME_UNKNOWN), naming the batch, what was sent before it and what was left undone.
// Here the runner plans with the real planner behind a stand-in SDK whose send answers as the test scripts it.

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
const txIdOf = (n: number) => n.toString(16).padStart(64, "a");
type Answer = "accepted" | "rejected" | "unknown" | "already" | "simulated";
/** What the node answers to the n-th send of a run (1-based); "accepted" when not scripted. */
let script: Record<number, Answer> = {};
let planned = 0;
let signed = 0;
let sent = 0;
const WS = fs.mkdtempSync(path.join(os.tmpdir(), "hk-consolidate-outcome-"));
(globalThis as any).__hkConsolidateOutcomeWorkspace = WS;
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
      return { root: (globalThis as any).__hkConsolidateOutcomeWorkspace as string };
    },
    accounts: { resolve: async () => ({ name: "miner", address: FROM }) },
    tx: {
      createConsolidationPlan: async (o: any) => {
        const r = await service.planConsolidation({ fromAddress: FROM, selectedUtxos: o.selectedUtxos, toAddress: o.destination, networkId: "simnet" });
        planned++;
        return r.plan;
      },
      sign: async () => {
        signed++;
        return { signed: true };
      },
      // what sdk.tx.send returns (packages/sdk/src/tx.ts): the recorded submission and `submitted`, the node's answer; it
      // never throws for a refusal or for a submit call that got no answer
      send: async () => {
        sent++;
        const txId = txIdOf(sent);
        const answer: Answer = script[sent] ?? "accepted";
        const submission = (submitResult: any) => ({ schema: HardkasSchemas.TxSubmissionV1, contentHash: sent.toString(16).padStart(64, "c"), txId, submitResult });
        if (answer === "accepted") return { receipt: submission({ accepted: true, transactionId: txId }), submitted: true, txId, mode: "real" };
        // what the SDK answers for a submission this workspace had recorded and the node holds (alreadySubmittedReply)
        if (answer === "already") return { receipt: submission({ accepted: true, transactionId: txId }), submitted: false, alreadySubmitted: true, txId, mode: "real" };
        // what an SDK instance on the simulator answers: the transaction executed there, `submitted: false` by design
        if (answer === "simulated") return { receipt: { schema: "hardkas.txReceipt", txId, status: "accepted" }, mode: "simulator", simulated: true, submitted: false, txId };
        const error = answer === "rejected" ? `Rejected transaction ${txId}: transaction ${txId} is not standard: the stand-in says so` : "wRPC request timed out after 30000 ms";
        return { receipt: submission({ accepted: false, error }), submitted: false, txId, mode: "real" };
      },
      simulate: async () => ({ receipt: { txId: "f".repeat(64) } })
    },
    close: async () => {}
  };
  return { ...actual, Hardkas: { open: async () => standIn } };
});

const run = async () => {
  const { runAccountsConsolidate } = await import("../src/runners/accounts-consolidate-runner.js");
  return runAccountsConsolidate({
    account: "miner",
    network: "simnet",
    url: "ws://127.0.0.1:1",
    targetUtxos: 20,
    batchSize: 70,
    dryRun: false,
    execute: true,
    yes: true,
    allowMainnet: false,
    json: true
  });
};

describe("CONSOLIDATE-SEND-OUTCOME · a batch the node did not accept stops accounts consolidate", () => {
  beforeEach(() => {
    script = {};
    planned = 0;
    signed = 0;
    sent = 0;
  });

  it("SO-1: every batch accepted: five batches planned, signed and sent", async () => {
    await run();
    expect({ planned, signed, sent }).toEqual({ planned: 5, signed: 5, sent: 5 });
  });

  it("SO-2: the node rejects batch 2 of 5: TX_SUBMISSION_REJECTED, exit 1; batch 1 named as sent, batches 3 to 5 never planned, signed or sent", async () => {
    script = { 2: "rejected" };
    const err: any = await run().then(
      () => undefined,
      (e) => e
    );
    expect(err, "a rejected batch must fail the command (it ended 'Consolidation complete.' with exit code 0)").toBeDefined();
    expect(err.code, String(err?.message)).toBe("TX_SUBMISSION_REJECTED");
    expect(err.exitCode).toBe(1);
    expect(err.message).toMatch(/Batch 2 of 5 \(70 inputs\)/);
    expect(err.message).toContain(txIdOf(2));
    expect(err.message).toContain("is not standard: the stand-in says so");
    expect(err.message).toContain(`Sent before it: ${txIdOf(1)}`);
    expect(err.message).toMatch(/The remaining 3 batches were not planned, signed or sent/);
    expect({ planned, signed, sent }).toEqual({ planned: 2, signed: 2, sent: 2 });
  });

  it("SO-3: no answer to batch 1's submit call: TX_SUBMISSION_OUTCOME_UNKNOWN (never 'rejected'), nothing else sent, and the transaction to check is named", async () => {
    script = { 1: "unknown" };
    const err: any = await run().then(
      () => undefined,
      (e) => e
    );
    expect(err, "an unknown outcome must stop the command").toBeDefined();
    expect(err.code, String(err?.message)).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
    expect(err.exitCode).toBe(1);
    expect(err.message).toMatch(/Batch 1 of 5 \(70 inputs\)/);
    expect(err.message).toContain(`hardkas tx status ${txIdOf(1)}`);
    expect(err.message).toContain("No batch was sent before it");
    expect(err.message).toMatch(/The remaining 4 batches were not planned, signed or sent/);
    expect({ planned, signed, sent }).toEqual({ planned: 1, signed: 1, sent: 1 });
  });

  it("SO-4: the last batch rejected: nothing remains, and the four sent before it are named", async () => {
    script = { 5: "rejected" };
    const err: any = await run().then(
      () => undefined,
      (e) => e
    );
    expect(err?.code, String(err?.message)).toBe("TX_SUBMISSION_REJECTED");
    expect(err.message).toMatch(/Batch 5 of 5 \(20 inputs\)/);
    expect(err.message).toContain(`Sent before it: ${[1, 2, 3, 4].map(txIdOf).join(", ")}`);
    expect(err.message).not.toMatch(/remaining/);
    expect(sent).toBe(5);
  });

  it("SO-5: a batch this workspace had already submitted and the node holds (alreadySubmitted) is not a failure", async () => {
    script = { 1: "already" };
    await run();
    expect({ planned, signed, sent }).toEqual({ planned: 5, signed: 5, sent: 5 });
  });

  it("SO-6: an SDK instance on the simulator answers `submitted: false` for a transaction it executed: not taken for a rejection", async () => {
    script = { 1: "simulated", 2: "simulated", 3: "simulated", 4: "simulated", 5: "simulated" };
    await run();
    expect({ planned, signed, sent }).toEqual({ planned: 5, signed: 5, sent: 5 });
  });
});
