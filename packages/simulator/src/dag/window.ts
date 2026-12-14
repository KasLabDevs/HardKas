// DAA score, past median time and difficulty bits as rusty-kaspa v2.1.0 computes them (consensus/src/processes/
// difficulty.rs, window.rs, past_median_time.rs), over any DAG the caller describes with a DagWindowView. Used by the
// simulator's DagChain and by the fixture tests that replay a real node's DAG with its own hashes.

import type { BlockHash, GhostdagData } from "../ghostdag/ghostdag-types.js";
import { compactTargetFromBits, SIMNET_BLOCK_BITS } from "../ghostdag/ghostdag-types.js";
import { sortBlocks } from "../ghostdag/ordering.js";
import {
  CONSENSUS_DIFFICULTY_SAMPLE_RATE,
  CONSENSUS_DIFFICULTY_WINDOW_SIZE,
  CONSENSUS_MAX_DIFFICULTY_TARGET,
  CONSENSUS_MIN_DIFFICULTY_WINDOW_SIZE,
  CONSENSUS_PAST_MEDIAN_TIME_SAMPLE_RATE,
  CONSENSUS_PAST_MEDIAN_TIME_WINDOW_SIZE,
  CONSENSUS_TARGET_TIME_PER_BLOCK_MS
} from "../params.js";

/**
 * The difficulty adjustment parameters (params.rs `difficulty_window_size`, `min_difficulty_window_size`, blockrate
 * `difficulty_sample_rate` and `target_time_per_block`, the genesis bits). kaspad's --override-params-file can change
 * the first four; the defaults are simnet's.
 */
export interface DifficultyParams {
  readonly windowSize: number;
  readonly minWindowSize: number;
  readonly sampleRate: bigint;
  readonly targetTimePerBlockMs: bigint;
  readonly genesisBits: number;
}
export const DEFAULT_DIFFICULTY_PARAMS: DifficultyParams = {
  windowSize: Number(CONSENSUS_DIFFICULTY_WINDOW_SIZE),
  minWindowSize: CONSENSUS_MIN_DIFFICULTY_WINDOW_SIZE,
  sampleRate: CONSENSUS_DIFFICULTY_SAMPLE_RATE,
  targetTimePerBlockMs: CONSENSUS_TARGET_TIME_PER_BLOCK_MS,
  genesisBits: SIMNET_BLOCK_BITS
};

/** What the window rules read about blocks already in the DAG. */
export interface DagWindowView {
  readonly genesisHash: BlockHash;
  ghostdag(hash: BlockHash): GhostdagData | undefined;
  daaScore(hash: BlockHash): bigint;
  timestampMs(hash: BlockHash): number;
  /** A block's compact difficulty bits (the simnet's maximum target when absent). */
  bits?(hash: BlockHash): number;
  /** Difficulty parameters (DEFAULT_DIFFICULTY_PARAMS when absent). */
  readonly difficulty?: DifficultyParams;
  /** block_window_cache_for_difficulty: a block's difficulty window when already known (an optimization only). */
  cachedDifficultyWindow?(hash: BlockHash): ReadonlyArray<SortableWindowBlock> | undefined;
}

const paramsOf = (view: DagWindowView) => view.difficulty ?? DEFAULT_DIFFICULTY_PARAMS;

/** difficulty.rs lowest_daa_blue_score: max(blueScore, full window) − full window (window size × sample rate, 26 440). */
export function lowestDaaBlueScore(gd: GhostdagData, params: DifficultyParams = DEFAULT_DIFFICULTY_PARAMS): bigint {
  const full = BigInt(params.windowSize) * params.sampleRate;
  const bs = BigInt(gd.blueScore);
  return (bs > full ? bs : full) - full;
}

/**
 * DAA score of the block (or virtual) whose GHOSTDAG data is `gd` (difficulty.rs calc_daa_score with the non-DAA set of
 * window.rs build_block_window): selected parent's DAA score + mergeset size (selected parent included) − non-DAA
 * mergeset blocks. Non-DAA: the genesis when it is the selected parent (its fixed timestamp keeps it out of the window),
 * and merged blocks whose blue score is below lowestDaaBlueScore.
 */
export function calcDaaScore(gd: GhostdagData, view: DagWindowView): bigint {
  const size = BigInt(gd.mergesetBlues.length + gd.mergesetReds.length);
  const sp = gd.selectedParent;
  if (sp === view.genesisHash) return view.daaScore(sp) + size - 1n;
  const lowest = lowestDaaBlueScore(gd, paramsOf(view));
  let nonDaa = 0n;
  for (const h of [...gd.mergesetBlues, ...gd.mergesetReds]) {
    if (BigInt(view.ghostdag(h)?.blueScore ?? 0) < lowest) nonDaa += 1n;
  }
  return view.daaScore(sp) + size - nonDaa;
}

/**
 * window.rs `mergeset_non_daa` of `gd`'s block: the genesis when it is the selected parent, else the merged blocks whose
 * blue score is below lowestDaaBlueScore (the same set calcDaaScore subtracts). The coinbase pays no subsidy for them.
 */
export function mergesetNonDaa(gd: GhostdagData, view: DagWindowView): Set<BlockHash> {
  if (gd.selectedParent === view.genesisHash) return new Set([view.genesisHash]);
  const lowest = lowestDaaBlueScore(gd, paramsOf(view));
  const out = new Set<BlockHash>();
  for (const h of [...gd.mergesetBlues, ...gd.mergesetReds]) {
    if (BigInt(view.ghostdag(h)?.blueScore ?? 0) < lowest) out.add(h);
  }
  return out;
}

/** ordering.rs SortableBlock: a window block with its blue work. */
export interface SortableWindowBlock {
  readonly hash: BlockHash;
  readonly blueWork: bigint;
}

const lessThan = (a: SortableWindowBlock, b: SortableWindowBlock) => a.blueWork < b.blueWork || (a.blueWork === b.blueWork && a.hash < b.hash);

/**
 * window.rs build_block_window: the `size` highest (blueWork, hash) blocks among those sampled one DAA block in `rate`,
 * walking the selected chain down from `gd`'s block. Empty when the selected parent is the genesis. Returned ascending.
 * `cache` (block_window_cache_*) gives a chain block's own window: the walk takes it whole and stops
 * (try_init_from_cache, try_merge_with_selected_parent_cache), which gives the same window as walking on.
 */
function buildSampledWindow(
  gd: GhostdagData,
  view: DagWindowView,
  size: number,
  rate: bigint,
  cache?: (hash: BlockHash) => ReadonlyArray<SortableWindowBlock> | undefined
): SortableWindowBlock[] {
  if (size === 0 || gd.selectedParent === view.genesisHash) return [];
  const params = paramsOf(view);
  const blueWork = (h: BlockHash) => view.ghostdag(h)?.blueWork ?? 0n;
  // BoundedSizeBlockHeap, kept as an ascending array (the first element is the minimum)
  let heap: SortableWindowBlock[] = [];
  const tryPush = (hash: BlockHash): boolean => {
    const item = { hash, blueWork: blueWork(hash) };
    if (heap.length === size) {
      if (lessThan(item, heap[0]!)) return false;
      heap.shift();
    }
    let i = 0;
    while (i < heap.length && lessThan(heap[i]!, item)) i++;
    heap.splice(i, 0, item);
    return true;
  };
  const canPush = (item: SortableWindowBlock) => heap.length < size || !lessThan(item, heap[0]!);
  // merge_ancestor_heap: the union, the lowest dropped down to the bound
  const mergeAncestor = (ancestor: ReadonlyArray<SortableWindowBlock>) => {
    heap = [...heap, ...ancestor].sort((a, b) => (lessThan(a, b) ? -1 : lessThan(b, a) ? 1 : 0));
    if (heap.length > size) heap = heap.slice(heap.length - size);
  };
  // sampled_mergeset_iterator: the selected parent, then the rest of the mergeset by descending (blueWork, hash); a
  // DAA block is sampled when (selected parent's DAA score + its rank among the mergeset's DAA blocks) % rate == 0
  const pushMergeset = (data: GhostdagData, stopEarly: boolean): void => {
    const spDaa = view.daaScore(data.selectedParent);
    const lowest = lowestDaaBlueScore(data, params);
    const rest = sortBlocks([...data.mergesetBlues.slice(1), ...data.mergesetReds].map((h) => ({ hash: h, blueWork: blueWork(h) })))
      .reverse()
      .map((s) => s.hash);
    let index = 0n;
    for (const h of [data.selectedParent, ...rest]) {
      if (BigInt(view.ghostdag(h)?.blueScore ?? 0) < lowest) continue;
      index += 1n;
      if ((spDaa + index) % rate === 0n && !tryPush(h) && stopEarly) return;
    }
  };
  const fromCache = cache?.(gd.selectedParent);
  if (fromCache) {
    heap = [...fromCache];
    pushMergeset(gd, false);
    return heap;
  }
  pushMergeset(gd, false);
  let current = view.ghostdag(gd.selectedParent);
  while (current && current.selectedParent !== view.genesisHash) {
    const parent = view.ghostdag(current.selectedParent);
    if (!parent) break;
    // the past of the selected parent has only lower blue work
    if (!canPush({ hash: current.selectedParent, blueWork: parent.blueWork })) break;
    pushMergeset(current, true);
    const ancestor = cache?.(current.selectedParent);
    if (ancestor) {
      mergeAncestor(ancestor);
      break;
    }
    current = parent;
  }
  return heap;
}

/** window.rs build_block_window(MedianTimeWindow): 27 blocks sampled one DAA block in 100. */
export function medianTimeWindow(gd: GhostdagData, view: DagWindowView): BlockHash[] {
  return buildSampledWindow(gd, view, CONSENSUS_PAST_MEDIAN_TIME_WINDOW_SIZE, CONSENSUS_PAST_MEDIAN_TIME_SAMPLE_RATE).map((x) => x.hash);
}

/** window.rs build_block_window(DifficultyWindow): `windowSize` (661) blocks sampled one DAA block in `sampleRate` (40). */
export function difficultyWindow(gd: GhostdagData, view: DagWindowView): SortableWindowBlock[] {
  const p = paramsOf(view);
  return buildSampledWindow(gd, view, p.windowSize, p.sampleRate, view.cachedDifficultyWindow ? (h) => view.cachedDifficultyWindow!(h) : undefined);
}

/**
 * past_median_time.rs calc_past_median_time: the rounded average of the (up to) 11 middle timestamps of the window, the
 * higher pair for an even count; the selected parent's timestamp while the window is empty.
 */
export function calcPastMedianTime(gd: GhostdagData, view: DagWindowView): number {
  const window = medianTimeWindow(gd, view);
  if (window.length === 0) return view.timestampMs(gd.selectedParent);
  const ts = window.map((h) => view.timestampMs(h)).sort((a, b) => a - b);
  const frame = Math.min(ts.length, 11);
  const end = Math.ceil((ts.length + frame) / 2);
  let sum = 0;
  for (let i = end - frame; i < end; i++) sum += ts[i]!;
  return Math.floor((sum + Math.floor(frame / 2)) / frame);
}

/** kaspa-math Uint256::compact_target_bits (the inverse of compactTargetFromBits, with its precision loss). */
export function compactTargetBits(target: bigint): number {
  let size = Math.ceil(target.toString(2).length / 8);
  if (target === 0n) size = 0;
  let compact: number;
  if (size <= 3) compact = Number((BigInt.asUintN(64, target) << BigInt(8 * (3 - size))) & 0xffffffffn);
  else compact = Number((target >> BigInt(8 * (size - 3))) & 0xffffffffn);
  if ((compact & 0x00800000) !== 0) {
    compact >>>= 8;
    size += 1;
  }
  return (compact | (size << 24)) >>> 0;
}

/**
 * difficulty.rs SampledDifficultyManager::calculate_difficulty_bits for `gd`'s block over its difficulty `window`: the
 * selected parent's bits (the genesis bits on the genesis) while the window has fewer than `minWindowSize` blocks; else
 * the average target of the window without its earliest block (by timestamp, then blue work and hash), scaled by the
 * measured duration (latest − earliest timestamp, at least 1 ms) over the expected one (target time × sample rate ×
 * blocks averaged), capped at the maximum target.
 */
export function calcDifficultyBits(gd: GhostdagData, view: DagWindowView, window: ReadonlyArray<SortableWindowBlock> = difficultyWindow(gd, view)): number {
  const p = paramsOf(view);
  const bitsOf = (h: BlockHash) => view.bits?.(h) ?? SIMNET_BLOCK_BITS;
  if (window.length < p.minWindowSize) {
    if (gd.selectedParent === view.genesisHash) return p.genesisBits;
    return bitsOf(gd.selectedParent);
  }
  // DifficultyBlock's order: timestamp, then the SortableBlock (blue work, hash)
  const blocks = window.map((b) => ({ ...b, ts: BigInt(view.timestampMs(b.hash)) }));
  const before = (a: (typeof blocks)[number], b: (typeof blocks)[number]) => a.ts < b.ts || (a.ts === b.ts && lessThan(a, b));
  let min = blocks[0]!;
  let max = blocks[0]!;
  for (const b of blocks) {
    if (before(b, min)) min = b;
    if (before(max, b)) max = b;
  }
  const rest = blocks.filter((b) => b !== min);
  const n = BigInt(rest.length);
  let sum = 0n;
  for (const b of rest) sum += compactTargetFromBits(bitsOf(b.hash));
  const average = sum / n;
  const measured = max.ts - min.ts > 1n ? max.ts - min.ts : 1n;
  const expected = p.targetTimePerBlockMs * p.sampleRate * n;
  const target = (average * measured) / expected;
  return compactTargetBits(target < CONSENSUS_MAX_DIFFICULTY_TARGET ? target : CONSENSUS_MAX_DIFFICULTY_TARGET);
}
