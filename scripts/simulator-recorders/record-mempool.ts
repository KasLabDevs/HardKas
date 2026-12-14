// Scratch recorder: runs the mempool scenario on an isolated rusty-kaspad v2.1.0 node and writes the hermetic fixture.
// npx vitest run --config scripts/simulator-recorders/vitest.record.config.ts
import { it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { FIXTURES } from "./paths";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { startKaspadNode } from "../../packages/simulator/test/helpers/kaspad-node";
import { runMempoolScenario, minerAddress, type MempoolTarget } from "../../packages/simulator/test/helpers/mempool-scenario";

(globalThis as any).WebSocket = WebSocket;
const k: any = loadManagedKaspaWasmSync();
const lc = (s: unknown) => String(s).toLowerCase();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function wasmTransaction(tx: any): any {
  const t = new k.Transaction({
    version: tx.version,
    inputs: tx.inputs.map((i: any) => ({ previousOutpoint: i.previousOutpoint, signatureScript: i.signatureScript, sequence: BigInt(i.sequence ?? 0), sigOpCount: Number(i.sigOpCount ?? 1) })),
    outputs: tx.outputs.map((o: any) => ({ value: BigInt(o.amount), scriptPublicKey: new k.ScriptPublicKey(Number(o.scriptPublicKey.version ?? 0), o.scriptPublicKey.scriptPublicKey) })),
    lockTime: BigInt(tx.lockTime ?? 0),
    subnetworkId: tx.subnetworkId,
    gas: 0n,
    payload: tx.payload ?? ""
  });
  t.storageMass = BigInt(tx.mass ?? 0);
  t.finalize();
  return t;
}
const nodeError = (e: any) => new Error(String(e?.message ?? e).replace(/^RPC Server \(remote error\) -> /, ""));

async function nodeTarget(unsafeRpc: boolean, label: string): Promise<MempoolTarget> {
  const n = await startKaspadNode(k, { label, unsafeRpc, borsh: true });
  return {
    name: "node",
    async submit(tx, allowOrphan) {
      try {
        return String((await n.rpc.submitTransaction({ transaction: wasmTransaction(tx), allowOrphan })).transactionId);
      } catch (e) {
        throw nodeError(e);
      }
    },
    async replace(tx) {
      try {
        const r = await n.rpc.submitTransactionReplacement({ transaction: wasmTransaction(tx) });
        return { id: String(r.transactionId), replaced: lc(r.replacedTransaction?.id ?? "") };
      } catch (e) {
        throw nodeError(e);
      }
    },
    async entries() {
      const r = await n.rpc.getMempoolEntries({ includeOrphanPool: true, filterTransactionPool: false });
      return (r.mempoolEntries ?? []).map((e: any) => ({ id: lc(e.transaction?.verboseData?.transactionId ?? ""), fee: String(e.fee), isOrphan: Boolean(e.is_orphan) }));
    },
    async fee() {
      await wait(1100);
      return (await n.rpc.getFeeEstimate({})).estimate;
    },
    async feeX() {
      await wait(1100);
      return await n.rpc.getFeeEstimateExperimental({ verbose: true });
    },
    async template() {
      const t = await n.rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" });
      return (t.block.transactions ?? []).slice(1).map((x: any) => x.inputs.map((i: any) => `${lc(i.previousOutpoint.transactionId)}:${i.previousOutpoint.index}`));
    },
    async mine(count) {
      for (let i = 0; i < count; i++) {
        const t = await n.rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" });
        const r = await n.rpc.submitBlock({ block: t.block, allowNonDAABlocks: false });
        if (!JSON.stringify(r).toLowerCase().includes("success")) throw new Error(JSON.stringify(r));
      }
      await wait(300);
    },
    async utxos() {
      return ((await n.rpc.getUtxosByAddresses({ addresses: [minerAddress()] })).entries ?? []).map((e: any) => {
        const x = e.entry ?? e;
        return {
          txid: lc(x.outpoint?.transactionId ?? e.outpoint?.transactionId),
          index: Number(x.outpoint?.index ?? e.outpoint?.index),
          amount: BigInt(x.amount ?? e.amount),
          script: lc(x.scriptPublicKey?.script ?? e.scriptPublicKey?.script),
          blockDaaScore: BigInt(x.blockDaaScore ?? e.blockDaaScore),
          isCoinbase: Boolean(x.isCoinbase ?? e.isCoinbase)
        };
      });
    },
    async daa() {
      return BigInt((await n.rpc.getBlockDagInfo()).virtualDaaScore);
    },
    close: () => n.stop()
  };
}

it("records the node's mempool log", async () => {
  const node = await nodeTarget(true, "rec-mempool");
  try {
    const log = await runMempoolScenario(node, () => nodeTarget(false, "rec-mempool-safe"));
    const out = {
      source: "rusty-kaspad v2.1.0 simnet (kaspanet/rusty-kaspad:v2.1.0, --unsaferpc, Borsh RPC), isolated container; last vector on a default node",
      scenario: "packages/simulator/test/helpers/mempool-scenario.ts",
      log
    };
    fs.writeFileSync(
      path.join(FIXTURES, "rusty-kaspad-v2.1.0-simnet-mempool.json"),
      JSON.stringify(out, null, 1) + "\n"
    );
  } finally {
    await node.close();
  }
}, 600_000);
