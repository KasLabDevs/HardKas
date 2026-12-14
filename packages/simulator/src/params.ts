/*
 * Consensus parameters the simulator follows, from rusty-kaspa v2.1.0 consensus/core/src/config: every network
 * (mainnet, testnet, simnet, devnet) runs at 10 blocks per second (params.rs `BlockrateParams::new::<10>()`).
 */

/** params.rs: blocks per second of every network in v2.1.0. */
export const CONSENSUS_BPS = 10n;

/** config/constants.rs `COINBASE_MATURITY_SECONDS`. */
export const COINBASE_MATURITY_SECONDS = 100n;

/**
 * bps.rs `coinbase_maturity()` = BPS × COINBASE_MATURITY_SECONDS = 1000 DAA scores (it was 100 in the simulator; the
 * node refuses a coinbase spend before it with ImmatureCoinbaseSpend).
 */
export const CONSENSUS_COINBASE_MATURITY = CONSENSUS_BPS * COINBASE_MATURITY_SECONDS;

/** bps.rs `ghostdag_k()` at 10 BPS: the GHOSTDAG engine's and the simulator's default K (ghostdag-engine.ts DEFAULT_K). */
export const CONSENSUS_GHOSTDAG_K = 124;

/** bps.rs `max_block_parents()` at 10 BPS: min(16, max(10, K / 2)). The simulator merges at most this many tips. */
export const CONSENSUS_MAX_BLOCK_PARENTS = 16;

/**
 * params.rs SIMNET_PARAMS: `BlockrateParams::new::<10>().increase_max_block_parents(64)` ("allow at least 64 parents in
 * order to support mempool benchmarks"); the other networks keep 16. Checked on a simnet node: 40 parallel tips give a
 * block template with 40 parents.
 */
export const SIMNET_MAX_BLOCK_PARENTS = 64;

/** The maximum number of direct parents of a block (and of the virtual) on `networkId`. */
export function maxBlockParents(networkId: string): number {
  return networkId === "simnet" ? SIMNET_MAX_BLOCK_PARENTS : CONSENSUS_MAX_BLOCK_PARENTS;
}

/** bps.rs `mergeset_size_limit()` at 10 BPS: min(max(2K, 180), 512) = 248 (every network). */
export const CONSENSUS_MERGESET_SIZE_LIMIT = 248;

/**
 * bps.rs `merge_depth_bound()` = BPS × MERGE_DEPTH_DURATION 3600 and `finality_depth()` = BPS × FINALITY_DURATION
 * 43 200, at 10 BPS (every network). kaspad's `--override-params-file` (blockrate.merge_depth / finality_depth) and the
 * simulator's `mergeDepth` / `finalityDepth` options change them.
 */
export const CONSENSUS_MERGE_DEPTH = 36_000;
export const CONSENSUS_FINALITY_DEPTH = 432_000;

/**
 * config/constants.rs DEFAULT_LANES_PER_BLOCK_LIMIT and DEFAULT_GAS_PER_LANE_LIMIT (params.rs `block_lane_limits`, every
 * network): a block's non-coinbase transactions occupy at most 50 lanes (subnetwork ids), and the gas of one lane's
 * transactions sums to at most 1 000 000 000. A block beyond them is refused (ExceedsLanesPerBlockLimit /
 * ExceedsGasPerLaneLimit), the mempool refuses a transaction whose own gas is above the lane limit (RejectGas), and the
 * block template skips the transactions that do not fit.
 */
export const CONSENSUS_LANES_PER_BLOCK_LIMIT = 50;
export const CONSENSUS_GAS_PER_LANE_LIMIT = 1_000_000_000n;

/** virtual_processor/processor.rs `max_virtual_parent_candidates`: 3 × max block parents (not a consensus rule). */
export function maxVirtualParentCandidates(maxParents: number): number {
  return maxParents * 3;
}

/**
 * constants.rs DIFFICULTY_SAMPLED_WINDOW_SIZE = ceil(DIFFICULTY_WINDOW_DURATION 2641 / DIFFICULTY_WINDOW_SAMPLE_INTERVAL 4)
 * and bps.rs `difficulty_adjustment_sample_rate()` = BPS × 4. Their product (26 440) is difficulty.rs
 * `difficulty_full_window_size`: a merged block whose blue score is below `blueScore - 26 440` is a non-DAA block.
 */
export const CONSENSUS_DIFFICULTY_WINDOW_SIZE = 661n;
export const CONSENSUS_DIFFICULTY_SAMPLE_RATE = CONSENSUS_BPS * 4n;
export const CONSENSUS_DIFFICULTY_FULL_WINDOW_SIZE = CONSENSUS_DIFFICULTY_WINDOW_SIZE * CONSENSUS_DIFFICULTY_SAMPLE_RATE;
/** constants.rs MIN_DIFFICULTY_WINDOW_SIZE: below 150 sampled blocks the difficulty stays the selected parent's. */
export const CONSENSUS_MIN_DIFFICULTY_WINDOW_SIZE = 150;
/** bps.rs `target_time_per_block()` at 10 BPS (ms). */
export const CONSENSUS_TARGET_TIME_PER_BLOCK_MS = 1000n / CONSENSUS_BPS;
/** constants.rs MAX_DIFFICULTY_TARGET = 2^255 − 1 (every network). */
export const CONSENSUS_MAX_DIFFICULTY_TARGET = (1n << 255n) - 1n;

/**
 * constants.rs MEDIAN_TIME_SAMPLED_WINDOW_SIZE = ceil((2 × TIMESTAMP_DEVIATION_TOLERANCE 132 − 1) /
 * PAST_MEDIAN_TIME_SAMPLE_INTERVAL 10) = 27 samples, and bps.rs `past_median_time_sample_rate()` = BPS × 10 = 100:
 * the past median time window samples one DAA block in 100.
 */
export const CONSENSUS_PAST_MEDIAN_TIME_WINDOW_SIZE = 27;
/**
 * constants.rs TIMESTAMP_DEVIATION_TOLERANCE (132 s; every network), in milliseconds as
 * pre_ghostdag_validation.rs `check_block_timestamp_in_isolation` uses it: a block's timestamp may be at most this far
 * ahead of the node's clock (TimeTooFarIntoTheFuture).
 */
export const CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS = 132_000;
export const CONSENSUS_PAST_MEDIAN_TIME_SAMPLE_RATE = CONSENSUS_BPS * 10n;

/** genesis.rs SIMNET_GENESIS: timestamp 0x17c5f62fbb6 (ms) and DAA score 0. */
export const SIMNET_GENESIS_TIMESTAMP_MS = 0x17c5f62fbb6;
/**
 * genesis.rs SIMNET_GENESIS hash. The simulator's DAG names its genesis GENESIS_HASH (zero); the sequencing commitment
 * commits to the merged blocks' hashes, so there it stands for the node's genesis hash.
 */
export const SIMNET_GENESIS_HASH = "411f8cd26f3d41aea39e78573927da24d23995705b579f30959b9127e96b79e3";
