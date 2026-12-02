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
// two ordinary UTXOs: the Generator plans no sweep of a single UTXO (UPSTREAM_PLANNER_EMPTY), with or without this fix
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
