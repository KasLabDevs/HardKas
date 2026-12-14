import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ApproxGhostdagEngine,
  DEFAULT_K,
  CONSENSUS_GHOSTDAG_K,
  GhostdagStore,
  genesisGhostdagData,
  calcDaaScore,
  calcPastMedianTime,
  SIMNET_BLOCK_BITS,
  KaspaSimulatorNode,
  SIMNET_GENESIS_TIMESTAMP_MS,
  type GhostdagData
} from "../src/index.js";
import { TIMELOCK_VECTORS, simTimelockVerdicts, simReorgOutcome } from "./helpers/dag-parity.js";

/*
 * Hermetic parity with a real rusty-kaspad v2.1.0 (isolated simnet, 10 BPS): the fixture holds a recorded 610-block DAG
 * with many parallel blocks (hashes, parents and the node's own GHOSTDAG data, DAA scores, timestamps, virtual DAA and
 * past median time), the node's verdicts on 15 timelock boundary vectors and the node's outcome of a double-spend reorg.
 * Recorded by .tmp/dag-parity (exp1, exp2-timelocks, exp3-reorg); the live versions are dag-parity.simnet.test.ts.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
interface FixtureBlock { h: string; p: number[]; sp: number; bs: number; bw: number; daa: number; t: number; blues: number[]; reds: number[] }
const fixture = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "rusty-kaspad-v2.1.0-simnet-dag-parity.json"), "utf8")) as {
  dag: { genesis: { h: string; timestamp: number; daa: number; bits: number }; bits: number; blocks: FixtureBlock[]; virtual: { daa: number; pastMedianTime: number; sink: number } };
  timelocks: { vectors: Array<{ tag: string; kind: string; offset: number; node: "ACCEPT" | "REJECT" }> };
  reorg: { afterMerge: { acceptedFromFork: Record<"tx1" | "tx2" | "tx3", boolean>; addedChainBlocks: number; mergeBlock: { blues: number; reds: number }; oldSinkAIsChainBlock: boolean; recipientsFunded: Record<"tx1" | "tx2" | "tx3", boolean> } };
};
const { dag } = fixture;
const hashes = [dag.genesis.h, ...dag.blocks.map((b) => b.h)];
const H = (i: number) => hashes[i]!;

/** The node's DAG replayed through the engine and window.ts with the node's own hashes and timestamps. */
function replay(k: number) {
  const engine = new ApproxGhostdagEngine(k, dag.genesis.h);
  const store = new GhostdagStore();
  store.insert(dag.genesis.h, genesisGhostdagData(dag.genesis.h), []);
  const daa = new Map<string, bigint>([[dag.genesis.h, BigInt(dag.genesis.daa)]]);
  const ts = new Map<string, number>([[dag.genesis.h, dag.genesis.timestamp]]);
  const view = { genesisHash: dag.genesis.h, ghostdag: (h: string) => store.getData(h), daaScore: (h: string) => daa.get(h)!, timestampMs: (h: string) => ts.get(h)! };
  const out: Array<{ b: FixtureBlock; gd: GhostdagData; daa: bigint }> = [];
  for (const b of dag.blocks) {
    const parents = b.p.map(H);
    const gd = engine.ghostdag(parents, store);
    store.insert(b.h, gd, parents);
    ts.set(b.h, dag.genesis.timestamp + b.t);
    const d = calcDaaScore(gd, view);
    daa.set(b.h, d);
    out.push({ b, gd, daa: d });
  }
  const children = new Set(dag.blocks.flatMap((b) => b.p));
  const tips = hashes.filter((_h, i) => !children.has(i));
  const virtual = engine.ghostdag(tips, store);
  return { out, virtual, view };
}

describe("DAG parity with a recorded rusty-kaspad v2.1.0 simnet DAG (hermetic)", () => {
  it("the fixture is the node's simnet DAG at the bits the engine assumes", () => {
    expect(dag.bits).toBe(SIMNET_BLOCK_BITS);
    expect(dag.genesis.timestamp).toBe(SIMNET_GENESIS_TIMESTAMP_MS);
    expect(dag.blocks).toHaveLength(610);
    // a DAG with real parallelism: blocks with several parents and red blocks
    expect(dag.blocks.filter((b) => b.p.length > 1).length).toBeGreaterThan(100);
    expect(dag.blocks.some((b) => b.reds.length > 0)).toBe(true);
  });

  it("the default K is the node's (124 at 10 BPS)", () => {
    expect(DEFAULT_K).toBe(CONSENSUS_GHOSTDAG_K);
    expect(DEFAULT_K).toBe(124);
    expect(new ApproxGhostdagEngine().k).toBe(124);
  });

  it("GHOSTDAG at K=124 matches every block: selected parent, blue score, blue work, blues (order included) and reds", () => {
    const { out } = replay(DEFAULT_K);
    const mismatches = out.filter(({ b, gd }) =>
      gd.selectedParent !== H(b.sp) ||
      gd.blueScore !== b.bs ||
      gd.blueWork !== BigInt(b.bw) ||
      JSON.stringify(gd.mergesetBlues) !== JSON.stringify(b.blues.map(H)) ||
      JSON.stringify([...gd.mergesetReds].sort()) !== JSON.stringify(b.reds.map(H).sort())
    );
    expect(mismatches.map(({ b }) => b.h)).toEqual([]);
    // the node colours some blocks red on this DAG; the engine must find exactly those
    const nodeReds = dag.blocks.flatMap((b) => b.reds.map(H)).sort();
    const simReds = out.flatMap(({ gd }) => [...gd.mergesetReds]).sort();
    expect(nodeReds.length).toBeGreaterThan(0);
    expect(simReds).toEqual(nodeReds);
  });

  it("DAA score matches every block, and the virtual's DAA score, sink and past median time match the node's", () => {
    const { out, virtual, view } = replay(DEFAULT_K);
    expect(out.filter(({ b, daa }) => daa !== BigInt(b.daa)).map(({ b }) => b.h)).toEqual([]);
    // parallel blocks with the same selected parent and mergeset size share a DAA score, as on the node
    expect(new Set(out.map(({ daa }) => daa)).size).toBeLessThan(out.length);
    expect(calcDaaScore(virtual, view)).toBe(BigInt(dag.virtual.daa));
    expect(virtual.selectedParent).toBe(H(dag.virtual.sink));
    expect(calcPastMedianTime(virtual, view)).toBe(dag.genesis.timestamp + dag.virtual.pastMedianTime);
  });

  it("the simulator node, mining the same topology, has the node's DAA scores and blue scores", () => {
    // its block hashes differ from the node's, so only hash-independent fields are compared (selected-parent ties break by hash)
    let i = 0;
    const sim = new KaspaSimulatorNode({ automine: false, clock: () => dag.genesis.timestamp + dag.blocks[Math.min(i, dag.blocks.length - 1)]!.t });
    try {
      const simHash: string[] = [sim.dag.getSink()];
      const mism: number[] = [];
      for (const b of dag.blocks) {
        const block = sim.mine(1, undefined, undefined, b.p.map((p) => simHash[p]!))[0]!;
        i++;
        simHash.push(block.header.hash);
        if (block.header.daaScore !== BigInt(b.daa) || sim.dag.getGhostdagData(block.header.hash)!.blueScore !== b.bs) mism.push(i);
      }
      expect(mism).toEqual([]);
      expect(sim.dag.getVirtualDaaScore()).toBe(BigInt(dag.virtual.daa));
    } finally {
      sim.close();
    }
  });

  it("K stays overridable (a smaller K colours the node's DAG differently)", () => {
    const { out } = replay(18);
    expect(out.some(({ b, gd }) => gd.blueScore !== b.bs)).toBe(true);
  });
});

describe("timelock boundaries on the simulator node match the node's verdicts (hermetic)", () => {
  it("15/15 vectors: tx lock time by DAA score and by time, sequence locks, script CLTV and CSV", async () => {
    expect(fixture.timelocks.vectors.map(({ tag, kind, offset }) => ({ tag, kind, offset }))).toEqual(TIMELOCK_VECTORS);
    expect(await simTimelockVerdicts()).toEqual(Object.fromEntries(fixture.timelocks.vectors.map((v) => [v.tag, v.node])));
  });
});

describe("double-spend reorg on the simulator node matches the node's outcome (hermetic)", () => {
  it("a merged block's independent tx survives, the double spend resolves by chain order, faucet funds stay", async () => {
    const sim = await simReorgOutcome();
    const node = fixture.reorg.afterMerge;
    expect(sim).toEqual({
      acceptedFromFork: node.acceptedFromFork,
      addedChainBlocks: node.addedChainBlocks,
      mergeBlock: node.mergeBlock,
      oldSinkAIsChainBlock: node.oldSinkAIsChainBlock,
      recipientsFunded: node.recipientsFunded,
      faucetFundsKept: true
    });
  });
});