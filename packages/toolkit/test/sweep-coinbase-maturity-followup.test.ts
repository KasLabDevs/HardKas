import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { KaspaJsonRpcClient } from "@hardkas/kaspa-rpc";
import { WalletToolkit } from "../src/index.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// -----------------------------------------------------------------------------
// FOLLOWUP-CHECK 2026-12-02 (3). WalletToolkit.sweep() filtered coinbases itself before planning: without an explicit
// `coinbaseMaturity` it raised COINBASE_MATURITY_UNRESOLVED and swallowed it (with any other error of that read) and went
// on as if it had filtered. The rule is now the planner's alone (HK-10): the network's own coinbase maturity plus a
// 10-DAA margin; nothing mature left → CONSOLIDATION_IMMATURE_ONLY, before any signer is asked. No `coinbaseMaturity` is
// given to these wallets. Loopback fake simnet node (same as covenant-utxo-payment-filter-1c); the real kaspa-wasm
// Generator plans; the signer only records what it is asked and signs nothing; nothing is sent.
// -----------------------------------------------------------------------------

type Entry = { txid: string; sompi: number; coinbase: boolean; ageDaa: number };
const DAA = 50_000_000;
const hashOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const IMMATURE_COINBASE: Entry = { txid: hashOf("sweep-cb immature"), sompi: 500 * 1e8, coinbase: true, ageDaa: 5 };
const MATURE_COINBASE: Entry = { txid: hashOf("sweep-cb mature"), sompi: 500 * 1e8, coinbase: true, ageDaa: 100_000 };
const ORDINARY: Entry = { txid: hashOf("sweep-cb ordinary"), sompi: 50 * 1e8, coinbase: false, ageDaa: 100_000 };
// two ordinary UTXOs in SW-1, so it stays a compound; a single UTXO is the SWEEP-ONE-UTXO block below
const ORDINARY_2: Entry = { txid: hashOf("sweep-cb ordinary 2"), sompi: 30 * 1e8, coinbase: false, ageDaa: 90_000 };
let kaspa: any;
let payee = "";

const state = { entries: [] as Entry[] };
type Node = { port: number; close(): Promise<void> };
async function startNode(): Promise<Node> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.on("listening", () => r()));
  const sink = hashOf("sink");
  const spkHex = (address: string) => {
    const spk = kaspa.payToAddressScript(address);
    return spk.version.toString(16).padStart(4, "0") + (typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex"));
  };
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const text = String(data);
      const id = /"id"\s*:\s*(\d+)/.exec(text)?.[1];
      const method = /"method"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "?";
      let params: any;
      try { params = JSON.parse(text.replace(/"id"\s*:\s*\d+/, '"id":0')).params; } catch { params = undefined; }
      if (!id) return;
      const ok = (result: unknown) => socket.send(`{"id":${id},"method":"${method}","params":${JSON.stringify(result)}}`);
      switch (method) {
        case "getInfo":
          return ok({ p2pId: "sweep-cb", mempoolSize: 0, serverVersion: "2.1.0", isUtxoIndexed: true, isSynced: true, hasNotifyCommand: true, hasMessageId: true });
        case "getServerInfo":
          return ok({ rpcApiVersion: 1, rpcApiRevision: 0, serverVersion: "2.1.0", networkId: "simnet", hasUtxoIndex: true, isSynced: true, virtualDaaScore: DAA });
        case "getBlockDagInfo":
          return ok({ network: "simnet", blockCount: 10, headerCount: 10, tipHashes: [sink], difficulty: 1, pastMedianTime: Date.now(), virtualParentHashes: [sink], pruningPointHash: hashOf("pp"), virtualDaaScore: DAA, sink });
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
  payee = new kaspa.PrivateKey(hashOf("sweep-cb payee")).toKeypair().toAddress("simnet").toString();
  node = await startNode();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sweep-cb-"));
});
afterAll(async () => {
  await node?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

/** A simnet wallet WITHOUT coinbaseMaturity; its signer records the plan it is asked to sign and signs nothing. */
let n = 0;
async function walletOn(entries: Entry[]) {
  state.entries = entries;
  const rpc = new KaspaJsonRpcClient({ url: `http://127.0.0.1:${node.port}`, retry: { maxRetries: 0 } });
  const signer = {
    plans: [] as any[],
    async signTxPlan({ planArtifact }: { planArtifact: any }) {
      signer.plans.push(planArtifact);
      throw Object.assign(new Error("SWEEP_CB_SIGNER_ASKED: the test signer signs nothing"), { code: "SWEEP_CB_SIGNER_ASKED" });
    }
  };
  const w = WalletToolkit.open(`sweep-cb-${++n}`, { storePath: path.join(tmp, `w${n}.json`), networkId: "simnet", rpc, signer });
  await w.create();
  return { w, rpc, signer };
}
const inputsOf = (plan: any): string[] => (plan?.inputs ?? []).map((i: any) => `${i.outpoint.transactionId}:${i.outpoint.index}`);
const settle = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as any }), (error) => ({ value: undefined as T | undefined, error }));

describe("FOLLOWUP-CHECK 2026-12-02 (3) · sweep: coinbase maturity is the planner's, with no coinbaseMaturity given", () => {
  it("SW-1: an immature coinbase is left out; the sweep spends the ordinary UTXOs only", async () => {
    const { w, rpc, signer } = await walletOn([IMMATURE_COINBASE, ORDINARY, ORDINARY_2]);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_CB_SIGNER_ASKED");
      expect(signer.plans).toHaveLength(1);
      expect(inputsOf(signer.plans[0]).sort()).toEqual([`${ORDINARY.txid}:0`, `${ORDINARY_2.txid}:0`].sort());
    } finally {
      await rpc.close();
    }
  });

  it("SW-2: only an immature coinbase → CONSOLIDATION_IMMATURE_ONLY, before the signer is asked (never swallowed)", async () => {
    const { w, rpc, signer } = await walletOn([IMMATURE_COINBASE]);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("CONSOLIDATION_IMMATURE_ONLY");
      expect(signer.plans).toHaveLength(0);
    } finally {
      await rpc.close();
    }
  });

  it("SW-3 (control): a mature coinbase is swept with the ordinary UTXO", async () => {
    const { w, rpc, signer } = await walletOn([MATURE_COINBASE, ORDINARY]);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_CB_SIGNER_ASKED");
      expect(inputsOf(signer.plans[0]).sort()).toEqual([`${MATURE_COINBASE.txid}:0`, `${ORDINARY.txid}:0`].sort());
    } finally {
      await rpc.close();
    }
  });
});

// -----------------------------------------------------------------------------
// SWEEP-ONE-UTXO (2026-12-02). A wallet holding one spendable UTXO was never swept: the planner used the Generator's
// compound mode, a no-op below two UTXOs (UPSTREAM_PLANNER_EMPTY). It is now one output of the UTXO's whole value to the
// destination, the network fee taken from that output (203,600 sompi at the relay minimum: one input, the output and the
// change output the Generator reserves room for). consolidate() leaves a single UTXO to the planner too, and both
// methods refuse with typed errors. Same fake node; the signer signs nothing.
// -----------------------------------------------------------------------------
const ONE_UTXO_FEE = 203_600n;
const outputsOf = (plan: any) => (plan?.outputs ?? []).map((o: any) => ({ address: o.address, amountSompi: BigInt(o.amountSompi) }));

describe("SWEEP-ONE-UTXO · WalletToolkit sweeps and consolidations of one UTXO", () => {
  it("SW1-1: one ordinary UTXO → the signer is asked for one input and one output of its value less the fee", async () => {
    const { w, rpc, signer } = await walletOn([ORDINARY]);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_CB_SIGNER_ASKED");
      expect(signer.plans).toHaveLength(1);
      expect(inputsOf(signer.plans[0])).toEqual([`${ORDINARY.txid}:0`]);
      expect(outputsOf(signer.plans[0])).toEqual([{ address: payee, amountSompi: BigInt(ORDINARY.sompi) - ONE_UTXO_FEE }]);
      expect(signer.plans[0].change).toBeUndefined();
      expect(signer.plans[0].estimatedFeeSompi).toBe(String(ONE_UTXO_FEE));
    } finally {
      await rpc.close();
    }
  });

  it("SW1-2: one ordinary UTXO and an immature coinbase → the coinbase is left out, the ordinary one swept the same way", async () => {
    const { w, rpc, signer } = await walletOn([IMMATURE_COINBASE, ORDINARY]);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_CB_SIGNER_ASKED");
      expect(inputsOf(signer.plans[0])).toEqual([`${ORDINARY.txid}:0`]);
      expect(outputsOf(signer.plans[0])).toEqual([{ address: payee, amountSompi: BigInt(ORDINARY.sompi) - ONE_UTXO_FEE }]);
    } finally {
      await rpc.close();
    }
  });

  it("SW1-3: consolidate() to the wallet itself with one UTXO (the only one, the only mature one, or maxUtxos: 1) → CONSOLIDATION_NOT_REQUIRED, no signer", async () => {
    for (const [entries, opts] of [
      [[ORDINARY], { feeRate: 1n }],
      [[IMMATURE_COINBASE, ORDINARY], { feeRate: 1n }],
      [[ORDINARY, ORDINARY_2], { feeRate: 1n, maxUtxos: 1 }]
    ] as const) {
      const { w, rpc, signer } = await walletOn([...entries]);
      try {
        const r = await settle(w.consolidate({ ...opts }));
        expect(r.error?.code, String(r.error?.message)).toBe("CONSOLIDATION_NOT_REQUIRED");
        expect(signer.plans).toHaveLength(0);
      } finally {
        await rpc.close();
      }
    }
  });

  it("SW1-4: consolidate({ to }) of a wallet holding one UTXO → moved like a sweep (it used to be refused, untyped)", async () => {
    const { w, rpc, signer } = await walletOn([ORDINARY]);
    try {
      const r = await settle(w.consolidate({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("SWEEP_CB_SIGNER_ASKED");
      expect(inputsOf(signer.plans[0])).toEqual([`${ORDINARY.txid}:0`]);
      expect(outputsOf(signer.plans[0])).toEqual([{ address: payee, amountSompi: BigInt(ORDINARY.sompi) - ONE_UTXO_FEE }]);
    } finally {
      await rpc.close();
    }
  });

  it("SW1-5: one UTXO that does not cover its fee → INSUFFICIENT_FUNDS_UPSTREAM, typed, with the fee and the balance; no signer, and the process lives", async () => {
    // 200,000 sompi < 203,600: the Generator itself would end the process here (receiver pays); the planner refuses first
    const tiny: Entry = { txid: hashOf("sweep-one tiny"), sompi: 200_000, coinbase: false, ageDaa: 100_000 };
    const { w, rpc, signer } = await walletOn([tiny]);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("INSUFFICIENT_FUNDS_UPSTREAM");
      expect(String(r.error?.message)).toBe(
        "Insufficient funds to cover sweep fee: the spendable UTXOs hold 200000 sompi and the network fee is 203600 sompi. Nothing was signed or sent."
      );
      expect(r.error?.metadata).toEqual({ totalSompi: "200000", feeSompi: String(ONE_UTXO_FEE) });
      expect(signer.plans).toHaveLength(0);
    } finally {
      await rpc.close();
    }
  });

  it("SW1-6: two UTXOs whose value after the fee is dust → OUTPUT_BELOW_STANDARD_AMOUNT, no signer", async () => {
    const dust = [
      { txid: hashOf("sweep-one dust 1"), sompi: 150_000, coinbase: false, ageDaa: 100_000 },
      { txid: hashOf("sweep-one dust 2"), sompi: 150_000, coinbase: false, ageDaa: 100_000 }
    ];
    const { w, rpc, signer } = await walletOn(dust);
    try {
      const r = await settle(w.sweep({ to: payee, feeRate: 1n }));
      expect(r.error?.code, String(r.error?.message)).toBe("OUTPUT_BELOW_STANDARD_AMOUNT");
      expect(signer.plans).toHaveLength(0);
    } finally {
      await rpc.close();
    }
  });

  it("SW1-7: an empty wallet → NO_SPENDABLE_UTXOS for sweep() and consolidate() (both were untyped)", async () => {
    for (const run of [(w: WalletToolkit) => w.sweep({ to: payee, feeRate: 1n }), (w: WalletToolkit) => w.consolidate({ feeRate: 1n })]) {
      const { w, rpc, signer } = await walletOn([]);
      try {
        const r = await settle(run(w));
        expect(r.error?.code, String(r.error?.message)).toBe("NO_SPENDABLE_UTXOS");
        expect(String(r.error?.message)).toMatch(/^No UTXOs to (sweep|consolidate): kaspasim:/);
        expect(signer.plans).toHaveLength(0);
      } finally {
        await rpc.close();
      }
    }
  });
});
