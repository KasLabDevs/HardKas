import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { KaspaJsonRpcClient } from "@hardkas/kaspa-rpc";
import { TxPlanService, toTxBuilderUtxo } from "@hardkas/tx-builder";
import { WalletToolkit, type ConsolidationPlan } from "../src/index.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// -----------------------------------------------------------------------------
// UTXO-PLANS-REAL-FEE (2026-12-03). `wallet.utxos`' consolidation, merge and split plans were priced with the toolkit's
// placeholder estimate (1000 sompi per input and per output). On a WalletToolkit they are now planned by the wallet's own
// planners (the kaspa-wasm Generator) at the wallet's fee rate, with its refusals and fee limit:
// - consolidate() / plan({ strategy: "consolidation" }) is the plan wallet.consolidate() hands the signer (compared here);
// - mergePlan() is a consolidation of exactly the named UTXOs (compared with wallet.consolidate() over the same UTXOs);
// - splitPlan() is a payment from the named UTXO alone (compared with TxPlanService over that UTXO).
// Loopback fake simnet node (as in sweep-plan-real-fee); the signer records what it is asked and signs nothing; nothing is
// sent.
// -----------------------------------------------------------------------------

type Entry = { txid: string; sompi: number; coinbase: boolean; ageDaa: number };
const DAA = 50_000_000;
const KAS = 100_000_000n;
const hashOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const entry = (name: string, kas: number, extra: Partial<Entry> = {}): Entry => ({ txid: hashOf(`utxo-plans ${name}`), sompi: kas * 1e8, coinbase: false, ageDaa: 100_000, ...extra });
const A = entry("a", 1);
const B = entry("b", 2);
const C = entry("c", 3);
const BIG = entry("big", 50);
const TEN = entry("ten", 10);
const IMMATURE_COINBASE = entry("immature coinbase", 500, { coinbase: true, ageDaa: 5 });
const ONE_INPUT_SPEND_FEE = 203_600n; // one Schnorr P2PK input, a payment and a change output, at the relay minimum (2036 g × 100)
const TWO_UTXO_FEE = 274_200n; // two UTXOs into one output (2742 g × 100)

let kaspa: any;
let payee = "";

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
          return ok({ p2pId: "utxo-plans", mempoolSize: 0, serverVersion: "2.1.0", isUtxoIndexed: true, isSynced: true, hasNotifyCommand: true, hasMessageId: true });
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
  payee = new kaspa.PrivateKey(hashOf("utxo-plans payee")).toKeypair().toAddress("simnet").toString();
  node = await startNode();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hk-utxo-plans-"));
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
      throw Object.assign(new Error("UTXO_PLANS_SIGNER_ASKED: the test signer signs nothing"), { code: "UTXO_PLANS_SIGNER_ASKED" });
    }
  };
  const options: any = { storePath: path.join(tmp, `w${++n}.json`), networkId: "simnet", rpc, signer, ...extra };
  if (options.networkId === undefined) delete options.networkId;
  const w = WalletToolkit.open(`utxo-plans-${n}`, options);
  await w.create();
  return { w, rpc, signer };
}
const settle = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as any }), (error) => ({ value: undefined as T | undefined, error }));
const keysOf = (plan: ConsolidationPlan) => plan.inputs.map((u) => `${u.transactionId}:${u.outputIndex}`);
const sumOf = (plan: ConsolidationPlan) => plan.inputs.reduce((s, u) => s + BigInt(u.amountSompi), 0n);

/** The preview against the plan the wallet handed the signer: the same inputs, outputs and fee. */
function expectSameAsSigned(preview: ConsolidationPlan, signed: any) {
  expect(keysOf(preview)).toEqual((signed?.inputs ?? []).map((i: any) => `${i.outpoint.transactionId}:${i.outpoint.index}`));
  expect(preview.outputs.map((o: any) => ({ address: o.address, amountSompi: BigInt(o.amount) }))).toEqual(
    (signed?.outputs ?? []).map((o: any) => ({ address: o.address, amountSompi: BigInt(o.amountSompi) }))
  );
  expect(String(preview.estimatedFee)).toBe(String(signed.estimatedFeeSompi));
}

/** The preview, then wallet.consolidate() with `consolidateOpts`: the preview never reaches the signer, the spend does once. */
async function previewAndConsolidate(w: WalletToolkit, signer: { plans: any[] }, preview: () => Promise<ConsolidationPlan>, consolidateOpts: Parameters<WalletToolkit["consolidate"]>[0]) {
  const plan = await preview();
  expect(signer.plans).toHaveLength(0);
  const r = await settle(w.consolidate(consolidateOpts));
  expect(r.error?.code, String(r.error?.message)).toBe("UTXO_PLANS_SIGNER_ASKED");
  expect(signer.plans).toHaveLength(1);
  return { plan, signed: signer.plans[0] };
}

/** A payment from `utxo` alone to the wallet, change to the wallet, planned directly by tx-builder (the split's planner). */
async function directPayment(w: WalletToolkit, txid: string, amounts: bigint[], feeRate: bigint) {
  const addr = await w.receive();
  const u = (await w.utxos.list({ includeFrozen: true })).find((x) => x.transactionId === txid)!;
  const service = new TxPlanService({ async getUtxos() { return [toTxBuilderUtxo(u)]; }, async getVirtualDaaScore() { return BigInt(DAA); } });
  const { plan } = await service.planTransactionUpstream({
    fromAddress: addr,
    toAddress: addr,
    amountSompi: amounts[0]!,
    outputs: amounts.map((amountSompi) => ({ address: addr, amountSompi })),
    feeRate,
    networkId: "simnet",
    changeAddress: addr
  });
  return plan;
}

describe("UTXO-PLANS-REAL-FEE · consolidate() is the plan wallet.consolidate() signs", () => {
  it("UP-1: three UTXOs → the smallest first into one output to the wallet, the fee consolidate() pays (it used to say 4,000)", async () => {
    state.feerates = { priority: 1, normal: 1, low: 1 };
    const { w, rpc, signer } = await walletOn([C, A, B]);
    try {
      const viaPlan = await w.utxos.plan({ strategy: "consolidation", feeRate: 1n });
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.consolidate({ feeRate: 1n }), { feeRate: 1n });
      expectSameAsSigned(plan, signed);
      expectSameAsSigned(viaPlan, signed);
      expect(plan.strategy).toBe("consolidation");
      expect(plan.inputs.map((u) => u.transactionId)).toEqual([A.txid, B.txid, C.txid]);
      expect(plan.outputs).toEqual([{ address: await w.receive(), amount: 6n * KAS - plan.estimatedFee }]);
      expect(plan.estimatedFee > TWO_UTXO_FEE).toBe(true);
      expect(plan.estimatedFee).not.toBe(4_000n);
      expect(plan.feeRate).toBe(1n);
      // three one-input spends (one input, two outputs: 203,600 each at the relay minimum) against this one transaction
      expect(plan.estimatedSavings).toBe(3n * ONE_INPUT_SPEND_FEE - plan.estimatedFee);
      expect(plan.warnings).toEqual([]);
    } finally {
      await rpc.close();
    }
  });

  it("UP-2: to and maxUtxos are consolidate()'s: the two smallest to another address, fee 274,200", async () => {
    const { w, rpc, signer } = await walletOn([BIG, B, A, C]);
    try {
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.consolidate({ to: payee, maxUtxos: 2, feeRate: 1n }), { to: payee, maxUtxos: 2, feeRate: 1n });
      expectSameAsSigned(plan, signed);
      expect(plan.inputs.map((u) => u.transactionId)).toEqual([A.txid, B.txid]);
      expect(plan.outputs).toEqual([{ address: payee, amount: 3n * KAS - TWO_UTXO_FEE }]);
      expect(plan.estimatedFee).toBe(TWO_UTXO_FEE);
      expect(plan.estimatedSavings).toBe(2n * ONE_INPUT_SPEND_FEE - TWO_UTXO_FEE);
    } finally {
      await rpc.close();
    }
  });

  it("UP-3: no fee rate given → the node's estimate prices both, and the saving is counted at that rate", async () => {
    state.feerates = { priority: 300, normal: 150, low: 120 };
    const { w, rpc, signer } = await walletOn([A, B]);
    try {
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.consolidate(), {});
      expectSameAsSigned(plan, signed);
      expect(plan.feeRate).toBe(150n);
      expect(plan.estimatedFee).toBe((TWO_UTXO_FEE * 150n) / 100n);
      expect(plan.estimatedSavings).toBe(2n * ((ONE_INPUT_SPEND_FEE * 150n) / 100n) - plan.estimatedFee);
      expect(plan.warnings).toEqual([]);
    } finally {
      state.feerates = { priority: 1, normal: 1, low: 1 };
      await rpc.close();
    }
  });

  it("UP-4: an immature coinbase is left out, as consolidate() leaves it out, and the preview says so", async () => {
    const { w, rpc, signer } = await walletOn([IMMATURE_COINBASE, A, B]);
    try {
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.consolidate({ feeRate: 1n }), { feeRate: 1n });
      expectSameAsSigned(plan, signed);
      expect(plan.inputs.map((u) => u.transactionId)).not.toContain(IMMATURE_COINBASE.txid);
      expect(plan.warnings.join("\n")).toMatch(/1 immature coinbase UTXO\(s\) left out/);
    } finally {
      await rpc.close();
    }
  });

  it("UP-5: refusals are consolidate()'s, before any signer: empty, one UTXO to itself, immature only, dust, fee limit, no network", async () => {
    const dust = [entry("dust 1", 0, { sompi: 150_000 }), entry("dust 2", 0, { sompi: 150_000 })];
    const cases: Array<{ entries: Entry[]; extra?: Record<string, unknown>; code: string }> = [
      { entries: [], code: "NO_SPENDABLE_UTXOS" },
      { entries: [A], code: "CONSOLIDATION_NOT_REQUIRED" },
      { entries: [IMMATURE_COINBASE], code: "CONSOLIDATION_IMMATURE_ONLY" },
      { entries: dust, code: "OUTPUT_BELOW_STANDARD_AMOUNT" },
      { entries: [A, B], extra: { maxFeeSompi: 100_000n }, code: "FEE_EXCEEDS_MAX" },
      { entries: [A, B], extra: { networkId: undefined }, code: "WALLET_NETWORK_UNDECLARED" }
    ];
    for (const c of cases) {
      const { w, rpc, signer } = await walletOn(c.entries, c.extra);
      try {
        const preview = await settle(w.utxos.consolidate({ feeRate: 1n }));
        const spend = await settle(w.consolidate({ feeRate: 1n }));
        expect(preview.error?.code, `${c.code}: ${String(preview.error?.message)}`).toBe(c.code);
        expect(spend.error?.code, `${c.code}: ${String(spend.error?.message)}`).toBe(c.code);
        if (c.code === "FEE_EXCEEDS_MAX") expect(String(preview.error.message)).toMatch(/^Refusing to plan: the transaction pays a fee of 274200 sompi, above the limit of 100000 sompi/);
        expect(signer.plans).toHaveLength(0);
      } finally {
        await rpc.close();
      }
    }
  });

  it("UP-6: 100 UTXOs: without maxUtxos both take the 70 smallest, one transaction (with the old default, 100, both refused); maxUtxos: 100 is refused", async () => {
    // whole sompi (1 KAS + i × 0.01 KAS): a fractional amount would not be a valid UTXO
    const many = Array.from({ length: 100 }, (_, i) => entry(`many ${i}`, 0, { sompi: 100_000_000 + i * 1_000_000 }));
    const { w, rpc, signer } = await walletOn(many);
    try {
      // 100 inputs are more than one standard transaction holds: both refuse, before any signer
      const preview = await settle(w.utxos.consolidate({ maxUtxos: 100, feeRate: 1n }));
      const spend = await settle(w.consolidate({ maxUtxos: 100, feeRate: 1n }));
      expect(preview.error?.code, String(preview.error?.message)).toBe("MULTI_TRANSACTION_PLAN_REQUIRED");
      expect(spend.error?.code, String(spend.error?.message)).toBe("MULTI_TRANSACTION_PLAN_REQUIRED");
      expect(signer.plans).toHaveLength(0);
      // the default (CONSOLIDATE-DEFAULT-MAX-UTXOS): the 70 smallest, one transaction, the plan consolidate() signs
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.consolidate({ feeRate: 1n }), { feeRate: 1n });
      expectSameAsSigned(plan, signed);
      expect(plan.inputs).toHaveLength(70);
      expect(plan.inputs.map((u) => u.transactionId).sort()).toEqual(many.slice(0, 70).map((e) => e.txid).sort());
      // 70 Schnorr P2PK inputs into one output: 78,766 grams at the relay minimum, within the 0.1 KAS default fee limit
      expect(plan.estimatedFee).toBe(7_876_600n);
    } finally {
      await rpc.close();
    }
  });

  it("UP-6b: the default 70 against the default fee limit (0.1 KAS): refused at 127 sompi/gram (FEE_EXCEEDS_MAX), planned at 126, preview and spend alike", async () => {
    const many = Array.from({ length: 100 }, (_, i) => entry(`many ${i}`, 0, { sompi: 100_000_000 + i * 1_000_000 }));
    const { w, rpc, signer } = await walletOn(many);
    try {
      // 127 × 78,766 grams = 10,003,282 sompi, above the wallet's default limit of 10,000,000: both refuse, before any signer
      const preview = await settle(w.utxos.consolidate({ feeRate: 127n }));
      const spend = await settle(w.consolidate({ feeRate: 127n }));
      expect(preview.error?.code, String(preview.error?.message)).toBe("FEE_EXCEEDS_MAX");
      expect(spend.error?.code, String(spend.error?.message)).toBe("FEE_EXCEEDS_MAX");
      expect(String(preview.error.message)).toMatch(/^Refusing to plan: the transaction pays a fee of 10003282 sompi, above the limit of 10000000 sompi/);
      expect(signer.plans).toHaveLength(0);
      // 126 × 78,766 = 9,924,516 sompi: inside the limit, the same 70 inputs
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.consolidate({ feeRate: 126n }), { feeRate: 126n });
      expectSameAsSigned(plan, signed);
      expect(plan.inputs).toHaveLength(70);
      expect(plan.feeRate).toBe(126n);
      expect(plan.estimatedFee).toBe(126n * 78_766n);
    } finally {
      await rpc.close();
    }
  });
});

describe("UTXO-PLANS-REAL-FEE · mergePlan() is a consolidation of exactly the named UTXOs", () => {
  it("UP-7: the two named UTXOs → one output to the wallet, fee 274,200 (it used to say 3,000), as consolidate() over the same two", async () => {
    const { w, rpc, signer } = await walletOn([BIG, B, A]);
    try {
      // A and B are the two smallest: wallet.consolidate({ maxUtxos: 2 }) spends exactly them
      const { plan, signed } = await previewAndConsolidate(w, signer, () => w.utxos.mergePlan({ utxoIds: [A.txid, `${B.txid}:0`], feeRate: 1n }), { maxUtxos: 2, feeRate: 1n });
      expectSameAsSigned(plan, signed);
      expect(plan.strategy).toBe("merge");
      expect(plan.estimatedFee).toBe(TWO_UTXO_FEE);
      expect(plan.outputs).toEqual([{ address: await w.receive(), amount: 3n * KAS - TWO_UTXO_FEE }]);
      expect(plan.feeRate).toBe(1n);
      expect(plan.estimatedSavings).toBe(2n * ONE_INPUT_SPEND_FEE - TWO_UTXO_FEE);
      expect(plan.warnings).toEqual([]);
    } finally {
      await rpc.close();
    }
  });

  it("UP-8: refusals, before any planning or any signer: dust, an immature coinbase that leaves one UTXO, the fee limit, a UTXO named twice, no network", async () => {
    const dust = [entry("merge dust 1", 0, { sompi: 150_000 }), entry("merge dust 2", 0, { sompi: 150_000 })];
    const cases: Array<{ entries: Entry[]; ids: string[]; extra?: Record<string, unknown>; code?: string; message?: RegExp }> = [
      { entries: dust, ids: dust.map((d) => d.txid), code: "OUTPUT_BELOW_STANDARD_AMOUNT" },
      // the coinbase is left out as immature: one UTXO to the address that holds it is nothing to merge
      { entries: [IMMATURE_COINBASE, A], ids: [IMMATURE_COINBASE.txid, A.txid], code: "CONSOLIDATION_NOT_REQUIRED" },
      { entries: [A, B], ids: [A.txid, B.txid], extra: { maxFeeSompi: 100_000n }, code: "FEE_EXCEEDS_MAX" },
      { entries: [A, B], ids: [A.txid, `${A.txid}:0`], message: /is named more than once/ },
      { entries: [A, B], ids: [A.txid, B.txid], extra: { networkId: undefined }, code: "WALLET_NETWORK_UNDECLARED" }
    ];
    for (const c of cases) {
      const { w, rpc, signer } = await walletOn(c.entries, c.extra);
      try {
        const r = await settle(w.utxos.mergePlan({ utxoIds: c.ids, feeRate: 1n }));
        if (c.code) expect(r.error?.code, `${c.code}: ${String(r.error?.message)}`).toBe(c.code);
        if (c.message) expect(String(r.error?.message)).toMatch(c.message);
        expect(signer.plans).toHaveLength(0);
      } finally {
        await rpc.close();
      }
    }
  });

  it("UP-9: a frozen UTXO is refused unless includeFrozen, which plans it and says so", async () => {
    const { w, rpc } = await walletOn([A, B]);
    try {
      await w.utxos.freeze(`${B.txid}:0`, "kept");
      await expect(w.utxos.mergePlan({ utxoIds: [A.txid, `${B.txid}:0`], feeRate: 1n })).rejects.toThrow(/frozen/);
      const plan = await w.utxos.mergePlan({ utxoIds: [A.txid, `${B.txid}:0`], feeRate: 1n, includeFrozen: true });
      expect(plan.estimatedFee).toBe(TWO_UTXO_FEE);
      expect(plan.warnings).toEqual(["1 frozen UTXO(s) included (includeFrozen)."]);
    } finally {
      await rpc.close();
    }
  });
});

describe("UTXO-PLANS-REAL-FEE · splitPlan() is a payment from the named UTXO alone", () => {
  it("UP-10: outputs → those amounts and the change, all to the wallet, from that UTXO only, at the Generator's fee (it used to say 4,000)", async () => {
    const { w, rpc, signer } = await walletOn([BIG, TEN]);
    try {
      const addr = await w.receive();
      const plan = await w.utxos.splitPlan({ utxoId: TEN.txid, outputs: [{ amountSompi: 3n * KAS }, { amountSompi: 2n * KAS }], feeRate: 1n });
      const direct = await directPayment(w, TEN.txid, [3n * KAS, 2n * KAS], 1n);
      expect(plan.strategy).toBe("split");
      expect(plan.inputs.map((u) => u.transactionId)).toEqual([TEN.txid]);
      expect(String(plan.estimatedFee)).toBe(String(direct.estimatedFeeSompi));
      expect(plan.estimatedFee).not.toBe(4_000n);
      expect(plan.outputs).toEqual([
        { address: addr, amount: 3n * KAS },
        { address: addr, amount: 2n * KAS },
        { address: addr, amount: BigInt(direct.change!.amountSompi) }
      ]);
      expect(plan.outputs.reduce((s: bigint, o: any) => s + o.amount, 0n) + plan.estimatedFee).toBe(sumOf(plan));
      expect(plan.feeRate).toBe(1n);
      expect(plan.estimatedSavings).toBe(0n);
      expect(plan.warnings).toEqual([]);
      expect(signer.plans).toHaveLength(0);
    } finally {
      await rpc.close();
    }
  });

  it("UP-11: intoCount → that many parts of the value less the Generator's fee; the last part is the change", async () => {
    const { w, rpc } = await walletOn([TEN]);
    try {
      const addr = await w.receive();
      const plan = await w.utxos.splitPlan({ utxoId: `${TEN.txid}:0`, intoCount: 4, feeRate: 1n });
      expect(plan.outputs).toHaveLength(4);
      expect(plan.outputs.every((o: any) => o.address === addr)).toBe(true);
      const [first, second, third, last] = plan.outputs.map((o: any) => o.amount as bigint);
      expect(second).toBe(first);
      expect(third).toBe(first);
      expect(last! - first! >= 0n && last! - first! < 4n).toBe(true);
      expect(first! + second! + third! + last! + plan.estimatedFee).toBe(10n * KAS);
      const direct = await directPayment(w, TEN.txid, [first!, second!, third!], 1n);
      expect(String(plan.estimatedFee)).toBe(String(direct.estimatedFeeSompi));
      expect(String(last)).toBe(String(direct.change!.amountSompi));
      expect(plan.estimatedFee).not.toBe(5_000n);
    } finally {
      await rpc.close();
    }
  });

  it("UP-12: refusals: more than the UTXO holds, parts too small, an immature coinbase, the fee limit, no network, bad shapes", async () => {
    const small = entry("split small", 0, { sompi: 2_000_000 });
    const cases: Array<{ entries: Entry[]; opts: any; extra?: Record<string, unknown>; code?: string; message?: RegExp }> = [
      { entries: [TEN], opts: { utxoId: TEN.txid, outputs: [{ amountSompi: 9n * KAS }, { amountSompi: 2n * KAS }] }, code: "INSUFFICIENT_FUNDS_UPSTREAM" },
      { entries: [small], opts: { utxoId: small.txid, intoCount: 10 } },
      { entries: [IMMATURE_COINBASE], opts: { utxoId: IMMATURE_COINBASE.txid, intoCount: 2 }, code: "NO_SPENDABLE_UTXOS", message: /coinbase output that is not provably mature yet/ },
      { entries: [TEN], opts: { utxoId: TEN.txid, intoCount: 2 }, extra: { maxFeeSompi: 100_000n }, code: "FEE_EXCEEDS_MAX" },
      { entries: [TEN], opts: { utxoId: TEN.txid, intoCount: 2 }, extra: { networkId: undefined }, code: "WALLET_NETWORK_UNDECLARED" },
      { entries: [TEN], opts: { utxoId: TEN.txid, intoCount: 1 }, message: /intoCount >= 2/ },
      { entries: [TEN], opts: { utxoId: TEN.txid, intoCount: 2.5 }, message: /whole number for intoCount/ },
      { entries: [TEN], opts: { utxoId: TEN.txid, outputs: [{ amountSompi: 0n }, { amountSompi: 1n }] }, message: /positive bigint/ },
      { entries: [TEN], opts: { utxoId: TEN.txid }, message: /exactly one of/ }
    ];
    for (const c of cases) {
      const { w, rpc, signer } = await walletOn(c.entries, c.extra);
      try {
        const r = await settle(w.utxos.splitPlan({ ...c.opts, feeRate: 1n }));
        expect(r.error, `${JSON.stringify(c.opts, (_k, v) => (typeof v === "bigint" ? String(v) : v))}`).toBeDefined();
        if (c.code) expect(r.error?.code, `${c.code}: ${String(r.error?.message)}`).toBe(c.code);
        else if (!c.message) expect(["OUTPUT_BELOW_STANDARD_AMOUNT", "CHANGE_BELOW_STANDARD_OUTPUT", "INSUFFICIENT_FUNDS_UPSTREAM"]).toContain(r.error?.code);
        if (c.message) expect(String(r.error?.message)).toMatch(c.message);
        expect(signer.plans).toHaveLength(0);
      } finally {
        await rpc.close();
      }
    }
  });
});

describe("UTXO-PLANS-REAL-FEE · the rate", () => {
  it("UP-13: merge and split take the node's estimate when no rate is given; without one, the relay minimum and a warning", async () => {
    state.feerates = { priority: 300, normal: 150, low: 120 };
    try {
      const { w, rpc } = await walletOn([A, B, TEN]);
      try {
        const merge = await w.utxos.mergePlan({ utxoIds: [A.txid, B.txid] });
        expect(merge.feeRate).toBe(150n);
        expect(merge.estimatedFee).toBe((TWO_UTXO_FEE * 150n) / 100n);
        const fast = await w.utxos.splitPlan({ utxoId: TEN.txid, intoCount: 2, priority: "fast" });
        expect(fast.feeRate).toBe(300n);
        expect(fast.warnings).toEqual([]);
      } finally {
        await rpc.close();
      }
      state.feerates = undefined;
      const { w: w2, rpc: rpc2 } = await walletOn([A, B, TEN]);
      try {
        const merge = await w2.utxos.mergePlan({ utxoIds: [A.txid, B.txid] });
        expect(merge.feeRate).toBe(100n);
        expect(merge.estimatedFee).toBe(TWO_UTXO_FEE);
        expect(merge.warnings).toEqual(["No fee estimate from the node: planned at the relay minimum (100 sompi/gram)."]);
        const consolidation = await w2.utxos.consolidate();
        expect(consolidation.warnings).toEqual(["No fee estimate from the node: planned at the relay minimum (100 sompi/gram); wallet.consolidate() asks the node again."]);
      } finally {
        await rpc2.close();
      }
    } finally {
      state.feerates = { priority: 1, normal: 1, low: 1 };
    }
  });
});
