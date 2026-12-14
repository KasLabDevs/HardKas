import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { KaspaJsonRpcClient } from "@hardkas/kaspa-rpc";
import { WalletToolkit, type SweepPlan } from "../src/index.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// -----------------------------------------------------------------------------
// SWEEPPLAN-REAL-FEE (2026-12-03). `wallet.utxos.sweepPlan()` priced a sweep with the toolkit's placeholder estimate
// (1000 sompi per input and per output): 2,000 sompi for one UTXO, whose sweep pays 203,600 at the relay minimum. It is
// now planned by sweep()'s own planner (planSweep → TxPlanService.planConsolidation, the kaspa-wasm Generator) at
// sweep()'s fee rate, with sweep()'s refusals and fee limit. Each case compares the preview with the plan sweep() hands
// the signer on the same wallet. Loopback fake simnet node (as in sweep-coinbase-maturity-followup); the signer records
// what it is asked and signs nothing; nothing is sent.
// -----------------------------------------------------------------------------

type Entry = { txid: string; sompi: number; coinbase: boolean; ageDaa: number };
const DAA = 50_000_000;
const hashOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const ORDINARY: Entry = { txid: hashOf("sweep-plan ordinary"), sompi: 50 * 1e8, coinbase: false, ageDaa: 100_000 };
const ORDINARY_2: Entry = { txid: hashOf("sweep-plan ordinary 2"), sompi: 30 * 1e8, coinbase: false, ageDaa: 90_000 };
const IMMATURE_COINBASE: Entry = { txid: hashOf("sweep-plan immature coinbase"), sompi: 500 * 1e8, coinbase: true, ageDaa: 5 };
const ONE_UTXO_FEE = 203_600n; // one Schnorr P2PK UTXO at the relay minimum (2036 g × 100 sompi/g)
const TWO_UTXO_FEE = 274_200n; // two (2742 g × 100 sompi/g)
const PLACEHOLDER_ONE_UTXO_FEE = 2_000n; // what sweepPlan used to say for one UTXO

let kaspa: any;
let payee = "";

/** The node's fee estimate: one feerate per bucket, or `undefined` for an answer without buckets (no estimate). */
const state = { entries: [] as Entry[], feerates: { priority: 1, normal: 1, low: 1 } as { priority: number; normal: number; low: number } | undefined };
type Node = { port: number; close(): Promise<void> };
async function startNode(): Promise<Node> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.on("listening", () => r()));
  const sink = hashOf("sink");
  const spkHex = (address: string) => {
    const spk = kaspa.payToAddressScript(address);
    return spk.version.toString(16).padStart(4, "0") + (typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex"));
  };
  server.on("connection", (socket: any) => {
    socket.on("message", (data: any) => {
      const text = String(data);
      const id = /"id"\s*:\s*(\d+)/.exec(text)?.[1];
      const method = /"method"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "?";
      let params: any;
      try { params = JSON.parse(text.replace(/"id"\s*:\s*\d+/, '"id":0')).params; } catch { params = undefined; }
      if (!id) return;
      const ok = (result: unknown) => socket.send(`{"id":${id},"method":"${method}","params":${JSON.stringify(result)}}`);
      switch (method) {
        case "getInfo":
          return ok({ p2pId: "sweep-plan", mempoolSize: 0, serverVersion: "2.1.0", isUtxoIndexed: true, isSynced: true, hasNotifyCommand: true, hasMessageId: true });
        case "getServerInfo":
          return ok({ rpcApiVersion: 1, rpcApiRevision: 0, serverVersion: "2.1.0", networkId: "simnet", hasUtxoIndex: true, isSynced: true, virtualDaaScore: DAA });
        case "getBlockDagInfo":
          return ok({ network: "simnet", blockCount: 10, headerCount: 10, tipHashes: [sink], difficulty: 1, pastMedianTime: Date.now(), virtualParentHashes: [sink], pruningPointHash: hashOf("pp"), virtualDaaScore: DAA, sink });
        case "getFeeEstimate": {
          const f = state.feerates;
          return ok({
            estimate: f
              ? {
                  priorityBucket: { feerate: f.priority, estimatedSeconds: 1 },
                  normalBuckets: [{ feerate: f.normal, estimatedSeconds: 30 }],
                  lowBuckets: [{ feerate: f.low, estimatedSeconds: 60 }]
                }
              : {}
          });
        }
        case "getUtxosByAddresses":
          return ok({
            entries: (params?.addresses ?? []).flatMap((address: string) =>
              state.entries.map((e) => ({
                address,
                outpoint: { transactionId: e.txid, index: 0 },
                utxoEntry: { amount: e.sompi, scriptPublicKey: spkHex(address), blockDaaScore: DAA - e.ageDaa, isCoinbase: e.coinbase }
              }))
            )
          });
        default:
          return socket.send(`{"id":${id},"error":{"code":1,"message":"fake node does not implement ${method}"}}`);
      }
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((r) => { for (const c of server.clients) c.terminate(); server.close(() => r()); })
  };
}

let node: Node;
let tmp = "";
beforeAll(async () => {
  kaspa = loadManagedKaspaWasmSync();
  payee = new kaspa.PrivateKey(hashOf("sweep-plan payee")).toKeypair().toAddress("simnet").toString();
  node = await startNode();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sweep-plan-"));
});
afterAll(async () => {
  await node?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

/** A simnet wallet over the fake node; its signer records the plan it is asked to sign and signs nothing. */
let n = 0;
async function walletOn(entries: Entry[], extra: Record<string, unknown> = {}) {
  state.entries = entries;
  const rpc = new KaspaJsonRpcClient({ url: `http://127.0.0.1:${node.port}`, retry: { maxRetries: 0 } });
  const signer = {
    plans: [] as any[],
    async signTxPlan({ planArtifact }: { planArtifact: any }) {
      signer.plans.push(planArtifact);
      throw Object.assign(new Error("SWEEP_PLAN_SIGNER_ASKED: the test signer signs nothing"), { code: "SWEEP_PLAN_SIGNER_ASKED" });
    }
  };
  const options: any = { storePath: path.join(tmp, `w${++n}.json`), networkId: "simnet", rpc, signer, ...extra };
  if (options.networkId === undefined) delete options.networkId;
  const w = WalletToolkit.open(`sweep-plan-${n}`, options);
  await w.create();
  return { w, rpc, signer };
}
const inputsOf = (plan: any): string[] => (plan?.inputs ?? []).map((i: any) => `${i.outpoint.transactionId}:${i.outpoint.index}`);
const outputsOf = (plan: any) => (plan?.outputs ?? []).map((o: any) => ({ address: o.address, amountSompi: BigInt(o.amountSompi) }));
const settle = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as any }), (error) => ({ value: undefined as T | undefined, error }));

/** The preview against the plan sweep() handed the signer: the same inputs, outputs and fee. */
function expectSameAsSigned(preview: SweepPlan, signed: any) {
  expect(preview.inputs.map((u) => `${u.transactionId}:${u.outputIndex}`)).toEqual(inputsOf(signed));
  expect(preview.outputs.map((o: any) => ({ address: o.address, amountSompi: BigInt(o.amount) }))).toEqual(outputsOf(signed));
  expect(String(preview.estimatedFee)).toBe(String(signed.estimatedFeeSompi));
}

/** sweepPlan, then sweep() with the same options: the preview never reaches the signer, the sweep does once. */
async function previewAndSweep(entries: Entry[], opts: { feeRate?: bigint; priority?: "slow" | "normal" | "fast" } = {}) {
  const { w, rpc, signer } = await walletOn(entries);
  try {
    const preview = await w.utxos.sweepPlan({ destinationAddress: payee, ...opts });
    expect(signer.plans).toHaveLength(0);
    const r = await settle(w.sweep({ to: payee, ...opts }));
    expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_PLAN_SIGNER_ASKED");
    expect(signer.plans).toHaveLength(1);
    return { preview, signed: signer.plans[0] };
  } finally {
    await rpc.close();
  }
}

describe("SWEEPPLAN-REAL-FEE · wallet.utxos.sweepPlan() is the plan wallet.sweep() signs", () => {
  it("SP-1: one UTXO → one input, one output of its value less 203,600 sompi (it used to say 2,000)", async () => {
    state.feerates = { priority: 1, normal: 1, low: 1 };
    const { preview, signed } = await previewAndSweep([ORDINARY], { feeRate: 1n });
    expectSameAsSigned(preview, signed);
    expect(preview.estimatedFee).toBe(ONE_UTXO_FEE);
    expect(preview.estimatedFee).not.toBe(PLACEHOLDER_ONE_UTXO_FEE);
    expect(preview.outputs).toEqual([{ address: payee, amount: BigInt(ORDINARY.sompi) - ONE_UTXO_FEE }]);
    expect(preview.strategy).toBe("sweep");
    expect(preview.estimatedSavings).toBe(0n);
    expect(preview.feeRate).toBe(1n);
    expect(preview.warnings).toEqual([]);
  });

  it("SP-2: two UTXOs → both spent into one output; fee 274,200 sompi", async () => {
    const { preview, signed } = await previewAndSweep([ORDINARY, ORDINARY_2], { feeRate: 1n });
    expectSameAsSigned(preview, signed);
    expect(preview.estimatedFee).toBe(TWO_UTXO_FEE);
    expect(preview.outputs).toEqual([{ address: payee, amount: BigInt(ORDINARY.sompi + ORDINARY_2.sompi) - TWO_UTXO_FEE }]);
  });

  it("SP-3: an immature coinbase is left out, as sweep() leaves it out, and the preview says so", async () => {
    const { preview, signed } = await previewAndSweep([IMMATURE_COINBASE, ORDINARY, ORDINARY_2], { feeRate: 1n });
    expectSameAsSigned(preview, signed);
    expect(preview.inputs.map((u) => u.transactionId)).not.toContain(IMMATURE_COINBASE.txid);
    expect(preview.warnings.join("\n")).toMatch(/1 immature coinbase UTXO\(s\) left out/);
  });

  it("SP-4: with no fee rate given, the node's estimate for the priority prices both (normal by default)", async () => {
    state.feerates = { priority: 300, normal: 150, low: 120 };
    try {
      const normal = await previewAndSweep([ORDINARY]);
      expectSameAsSigned(normal.preview, normal.signed);
      expect(normal.preview.feeRate).toBe(150n);
      expect(normal.preview.estimatedFee > ONE_UTXO_FEE).toBe(true);
      const fast = await previewAndSweep([ORDINARY], { priority: "fast" });
      expectSameAsSigned(fast.preview, fast.signed);
      expect(fast.preview.feeRate).toBe(300n);
      expect(fast.preview.estimatedFee > normal.preview.estimatedFee).toBe(true);
    } finally {
      state.feerates = { priority: 1, normal: 1, low: 1 };
    }
  });

  it("SP-5: a node without a fee estimate → the relay minimum for both, and the preview says the rate is not the node's", async () => {
    state.feerates = undefined;
    try {
      const { preview, signed } = await previewAndSweep([ORDINARY]);
      expectSameAsSigned(preview, signed);
      expect(preview.feeRate).toBe(100n);
      expect(preview.estimatedFee).toBe(ONE_UTXO_FEE);
      expect(preview.warnings.join("\n")).toMatch(/no fee estimate from the node/i);
    } finally {
      state.feerates = { priority: 1, normal: 1, low: 1 };
    }
  });

  it("SP-6: refusals are sweep()'s, before any signer: not enough for the fee, dust left, immature only, own address, empty", async () => {
    const tiny: Entry = { txid: hashOf("sweep-plan tiny"), sompi: 200_000, coinbase: false, ageDaa: 100_000 };
    const dust: Entry[] = [
      { txid: hashOf("sweep-plan dust 1"), sompi: 150_000, coinbase: false, ageDaa: 100_000 },
      { txid: hashOf("sweep-plan dust 2"), sompi: 150_000, coinbase: false, ageDaa: 100_000 }
    ];
    const cases: Array<{ entries: Entry[]; own?: boolean; code: string }> = [
      { entries: [tiny], code: "INSUFFICIENT_FUNDS_UPSTREAM" },
      { entries: dust, code: "OUTPUT_BELOW_STANDARD_AMOUNT" },
      { entries: [IMMATURE_COINBASE], code: "CONSOLIDATION_IMMATURE_ONLY" },
      { entries: [ORDINARY], own: true, code: "CONSOLIDATION_NOT_REQUIRED" },
      { entries: [], code: "NO_SPENDABLE_UTXOS" }
    ];
    for (const c of cases) {
      const { w, rpc, signer } = await walletOn(c.entries);
      try {
        const to = c.own ? await w.receive() : payee;
        const preview = await settle(w.utxos.sweepPlan({ destinationAddress: to, feeRate: 1n }));
        const sweep = await settle(w.sweep({ to, feeRate: 1n }));
        expect(preview.error?.code, `${c.code}: ${String(preview.error?.message)}`).toBe(c.code);
        expect(sweep.error?.code, `${c.code}: ${String(sweep.error?.message)}`).toBe(c.code);
        if (c.code === "INSUFFICIENT_FUNDS_UPSTREAM") {
          expect(preview.error.message).toBe(sweep.error.message);
          expect(preview.error.metadata).toEqual({ totalSompi: "200000", feeSompi: String(ONE_UTXO_FEE) });
        }
        expect(signer.plans).toHaveLength(0);
      } finally {
        await rpc.close();
      }
    }
  });

  it("SP-7: frozen UTXOs are left out, as sweep() leaves them out; includeFrozen previews them and warns that sweep() never spends them", async () => {
    const { w, rpc, signer } = await walletOn([ORDINARY, ORDINARY_2]);
    try {
      await w.utxos.freeze(`${ORDINARY_2.txid}:0`, "kept");
      const preview = await w.utxos.sweepPlan({ destinationAddress: payee, feeRate: 1n });
      const withFrozen = await w.utxos.sweepPlan({ destinationAddress: payee, feeRate: 1n, includeFrozen: true });
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_PLAN_SIGNER_ASKED");
      expectSameAsSigned(preview, signer.plans[0]);
      expect(preview.inputs.map((u) => u.transactionId)).toEqual([ORDINARY.txid]);
      expect(preview.estimatedFee).toBe(ONE_UTXO_FEE);
      expect(withFrozen.inputs.map((u) => u.transactionId).sort()).toEqual([ORDINARY.txid, ORDINARY_2.txid].sort());
      expect(withFrozen.estimatedFee).toBe(TWO_UTXO_FEE);
      expect(withFrozen.warnings.join("\n")).toMatch(/1 frozen UTXO\(s\) included: wallet\.sweep\(\) never spends frozen UTXOs/);
    } finally {
      await rpc.close();
    }
  });

  it("SP-8: the wallet's fee limit refuses the preview as it refuses the sweep (FEE_EXCEEDS_MAX), before any signer", async () => {
    const { w, rpc, signer } = await walletOn([ORDINARY], { maxFeeSompi: 100_000n });
    try {
      const preview = await settle(w.utxos.sweepPlan({ destinationAddress: payee, feeRate: 1n }));
      const sweep = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(preview.error?.code, String(preview.error?.message)).toBe("FEE_EXCEEDS_MAX");
      expect(String(preview.error?.message)).toMatch(/^Refusing to plan: the transaction pays a fee of 203600 sompi, above the limit of 100000 sompi/);
      expect(sweep.error?.code, String(sweep.error?.message)).toBe("FEE_EXCEEDS_MAX");
      expect(signer.plans).toHaveLength(0);
    } finally {
      await rpc.close();
    }
  });

  it("SP-9: no declared network → WALLET_NETWORK_UNDECLARED, as for sweep()", async () => {
    const { w, rpc, signer } = await walletOn([ORDINARY], { networkId: undefined });
    try {
      const preview = await settle(w.utxos.sweepPlan({ destinationAddress: payee, feeRate: 1n }));
      const sweep = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(preview.error?.code, String(preview.error?.message)).toBe("WALLET_NETWORK_UNDECLARED");
      expect(sweep.error?.code, String(sweep.error?.message)).toBe("WALLET_NETWORK_UNDECLARED");
      expect(signer.plans).toHaveLength(0);
    } finally {
      await rpc.close();
    }
  });
});
