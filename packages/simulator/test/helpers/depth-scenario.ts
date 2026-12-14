/*
 * The merge depth / finality scenario (depth-finality-node-fixture.test.ts, hermetic, on a recorded node DAG;
 * depth-finality.simnet.test.ts, live). Two isolated rusty-kaspad v2.1.0 simnet nodes A and B run with small consensus
 * parameters (--override-params-file: GHOSTDAG K = 4, merge depth 12, finality depth 40, the rest simnet's):
 *  1. A mines 3 blocks, B receives them (shared prefix P);
 *  2. B mines branch X (5 blocks) on P, A mines 52 blocks on P; X is given to A. Every X block is red for A's chain and
 *     outside the future of its merge depth root: A's virtual drops X from its parents (remove_bounded_merge_breaking_parents);
 *  3. a block built from A's template with X's tip added as a parent (blue score and work unchanged, DAA score + 5) is
 *     refused by A (check_bounded_merge_depth: "block is violating bounded merge depth");
 *  4. B mines branch Y (55 blocks) on X, more blue work than A's chain, and gives it to A: Y forks below A's finality
 *     point, so A keeps its sink (sink_search_algorithm skips finality violations) and its virtual parents;
 *  5. A mines 2 more blocks (their parents leave B's branch out).
 * The record holds A's blocks in arrival order (with their transactions), A's state at both checkpoints, every block's
 * GHOSTDAG view and chain membership, and the refused block's parents and the node's answer.
 */
import { rpcTxToSim, type ReplayBlock } from "./node-replay.js";
import { startKaspadNode, type KaspadNode } from "./kaspad-node.js";
import { minerAddress } from "./mempool-scenario.js";
import { DagChain, GENESIS_HASH, UtxoLedger } from "../../src/index.js";
import { execFileSync } from "node:child_process";

export const DEPTH_PARAMS = { k: 4, mergeDepth: 12, finalityDepth: 40 } as const;
/** --override-params-file: simnet's 10 BPS blockrate (bps.rs) with K, merge depth and finality depth made small. */
export const DEPTH_OVERRIDE_PARAMS = {
  blockrate: {
    target_time_per_block: 100,
    ghostdag_k: DEPTH_PARAMS.k,
    past_median_time_sample_rate: 100,
    difficulty_sample_rate: 40,
    max_block_parents: 64,
    mergeset_size_limit: 248,
    merge_depth: DEPTH_PARAMS.mergeDepth,
    finality_depth: DEPTH_PARAMS.finalityDepth,
    pruning_depth: 1_080_000,
    coinbase_maturity: 1000
  }
};

export interface DepthCheckpoint {
  readonly afterBlocks: number;
  readonly sink: string;
  readonly virtualParents: string[];
  readonly virtualDaaScore: string;
}
export interface DepthRecord {
  readonly genesis: string;
  readonly blocks: ReplayBlock[];
  readonly checkpoints: DepthCheckpoint[];
  readonly ghostdag: Record<string, { selectedParent: string; blueScore: number; blues: string[]; reds: string[]; isChainBlock: boolean }>;
  readonly refused: { afterBlocks: number; parents: string[]; answer: string; logLine: boolean };
  readonly branches: { x: string[]; y: string[] };
}

const lc = (s: unknown) => String(s).toLowerCase();
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

async function template(rpc: any): Promise<any> {
  return (await rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" })).block;
}
async function submit(rpc: any, block: any): Promise<string> {
  const r = await rpc.submitBlock({ block, allowNonDAABlocks: true });
  return JSON.stringify(r);
}
async function sink(rpc: any): Promise<string> {
  return lc((await rpc.getBlockDagInfo()).sink);
}
/** Mines one block from the node's template; returns the raw block and its hash (the node's new sink). */
async function mine(rpc: any): Promise<{ block: any; hash: string }> {
  const before = await sink(rpc);
  const block = await template(rpc);
  const answer = await submit(rpc, block);
  if (!answer.toLowerCase().includes("success")) throw new Error(`submitBlock: ${answer}`);
  for (let i = 0; i < 50; i++) {
    const s = await sink(rpc);
    if (s !== before) return { block, hash: s };
    await settle(100);
  }
  throw new Error("the mined block did not become the sink");
}

/** Runs the scenario on two fresh isolated nodes; returns the record. */
export async function runDepthScenario(k: any): Promise<DepthRecord> {
  const nodes: KaspadNode[] = [];
  try {
    const A = await startKaspadNode(k, { label: "depth-a", overrideParams: DEPTH_OVERRIDE_PARAMS });
    nodes.push(A);
    const B = await startKaspadNode(k, { label: "depth-b", overrideParams: DEPTH_OVERRIDE_PARAMS });
    nodes.push(B);
    const arrival: string[] = [];
    const checkpoints: DepthCheckpoint[] = [];
    const checkpoint = async () => {
      await settle(500);
      const info = await A.rpc.getBlockDagInfo();
      checkpoints.push({
        afterBlocks: arrival.length,
        sink: lc(info.sink),
        virtualParents: (info.virtualParentHashes ?? []).map(lc),
        virtualDaaScore: String(info.virtualDaaScore)
      });
    };
    const give = async (to: any, block: any) => {
      const answer = await submit(to, block);
      if (!answer.toLowerCase().includes("success")) throw new Error(`submitBlock (relay): ${answer}`);
    };

    // 1. shared prefix
    for (let i = 0; i < 3; i++) {
      const m = await mine(A.rpc);
      arrival.push(m.hash);
      await give(B.rpc, m.block);
    }
    // 2. branch X on B, 52 blocks on A, X given to A
    const x: Array<{ block: any; hash: string }> = [];
    for (let i = 0; i < 5; i++) x.push(await mine(B.rpc));
    for (let i = 0; i < 52; i++) arrival.push((await mine(A.rpc)).hash);
    for (const m of x) {
      await give(A.rpc, m.block);
      arrival.push(m.hash);
    }
    await checkpoint();

    // 3. A's template with X's tip added as a parent
    const t = await template(A.rpc);
    const xTip = x[x.length - 1]!.hash;
    const parents = [...t.header.parentsByLevel[0].map(lc), xTip];
    t.header.parentsByLevel[0] = parents;
    t.header.daaScore = BigInt(t.header.daaScore) + BigInt(x.length);
    const answer = await submit(A.rpc, t);
    await settle(500);
    let logs = "";
    try {
      logs = execFileSync("docker", ["logs", A.name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: any) {
      logs = String(e?.stdout ?? "") + String(e?.stderr ?? "");
    }
    const refused = { afterBlocks: arrival.length, parents, answer, logLine: /block is violating bounded merge depth/.test(logs) };

    // 4. branch Y on B (more blue work than A's chain), given to A
    const y: Array<{ block: any; hash: string }> = [];
    for (let i = 0; i < 55; i++) y.push(await mine(B.rpc));
    for (const m of y) {
      await give(A.rpc, m.block);
      arrival.push(m.hash);
    }
    await checkpoint();
    // 5. two more blocks on A
    for (let i = 0; i < 2; i++) arrival.push((await mine(A.rpc)).hash);
    await checkpoint();

    // A's view of every block, and the blocks with their transactions for a replay
    const blocks: ReplayBlock[] = [];
    const ghostdag: DepthRecord["ghostdag"] = {};
    for (const hash of arrival) {
      const b = (await A.rpc.getBlock({ hash, includeTransactions: true })).block;
      const h = b.header;
      const v = b.verboseData ?? {};
      blocks.push({
        hash,
        parents: (h.parentsByLevel?.[0] ?? h.parents?.[0]?.parentHashes ?? []).map(lc),
        timestampMs: Number(h.timestamp),
        transactions: (b.transactions ?? []).map(rpcTxToSim)
      });
      ghostdag[hash] = {
        selectedParent: lc(v.selectedParentHash ?? ""),
        blueScore: Number(h.blueScore),
        blues: (v.mergeSetBluesHashes ?? []).map(lc),
        reds: (v.mergeSetRedsHashes ?? []).map(lc),
        isChainBlock: Boolean(v.isChainBlock)
      };
    }
    const genesis = blocks[0]!.parents[0]!;
    return { genesis, blocks, checkpoints, ghostdag, refused, branches: { x: x.map((m) => m.hash), y: y.map((m) => m.hash) } };
  } finally {
    for (const n of nodes) await n.stop();
  }
}

/** The bigint-free JSON form of a record (the transactions' bigints as strings). */
export function depthRecordToJson(r: DepthRecord): unknown {
  return JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
}
export function depthRecordFromJson(j: any): DepthRecord {
  return JSON.parse(JSON.stringify(j), (_k, v) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
}

/**
 * Replays the record through a DagChain with the scenario's parameters, in A's arrival order, and lists every
 * difference with A: the state at each checkpoint, each block's GHOSTDAG view and chain membership, and the refused
 * block (the simulator must refuse it with ViolatingBoundedMergeDepth).
 */
export function compareDepthWithSim(rec: DepthRecord, params: { k: number; mergeDepth?: number; finalityDepth?: number } = DEPTH_PARAMS): string[] {
  const diffs: string[] = [];
  const dag = new DagChain({ networkId: "simnet", ...params });
  const ledger = new UtxoLedger();
  const map = (h: string) => (h === rec.genesis ? GENESIS_HASH : h);
  const unmap = (h: string) => (h === GENESIS_HASH ? rec.genesis : h);
  const check = (cp: DepthCheckpoint) => {
    if (unmap(dag.getSink()) !== cp.sink) diffs.push(`after ${cp.afterBlocks} blocks: sink ${unmap(dag.getSink())} != node ${cp.sink}`);
    const vp = dag.getVirtualParents().map(unmap);
    if (JSON.stringify([...vp].sort()) !== JSON.stringify([...cp.virtualParents].sort())) diffs.push(`after ${cp.afterBlocks} blocks: virtual parents ${JSON.stringify(vp)} != node ${JSON.stringify(cp.virtualParents)}`);
    if (String(dag.getVirtualDaaScore()) !== cp.virtualDaaScore) diffs.push(`after ${cp.afterBlocks} blocks: virtual DAA score ${dag.getVirtualDaaScore()} != node ${cp.virtualDaaScore}`);
  };
  rec.blocks.forEach((b, i) => {
    dag.submitBlock({ hash: b.hash, parents: b.parents.map(map), timestampMs: b.timestampMs, transactions: b.transactions }, ledger);
    for (const cp of rec.checkpoints) if (cp.afterBlocks === i + 1) check(cp);
    if (rec.refused.afterBlocks === i + 1) {
      let code = "accepted";
      try {
        // the refused block's own timestamp was not recorded: the simulator stamps it after its past median time, as
        // the node's template did, so the rule reached is the merge depth (the node checks the timestamp first)
        dag.clone().submitBlock({ parents: rec.refused.parents.map(map), transactions: [], minerScriptPublicKey: "" }, ledger.clone());
      } catch (e: any) {
        code = String(e?.code ?? e?.message ?? e);
      }
      if (code !== "ViolatingBoundedMergeDepth") diffs.push(`refused block: simulator ${code}, node refused it`);
    }
  });
  for (const [hash, n] of Object.entries(rec.ghostdag)) {
    const gd = dag.getGhostdagData(hash)!;
    const s = {
      selectedParent: unmap(gd.selectedParent),
      blueScore: gd.blueScore,
      blues: gd.mergesetBlues.map(unmap),
      reds: gd.mergesetReds.map(unmap),
      isChainBlock: dag.isChainBlock(hash)
    };
    const sorted = (x: typeof s) => JSON.stringify({ ...x, blues: [...x.blues].sort(), reds: [...x.reds].sort() });
    if (sorted(s) !== sorted(n)) diffs.push(`block ${hash}: simulator ${sorted(s)} != node ${sorted(n)}`);
  }
  return diffs;
}
