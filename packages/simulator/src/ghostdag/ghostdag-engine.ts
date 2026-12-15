// SAFETY_LEVEL: RESEARCH_EXPERIMENTAL
//
// ApproxGhostdagEngine — GHOSTDAG as rusty-kaspa v2.1.0 runs it (consensus/src/processes/ghostdag/protocol.rs), on
// in-memory stores. The name is kept for API compatibility.
//
// ═══════════════════════════════════════════════════════════════════
// What follows upstream:
//   1. Selected parent: max (blueWork, hash) over the parents (protocol.rs find_selected_parent).
//   2. Mergeset: the blocks in past(block) outside past(selectedParent) (mergeset.rs), sorted ascending by
//      (blueWork, hash) (ordering.rs sort_blocks).
//   3. Coloring: check_blue_candidate. A candidate's blue anticone is checked against the blues of the new block AND
//      the blues of every chain block down the selected-parent chain until a chain block is in the candidate's past;
//      a peer's blue anticone size is read from the blues-anticone-sizes maps along the selected-parent chain
//      (blue_anticone_size). A candidate is red when its blue anticone exceeds K, when a peer already has K blues in
//      its anticone, or when the mergeset already holds K + 1 blues (the selected parent included).
//   4. blueScore = sp.blueScore + |mergesetBlues| (the selected parent included).
//   5. blueWork = sp.blueWork + Σ calc_work(bits) over mergesetBlues (the selected parent included).
//
// Verified against a real rusty-kaspad v2.1.0 simnet DAG (610 blocks, 3 reds, K = 124): selected parent, blue and red
// sets, blues order, blue score and blue work equal on every block (test/dag-parity-node-fixture.test.ts).
//
// Still not upstream:
//   - Reachability is a parent walk pruned by the store's insertion (topological) order, not the interval tree; the
//     answers are the same, the cost is not O(1).
//   - The mergeset size limit and the bounded merge depth are not checked here: DagChain checks them on every block
//     (checkMergesetSize, checkBoundedMergeDepth), as the node's post-PoW validation does.
//   - Headers whose compact `bits` decode to a zero target (impossible in Kaspa; the legacy test headers use bits 1000)
//     keep the old approximate work 2^128 / (bits + 1) instead of calc_work, which would overflow (see headerWork).
// ═══════════════════════════════════════════════════════════════════

import type { BlockHash, BlueWorkType, GhostdagData, SimBlock } from "./ghostdag-types.js";
import { GENESIS_HASH, headerWork, calcWork, SIMNET_BLOCK_BITS } from "./ghostdag-types.js";
import { findSelectedParent, sortBlocks } from "./ordering.js";
import { GhostdagStore, genesisGhostdagData } from "./ghostdag-store.js";
import { CONSENSUS_GHOSTDAG_K } from "../params.js";

/**
 * The engine's default K: rusty-kaspa v2.1.0 `ghostdag_k()` at 10 BPS, the rate of every network (mainnet, testnet,
 * simnet, devnet). It used to be 18 (the 1 BPS value), which colored blocks red that the node colors blue. Pass `k` to
 * use another value (small test DAGs that want reds).
 */
export const DEFAULT_K = CONSENSUS_GHOSTDAG_K;

export type CandidateColor = "blue" | "red";

/** How the engine reads the DAG: parents, a topological index (for pruning reachability walks) and header bits. */
interface DagView {
  parentsOf(hash: BlockHash): readonly BlockHash[] | undefined;
  indexOf(hash: BlockHash): number | undefined;
  workOf(hash: BlockHash): BlueWorkType;
}

/**
 * GHOSTDAG engine (protocol.rs GhostdagManager) over an in-memory GhostdagStore.
 *
 * [RESEARCH_EXPERIMENTAL]: simulation only; see the header for what is verified against the node.
 */
export class ApproxGhostdagEngine {
  readonly k: number;
  readonly genesisHash: BlockHash;

  constructor(k: number = DEFAULT_K, genesisHash: BlockHash = GENESIS_HASH) {
    this.k = k;
    this.genesisHash = genesisHash;
  }

  /**
   * GhostdagData of a new block with these `parents`, every one of them already in `gdStore` (which must have been
   * filled parents-first, as the simulator's DAG and the fixture replays do). `bitsOf` gives a block's compact
   * difficulty bits; by default every block has the simnet's (`SIMNET_BLOCK_BITS`, calc_work 2), as on a real simnet.
   */
  public ghostdag(
    parents: readonly BlockHash[],
    gdStore: GhostdagStore,
    bitsOf: (hash: BlockHash) => number = () => SIMNET_BLOCK_BITS
  ): GhostdagData {
    return this.run(parents, gdStore, {
      parentsOf: (h) => gdStore.getParents(h),
      indexOf: (h) => gdStore.getIndex(h),
      workOf: (h) => calcWork(bitsOf(h))
    });
  }

  /**
   * GhostdagData for `block`, reading parents and header bits from `allBlocks` (work per headerWork) and GHOSTDAG
   * data from `gdStore`.
   */
  computeGhostdag(block: SimBlock, allBlocks: ReadonlyMap<BlockHash, SimBlock>, gdStore: GhostdagStore): GhostdagData {
    const hash = block.header.hash;
    if (hash === this.genesisHash) return genesisGhostdagData(this.genesisHash);
    if (block.header.parents.length === 0) {
      throw new Error(`Non-genesis block ${hash.slice(0, 8)} has no parents — undefined in GHOSTDAG`);
    }
    return this.run(block.header.parents, gdStore, {
      parentsOf: (h) => allBlocks.get(h)?.header.parents ?? gdStore.getParents(h),
      indexOf: (h) => gdStore.getIndex(h),
      workOf: (h) => {
        const b = allBlocks.get(h);
        return b ? headerWork(b.header) : calcWork(SIMNET_BLOCK_BITS);
      }
    });
  }

  private run(parents: readonly BlockHash[], gdStore: GhostdagStore, view: DagView): GhostdagData {
    if (parents.length === 0) throw new Error("GHOSTDAG needs at least one parent (genesis is added by the store)");

    // 1. selected parent (protocol.rs find_selected_parent)
    const selectedParent = findSelectedParent(parents.map((p) => ({ hash: p, blueWork: gdStore.getBlueWork(p) ?? 0n })));
    if (selectedParent === undefined) throw new Error("findSelectedParent returned undefined");

    const reach = new Reachability(view, this.genesisHash);

    // 2. mergeset, ascending (blueWork, hash) (mergeset.rs + ordering.rs)
    const unordered = mergesetWithoutSelectedParent(parents, selectedParent, view, reach);
    const ordered = sortBlocks(unordered.map((h) => ({ hash: h, blueWork: gdStore.getBlueWork(h) ?? 0n })));

    // 3. coloring (protocol.rs ghostdag / check_blue_candidate)
    const blues: BlockHash[] = [selectedParent];
    const reds: BlockHash[] = [];
    const sizes = new Map<BlockHash, number>([[selectedParent, 0]]);
    const newBlock: ChainView = { selectedParent, mergesetBlues: blues, sizes };
    for (const { hash: candidate } of ordered) {
      const verdict = this.checkBlueCandidate(newBlock, candidate, gdStore, reach);
      if (verdict === "red") {
        reds.push(candidate);
        continue;
      }
      // GhostdagData::add_blue
      blues.push(candidate);
      sizes.set(candidate, verdict.anticoneSize);
      for (const [peer, size] of verdict.peers) sizes.set(peer, size + 1);
    }

    // 4. blue score, 5. blue work
    const blueScore = (gdStore.getBlueScore(selectedParent) ?? 0) + blues.length;
    let blueWork = gdStore.getBlueWork(selectedParent) ?? 0n;
    for (const h of blues) blueWork += view.workOf(h);

    return {
      blueScore,
      blueWork,
      selectedParent,
      mergesetBlues: blues,
      mergesetReds: reds,
      bluesAnticoneSizes: blues.map((b) => sizes.get(b) ?? 0),
      anticoneSizes: sizes
    };
  }

  /** protocol.rs check_blue_candidate: walk the selected-parent chain from the new block (see the header, step 3). */
  private checkBlueCandidate(
    newBlock: ChainView,
    candidate: BlockHash,
    gdStore: GhostdagStore,
    reach: Reachability
  ): { anticoneSize: number; peers: Map<BlockHash, number> } | "red" {
    // mergeset_blues holds at most K + 1 blocks (the selected parent included)
    if (newBlock.mergesetBlues.length === this.k + 1) return "red";

    const peers = new Map<BlockHash, number>();
    let anticoneSize = 0;
    let chainHash: BlockHash | undefined = undefined; // undefined = the new block itself
    let chain: ChainView = newBlock;
    for (;;) {
      // check_blue_candidate_with_chain_block: once a chain block is in the candidate's past, every remaining blue is too
      if (chainHash !== undefined && reach.isDagAncestorOf(chainHash, candidate)) return { anticoneSize, peers };
      for (const peer of chain.mergesetBlues) {
        if (reach.isDagAncestorOf(peer, candidate)) continue;
        const peerSize = this.blueAnticoneSize(peer, newBlock, gdStore);
        peers.set(peer, peerSize);
        anticoneSize += 1;
        if (anticoneSize > this.k) return "red";
        if (peerSize >= this.k) return "red";
      }
      const next: BlockHash = chain.selectedParent;
      const data = gdStore.getData(next);
      if (!data) throw new Error(`GHOSTDAG data of chain block ${next.slice(0, 8)} is missing`);
      chainHash = next;
      chain = chainViewOf(data);
    }
  }

  /** protocol.rs blue_anticone_size: the blue anticone size of `block` as seen by `context`, read down its chain. */
  private blueAnticoneSize(block: BlockHash, context: ChainView, gdStore: GhostdagStore): number {
    let sizes: ReadonlyMap<BlockHash, number> = context.sizes;
    let sp = context.selectedParent;
    for (;;) {
      const s = sizes.get(block);
      if (s !== undefined) return s;
      if (sp === this.genesisHash) throw new Error(`block ${block.slice(0, 8)} is not in the blue set of the given context`);
      const data = gdStore.getData(sp);
      if (!data) throw new Error(`GHOSTDAG data of chain block ${sp.slice(0, 8)} is missing`);
      sizes = chainViewOf(data).sizes;
      sp = data.selectedParent;
    }
  }
}

interface ChainView {
  readonly selectedParent: BlockHash;
  readonly mergesetBlues: readonly BlockHash[];
  readonly sizes: ReadonlyMap<BlockHash, number>;
}

/** The blues-anticone-sizes map of stored data: `anticoneSizes` when present, else the array aligned with the blues. */
function chainViewOf(data: GhostdagData): ChainView {
  let sizes = data.anticoneSizes;
  if (!sizes) {
    const m = new Map<BlockHash, number>();
    data.mergesetBlues.forEach((b, i) => m.set(b, data.bluesAnticoneSizes[i] ?? 0));
    sizes = m;
  }
  return { selectedParent: data.selectedParent, mergesetBlues: data.mergesetBlues, sizes };
}

/**
 * is_dag_ancestor_of (reflexive: a block is its own ancestor) by a parent walk. A block can only be an ancestor of a
 * block inserted after it, so the walk skips blocks inserted before the queried ancestor. Answers are memoized for
 * one GHOSTDAG run.
 */
class Reachability {
  private readonly memo = new Map<string, boolean>();
  constructor(
    private readonly view: DagView,
    private readonly genesisHash: BlockHash
  ) {}

  isDagAncestorOf(ancestor: BlockHash, descendant: BlockHash): boolean {
    if (ancestor === descendant || ancestor === this.genesisHash) return true;
    const key = `${ancestor}|${descendant}`;
    const known = this.memo.get(key);
    if (known !== undefined) return known;
    const ia = this.view.indexOf(ancestor);
    const id = this.view.indexOf(descendant);
    let found = false;
    if (ia === undefined || id === undefined || ia < id) {
      const seen = new Set<BlockHash>([descendant]);
      const stack: BlockHash[] = [descendant];
      while (stack.length > 0 && !found) {
        const h = stack.pop()!;
        for (const p of this.view.parentsOf(h) ?? []) {
          if (p === ancestor) {
            found = true;
            break;
          }
          if (seen.has(p)) continue;
          seen.add(p);
          const ip = this.view.indexOf(p);
          if (ia !== undefined && ip !== undefined && ip < ia) continue; // inserted before the ancestor: not below it
          stack.push(p);
        }
      }
    }
    this.memo.set(key, found);
    return found;
  }
}

/** mergeset.rs unordered_mergeset_without_selected_parent: past(block) outside past(selectedParent). */
function mergesetWithoutSelectedParent(
  parents: readonly BlockHash[],
  selectedParent: BlockHash,
  view: DagView,
  reach: Reachability
): BlockHash[] {
  const mergeset = new Set<BlockHash>();
  const past = new Set<BlockHash>();
  const queue: BlockHash[] = [];
  for (const p of parents) {
    if (p === selectedParent || mergeset.has(p)) continue;
    // valid blocks have no parent in the past of another; the simulator's explicit parents may, so check it
    if (reach.isDagAncestorOf(p, selectedParent)) continue;
    mergeset.add(p);
    queue.push(p);
  }
  for (let i = 0; i < queue.length; i++) {
    for (const parent of view.parentsOf(queue[i]!) ?? []) {
      if (mergeset.has(parent) || past.has(parent)) continue;
      if (reach.isDagAncestorOf(parent, selectedParent)) {
        past.add(parent);
        continue;
      }
      mergeset.add(parent);
      queue.push(parent);
    }
  }
  return [...mergeset];
}
