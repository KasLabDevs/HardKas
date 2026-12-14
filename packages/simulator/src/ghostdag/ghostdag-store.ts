// SAFETY_LEVEL: RESEARCH_EXPERIMENTAL
//
// In-memory GHOSTDAG store.
// Translated from kaspa-sim/src/consensus_core/store.rs
//
// Source: consensus/src/model/stores/ghostdag.rs lines 392-514
//
// An in-memory stand-in for the node's store: it holds the same data per block, with none of the node's persistence
// or caching. No consensus equivalence with rusty-kaspa is claimed.

import type {
  BlockHash,
  BlueWorkType,
  CompactGhostdagData,
  GhostdagData
} from "./ghostdag-types.js";
import { compactFromFull, GENESIS_HASH } from "./ghostdag-types.js";

/**
 * In-memory GHOSTDAG data store.
 * Mirrors MemoryGhostdagStore in rusty-kaspa.
 */
export class GhostdagStore {
  private readonly full = new Map<BlockHash, GhostdagData>();
  private readonly compact = new Map<BlockHash, CompactGhostdagData>();
  private readonly parents = new Map<BlockHash, BlockHash[]>();
  private readonly order = new Map<BlockHash, number>();

  /**
   * Insert full + compact entries atomically.
   * Source: ghostdag.rs insert_batch() / update_batch() write both.
   */
  insert(hash: BlockHash, data: GhostdagData, parents: BlockHash[] = []): void {
    this.compact.set(hash, compactFromFull(data));
    this.full.set(hash, data);
    this.parents.set(hash, parents);
    if (!this.order.has(hash)) this.order.set(hash, this.order.size);
  }

  /** Topological index of a block (its insertion rank; blocks are inserted parents-first), undefined when unknown. */
  getIndex(hash: BlockHash): number | undefined {
    return this.order.get(hash);
  }

  getData(hash: BlockHash): GhostdagData | undefined {
    return this.full.get(hash);
  }

  getBlueScore(hash: BlockHash): number | undefined {
    return this.compact.get(hash)?.blueScore;
  }

  getBlueWork(hash: BlockHash): BlueWorkType | undefined {
    return this.compact.get(hash)?.blueWork;
  }

  getSelectedParent(hash: BlockHash): BlockHash | undefined {
    return this.compact.get(hash)?.selectedParent;
  }

  has(hash: BlockHash): boolean {
    return this.compact.has(hash);
  }

  getParents(hash: BlockHash): BlockHash[] | undefined {
    return this.parents.get(hash);
  }

  get size(): number {
    return this.full.size;
  }
}

/**
 * Genesis GHOSTDAG data: blue score 0 and blue work 0, as upstream's `genesis_ghostdag_data` (protocol.rs). Unlike
 * upstream, whose genesis has the virtual ORIGIN block as selected parent and no mergeset blues, the simulator's
 * genesis is its own selected parent and its own only blue (it has no origin block).
 */
export function genesisGhostdagData(genesisHash: BlockHash = GENESIS_HASH): GhostdagData {
  return {
    blueScore: 0,
    blueWork: 0n,
    selectedParent: genesisHash,
    mergesetBlues: [genesisHash],
    mergesetReds: [],
    bluesAnticoneSizes: [0]
  };
}
