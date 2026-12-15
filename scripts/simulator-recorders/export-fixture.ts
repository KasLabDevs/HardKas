// Exports a compact, hermetic fixture of the recorded rusty-kaspad v2.1.0 simnet data (exp1 DAG, exp2 timelock verdicts,
// exp3 reorg verdicts) for packages/simulator/test/dag-parity-node-fixture.test.ts.
import fs from "node:fs";
import path from "node:path";
import { OUT, FIXTURES } from "./paths";
import type { RealBlock } from "./common";

const dag = JSON.parse(fs.readFileSync(path.join(OUT, "exp1-dag.json"), "utf8")) as { genesis: string; info: any; blocks: RealBlock[] };
const tl = JSON.parse(fs.readFileSync(path.join(OUT, "exp2-timelocks.json"), "utf8"));
const rg = JSON.parse(fs.readFileSync(path.join(OUT, "exp3-reorg.json"), "utf8"));
const idx = new Map(dag.blocks.map((b, i) => [b.hash, i]));
if (dag.blocks[0]!.hash !== dag.genesis) throw new Error("genesis must be first");
const t0 = Number(dag.blocks[0]!.timestamp);
const blocks = dag.blocks.slice(1).map((b) => ({
  h: b.hash,
  p: b.parents.map((x) => idx.get(x)!),
  sp: idx.get(b.selectedParent)!,
  bs: Number(b.blueScore),
  bw: Number(BigInt("0x" + b.blueWork)),
  daa: Number(b.daaScore),
  t: Number(b.timestamp) - t0,
  blues: b.mergeSetBlues.map((x) => idx.get(x)!),
  reds: b.mergeSetReds.map((x) => idx.get(x)!)
}));
const rel: Record<string, [string, number]> = {
  "LD-1": ["lockTimeDaa", -1], LD0: ["lockTimeDaa", 0], "LD+1": ["lockTimeDaa", 1],
  "LT-1": ["lockTimeTime", -1], LT0: ["lockTimeTime", 0], "LT+1": ["lockTimeTime", 1],
  "SQ-1": ["sequenceAge", -1], SQ0: ["sequenceAge", 0], "SQ+1": ["sequenceAge", 1],
  SCLTV999: ["scriptCltvOperandVsTxLockTime1000", -1], SCLTV1000: ["scriptCltvOperandVsTxLockTime1000", 0], SCLTV1001: ["scriptCltvOperandVsTxLockTime1000", 1],
  SCSV2: ["scriptCsvOperandVsSequence3", -1], SCSV3: ["scriptCsvOperandVsSequence3", 0], SCSV4: ["scriptCsvOperandVsSequence3", 1]
};
const fixture = {
  source: "rusty-kaspad v2.1.0, isolated simnet (10 BPS, K = 124), recorded 2026-12-02/03 by exp1-collect, exp2-timelocks and exp3-reorg (scripts/simulator-recorders)",
  dag: {
    note: "index 0 is the genesis; p/sp/blues/reds are block indexes; t is ms after the genesis timestamp; bw is blue work",
    genesis: { h: dag.genesis, timestamp: t0, daa: Number(dag.blocks[0]!.daaScore), bits: dag.blocks[0]!.bits },
    bits: dag.blocks[1]!.bits,
    blocks,
    virtual: { daa: Number(dag.info.virtualDaaScore), pastMedianTime: Number(dag.info.pastMedianTime) - t0, sink: idx.get(dag.info.sink)! }
  },
  timelocks: {
    note: "the node's verdict for each boundary vector, relative to its own virtual DAA score D, past median time P and the funding UTXO's age (D - its DAA score)",
    nodeState: { virtualDaa: Number(tl.nodeState.virtualDaa), blocksMined: tl.nodeState.blocksMinedOnNode, fundingUtxoDaa: Number(tl.nodeState.fundingUtxoBlockDaa) },
    vectors: tl.rows.map((r: any) => ({ tag: r.tag, kind: rel[r.tag]![0], offset: rel[r.tag]![1], node: r.node, nodeMessage: String(r.nodeMsg).replace(/^.*?Rejected transaction [0-9a-f]+: /, "").slice(0, 80) }))
  },
  reorg: {
    note: "exp3: common prefix of 1100 blocks; branch A (3 blocks) holds tx1 (spends U1) and tx3 (independent); branch B (8 blocks) holds tx2 (double-spends U1); then one block merges both tips",
    branchA: { blocks: 3, txs: ["tx1", "tx3"] },
    branchB: { blocks: 8, txs: ["tx2"] },
    afterMerge: { acceptedFromFork: { tx1: rg.node.afterMerge.acceptanceFromFork.tx1, tx2: rg.node.afterMerge.acceptanceFromFork.tx2, tx3: rg.node.afterMerge.acceptanceFromFork.tx3 }, addedChainBlocks: rg.node.afterMerge.acceptanceFromFork.addedChainBlocks, removedChainBlocks: rg.node.afterMerge.acceptanceFromFork.removedChainBlocks, mergeBlock: rg.node.afterMerge.mergeBlock, oldSinkAIsChainBlock: rg.node.afterMerge.oldSinkA_isChainBlock, recipientsFunded: { tx1: rg.node.afterMerge.A.X !== "0", tx2: rg.node.afterMerge.A.Y !== "0", tx3: rg.node.afterMerge.A.Z !== "0" } }
  }
};
const dest = path.join(FIXTURES, "rusty-kaspad-v2.1.0-simnet-dag-parity.json");
fs.writeFileSync(dest, JSON.stringify(fixture) + "\n");
console.log(dest, fs.statSync(dest).size, "bytes", blocks.length, "blocks");
