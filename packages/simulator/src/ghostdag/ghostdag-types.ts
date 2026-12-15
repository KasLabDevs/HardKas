// SAFETY_LEVEL: RESEARCH_EXPERIMENTAL
//
// Core types for GHOSTDAG simulation.
// Translated from kaspa-sim/src/consensus_core/types.rs
//
// The GHOSTDAG values held in these types were checked, field by field, against a recorded rusty-kaspad v2.1.0 simnet
// DAG (test/dag-parity-node-fixture.test.ts). No consensus equivalence with rusty-kaspa is claimed.
//
// Source: consensus/src/model/stores/ghostdag.rs

/**
 * Block hash as 64-char hex string.
 * In the simulator, a hash of the block's place in the DAG (DagChain.insertBlock), or the node's own hash when a
 * recorded block is replayed. NOT a real Kaspa block hash otherwise.
 */
export type BlockHash = string;

/**
 * Accumulated PoW work as bigint.
 * rusty-kaspa uses U256; we use bigint (arbitrary precision in JS).
 */
export type BlueWorkType = bigint;

export const GENESIS_HASH: BlockHash = "0".repeat(64);

/**
 * Full GHOSTDAG data for a block.
 *
 * Source: consensus/src/model/stores/ghostdag.rs lines 22-30
 * Checked against a recorded rusty-kaspad v2.1.0 simnet DAG: selected parent, blue and red sets, blues order, blue
 * score and blue work on every block (test/dag-parity-node-fixture.test.ts).
 */
export interface GhostdagData {
  /** Count of blue blocks in the causal past, including this block's mergeset blues. */
  readonly blueScore: number;
  /** Cumulative PoW work of all blue blocks in causal past. */
  readonly blueWork: BlueWorkType;
  /** Parent with highest (blueWork, hash). */
  readonly selectedParent: BlockHash;
  /** Blue blocks in mergeset, ascending (blueWork, hash). First = selected parent. */
  readonly mergesetBlues: readonly BlockHash[];
  /** Red blocks in mergeset, ascending (blueWork, hash). */
  readonly mergesetReds: readonly BlockHash[];
  /** Anticone sizes for each blue in mergesetBlues. */
  readonly bluesAnticoneSizes: readonly number[];
  /**
   * rusty-kaspa's blues_anticone_sizes map: the blue anticone size, as seen by this block, of its mergeset blues AND of
   * the blues of its past whose size a new blue raised. The engine reads it down the selected-parent chain
   * (blue_anticone_size). Absent on hand-built data: then `bluesAnticoneSizes` aligned with `mergesetBlues` is used.
   */
  readonly anticoneSizes?: ReadonlyMap<BlockHash, number>;
}

/**
 * Compact projection for chain-walking.
 * Source: consensus/src/model/stores/ghostdag.rs lines 32-37
 */
export interface CompactGhostdagData {
  readonly blueScore: number;
  readonly blueWork: BlueWorkType;
  readonly selectedParent: BlockHash;
}

/**
 * Simulated block header (simulation layer only — not Kaspa wire format).
 */
export interface SimBlockHeader {
  readonly hash: BlockHash;
  readonly parents: readonly BlockHash[];
  readonly timestampUs: number;
  readonly minerId: number;
  /** Compact difficulty target. Work = BigInt(2**128) / BigInt(bits + 1). */
  readonly bits: number;
  readonly nonce: number;
}

/**
 * A block as seen by the simulation (header + optional GHOSTDAG result).
 */
export interface SimBlock {
  readonly header: SimBlockHeader;
  readonly ghostdag?: GhostdagData;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function blockHash(block: SimBlock): BlockHash {
  return block.header.hash;
}

export function blockParents(block: SimBlock): readonly BlockHash[] {
  return block.header.parents;
}

export function blockBlueWork(block: SimBlock): BlueWorkType {
  return block.ghostdag?.blueWork ?? 0n;
}

export function blockBlueScore(block: SimBlock): number {
  return block.ghostdag?.blueScore ?? 0;
}

/**
 * Compact difficulty bits of the simnet genesis in rusty-kaspa v2.1.0 (0x207fffff, the maximum target), which every
 * block keeps until the difficulty window is full enough (dag/window.ts calcDifficultyBits). calc_work of it is 2, so
 * until then a block's blue work is twice its blue count, as on the node.
 */
export const SIMNET_BLOCK_BITS = 0x207fffff;

const U256_MASK = (1n << 256n) - 1n;

/** kaspa-math Uint256::from_compact_target_bits. */
export function compactTargetFromBits(bits: number): bigint {
  const exponent = bits >>> 24;
  const raw = BigInt(bits & 0xffffff);
  const mantissa = exponent <= 3 ? raw >> BigInt(8 * (3 - exponent)) : raw;
  // the mantissa is signed but may not be negative
  if (mantissa > 0x7fffffn) return 0n;
  const target = exponent <= 3 ? mantissa : mantissa << BigInt(8 * (exponent - 3));
  return target & U256_MASK;
}

/**
 * rusty-kaspa difficulty.rs calc_work: 2^256 / (target + 1), computed as (~target / (target + 1)) + 1 on 256 bits.
 * A zero target is not a valid Kaspa difficulty (upstream would overflow its 192-bit blue work): it throws.
 */
export function calcWork(bits: number): BlueWorkType {
  const target = compactTargetFromBits(bits);
  if (target === 0n) throw new Error(`calc_work: bits 0x${bits.toString(16)} decode to a zero target`);
  return (U256_MASK ^ target) / (target + 1n) + 1n;
}

/**
 * Work of a simulated header: calc_work(bits) when the bits decode to a non-zero target, as upstream. The legacy test
 * headers use small numbers (bits 1000, 100, 10000) that decode to a zero target; they keep the old approximation
 * 2^128 / (bits + 1) so those fixtures order as before. [UNVALIDATED] for that legacy case only.
 */
const LEGACY_MAX_WORK = 2n ** 128n;
export function headerWork(header: SimBlockHeader): BlueWorkType {
  if (compactTargetFromBits(header.bits) !== 0n) return calcWork(header.bits);
  return LEGACY_MAX_WORK / (BigInt(header.bits) + 1n);
}

export function compactFromFull(g: GhostdagData): CompactGhostdagData {
  return {
    blueScore: g.blueScore,
    blueWork: g.blueWork,
    selectedParent: g.selectedParent
  };
}
