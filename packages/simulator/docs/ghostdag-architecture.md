# GHOSTDAG in the HardKAS simulator

**Status: EXPERIMENTAL.** The simulator's GHOSTDAG, DAA score, past median time and acceptance (`src/ghostdag/*`,
`src/dag/*`) follow rusty-kaspa v2.1.0 (`consensus/src/processes/ghostdag`, `difficulty.rs`, `window.rs`,
`past_median_time.rs`). The rows marked **verified** below were compared with a real rusty-kaspad v2.1.0 on an isolated
simnet (10 BPS); the others are not claimed. The simulator is still not consensus-equivalent: use a real rusty-kaspad
(the simnet harness) for anything that is evidence of node behaviour.

(Audit 6-nov-2026, SIM-14: an earlier version of this page listed the topology, selected parent, K-coloring,
tie-breaking and reorgs as "Consensus-Faithful" without any comparison; that was withdrawn. The comparison was run on
3-dec-2026, see "How it was verified".)

## What the engine does

| Aspect | Simulator behaviour | rusty-kaspa v2.1.0 | Status |
| :-- | :-- | :-- | :-- |
| K | `DEFAULT_K` = `CONSENSUS_GHOSTDAG_K` = 124; any `k` can be passed | 124 at 10 BPS | **verified** |
| Selected parent | highest (blue work, hash) among the parents | same | **verified** on the node's hashes |
| Mergeset | past of the parents not in the selected parent's past; blues in consensus order (selected parent, then ascending blue work, hash) | same | **verified** |
| Blue/red coloring | `check_blue_candidate`: walks the selected chain with the blues-anticone sizes, red when K + 1 blues, anticone > K or a blue's anticone would exceed K | same | **verified** (blues set and order, reds) |
| Blue score / blue work | `sp.blueScore + |blues|`; work = `calc_work(bits)` over 256 bits | same | **verified** |
| DAA score | selected parent's DAA score + mergeset size − non-DAA blocks (blue score below the difficulty window's lowest, 661 × 40); siblings share it | `calc_daa_score` | **verified** per block and for the virtual |
| Past median time | 27-block window sampled one DAA block in 100 along the selected chain; rounded average of the 11 middle timestamps; the selected parent's timestamp while the window is empty | `calc_past_median_time` | **verified** with the node's hashes; see "Not verified" |
| Difficulty bits | difficulty window: the 661 highest (blue work, hash) blocks sampled one DAA block in 40 along the selected chain (cached per block, as the node's `block_window_cache_for_difficulty`); below 150 of them the selected parent's bits (the genesis bits on the genesis), else average target of the window without its earliest block × measured duration / (100 ms × 40 × blocks), capped at 2^255 − 1; `submitBlock` refuses other bits or DAA score | `calculate_difficulty_bits`, `check_difficulty_and_daa_score` | **verified** per block (bits, DAA score, blue work) and for the virtual with a small window (12 / 4 / 2) |
| Merge depth / finality | merge depth root and finality point from the selected chain (`block_depth.rs`); a block whose red is outside the merge depth root's future and not in the past of a kosherizing blue is refused (`ViolatingBoundedMergeDepth`); the sink search skips candidates without the finality point on their chain and drops tips outside its future; the virtual's parents leave out blocks that would break the bound | `check_bounded_merge_depth`, `sink_search_algorithm`, `remove_bounded_merge_breaking_parents` | **verified** with K = 4, merge depth 12, finality 40 (refused block, sink, virtual parents, per-block GHOSTDAG) |
| Block timestamp | `max(clock, past median time + 1)` (`SimulatorConfig.clock`, default `Date.now`) | miner's clock, must exceed the past median time | dev convenience |
| Virtual | sink: the best tip by (blue work, hash) that qualifies as a chain block; a disqualified one is replaced by its parents (`sink_search_algorithm`). Parents: the sink, then the candidates while the parents stay within max parents and the mergeset within 248, a candidate over budget replaced by the block where the budget ran out (`pick_virtual_parents`, `mergeset_increase`); its DAA score and past median time are what the mempool checks lock times and sequence locks against | same; the node draws the second half of the parents at random, the simulator keeps blue-work order | **verified** (sink, virtual parents, DAA score, past median time) |
| Acceptance | `calculate_utxo_state`: the selected parent's coinbase first, then each merged block's transactions in consensus order, each validated in UTXO context against the view before that block at the accepting block's DAA score (missing inputs, maturity, amounts, mass commitment, sequence locks, covenants, scripts; the selected parent's skip scripts); an invalid one is not accepted; outputs carry the accepting block's DAA score; fees become the merged block's reward | same | **verified** (accepted transaction by transaction on two node DAGs) |
| Chain qualification | `verify_expected_utxo_state`: a block is a chain candidate only if its coinbase is the expected one, its first parent is its selected parent and its own transactions are valid at its own DAA score; otherwise it is disqualified, and so is any chain built on it | same | **verified** (the node's chain flags on every block) |
| Coinbase | `coinbase.rs`: one output per blue of the mergeset with subsidy + accepted fees > 0 (a non-DAA blue gets no output at all: neither subsidy nor fees), red rewards to the block's own miner; node payload; `calc_block_subsidy` | same | **verified** (1305 / 1305 coinbase ids, balances) |
| Reorg (`reorganizeToTip`) | hides the blocks outside the tip's past (a node that knows only that past); the sink is then chosen by the rule above and the virtual's state moved there; a block built on hidden blocks makes them known again (`clearSinkPin` shows all) | full virtual state resolution | **verified** on the double-spend reorg below |
| Parents / mergeset | NoParents, TooManyParents (simnet 64, others 16), MissingParents, InvalidParentsRelation, MergeSetTooBig (248) | `pre_ghostdag_validation.rs`, `post_pow_validation.rs` | follows the parameters; 40 parallel tips merged live |
| Submitted block: timestamp, mass, lanes | a given timestamp at most 132 s ahead of the clock (`TimeTooFarIntoTheFuture`) and after the past median time (`TimeTooOld`); the block's compute, transient and storage masses within 500 000 / 1 000 000 / 500 000; at most 50 lanes and 1 000 000 000 gas per lane; checked in the node's order (header: timestamp ahead, parents, DAA score and bits, timestamp against the median, mergeset, merge depth; body: isolation, mass and lanes, duplicates, double spends, chained) | `pre_ghostdag_validation.rs`, `post_pow_validation.rs`, `body_validation_in_isolation.rs` | follows the sources as read; no node recording (`lanes-and-block-mass.test.ts`, `node-parity-minor-rules.test.ts`) |
| Sequencing commitment (KIP-21) | `recompute_seq_commit`: mergeset payload leaves and context, activity leaves per lane, lane tips (re-anchored on the parent's commitment when new or expired past the finality depth), the active-lanes sparse Merkle tree and the inactivity shortcut; each mined and chain block's `acceptedIdMerkleRoot` and the template's; a chain block whose header carries another is disqualified (`BadAcceptedIDMerkleRoot`); read by `OpChainblockSeqCommit` from the validating block's selected parent | same | **verified** (154 chain blocks and the template; 6 opcode spends with the node's texts) |
| Block hash | blake2b over DAA score, block count, parents and the ids of the block's transactions other than the coinbase: neither the miner nor the clock is in it, so the same history gives the same hashes, and a block mined again after a revert on the same parents with the same transactions takes the reverted block's hash; `blockHeaderHash` gives the node's hash from the node's header fields, but the simulator computes no UTXO commitment or PoW-level parents | real header hash | simulator-only (header hash function **verified** 1306 / 1306) |
| Pruning | anchored at genesis | moving pruning point (genesis on a DAG shallower than the pruning depth, as recorded) | dev convenience |
| Snapshots / revert | in-memory; the GHOSTDAG data and the acceptance state of the restored blocks are kept; what was computed for the blocks a revert drops (acceptance diffs, chain verdicts, commitments, miners) is dropped with them, so a block mined afterwards with a dropped block's hash starts clean (`snapshot-revert-remine.test.ts`) | — | dev convenience |

## How it was verified

`.tmp/dag-parity` scratch experiments (not in the repository) against isolated rusty-kaspad v2.1.0 simnet nodes:

| Metric | Before (3-dec-2026) | After |
| :-- | :-- | :-- |
| 610-block DAG with parallel and red blocks, engine at K = 124: selected parent / blue score / blues / reds | 100 % / 71.8 % / 99.8 % / 99.8 % | 100 % on every field, blue work too |
| Same DAG, per-block DAA score (simulator node replay) | 0 / 610 | 610 / 610 |
| Virtual DAA score / past median time on the node's hashes | — | equal / equal (to the millisecond) |
| 15 timelock boundary vectors (tx lock time by DAA and time, sequence lock, script CLTV / CSV) on the simulator node | 11 / 15 | 15 / 15 |
| Double-spend reorg: tx in a merged branch, faucet funds | lost / lost | accepted / kept, as on the node |
| 1305-block node DAG (siblings with a fee tx, a red block, a chained pair, 40 parallel tips, a template with four crafted txs, a block spending an immature coinbase) replayed block by block: coinbase ids / chain flags / disqualified blocks | — | 1305 / 1305, 1305 / 1305, the node's two (X, D) |
| Same DAG: sink, virtual parents, virtual DAA score; accepted crafted txs (immature spend, bad signature, valid, sequence lock); balances of 14 labelled addresses | — | equal; only the valid one, as on the node; 14 / 14 |
| Header hash and hash merkle root from the node's fields and transactions | — | 1306 / 1306 |

Regression tests: `test/dag-parity-node-fixture.test.ts` and `test/dag-acceptance-node-fixture.test.ts` (hermetic: the
recorded DAGs and verdicts in `test/fixtures/`), `test/dag-header-rules.test.ts` (parent and mergeset rules, virtual
parents within the budget) and `test/dag-parity.simnet.test.ts` (live, two nodes; it also replays node A's whole DAG
through `DagChain.submitBlock` and compares chain flags, sink, virtual, every accepted transaction and every address
balance with the node's). Merge depth / finality, difficulty and the sequencing commitment:
`test/depth-finality-node-fixture.test.ts`, `test/difficulty-node-fixture.test.ts` and
`test/seq-commit-node-fixture.test.ts` (hermetic) with their live twins `*.simnet.test.ts`.

## Not verified / known gaps

- **Hash-dependent ties.** Simulator block hashes are not the node's, so where the selected parent is decided by the hash
  (equal blue work) the simulator may pick the other parent than the node would for "the same" DAG; it does in about
  half of the blocks of the wide test DAG. The rule is the node's; the hashes are not. The same tie-breaks move the past
  median time window: replaying the node's DAG with simulator hashes gave a past median time 5 ms away from the node's.
- **Merge depth, finality and difficulty at simnet's own parameters** (36 000 / 432 000 blocks, a 661 × 40 window) were
  verified only through `--override-params-file` with small values (`depth-finality.simnet.test.ts`,
  `difficulty.simnet.test.ts`): the rules are the same code paths, the full-size depths were not reached. No proof of
  work is done or checked (simnet skips it too).
- **Header fields**: UTXO commitment (MuHash), parents by level (PoW levels from the real hash) and nonce are not
  computed, so simulator block hashes are not the node's (see "Hash-dependent ties"). The sequencing commitment is
  computed (verified with `seq-commit.simnet.test.ts` at finality depth 30 through `--override-params-file`).
- **Virtual parents draw**: beyond the first half of max parents the node picks at random among up to 3 × max parents
  candidates; the simulator keeps them in blue-work order, one of the node's possible outcomes.
- **Template**: `getBlockTemplate` carries the virtual's parents, version 2, the virtual's bits and sequencing commitment, but no coinbase; the
  simulator's own template (`mine()`) is the node's (ready transactions valid in the virtual's UTXO state).
- **Background miner** keeps every block in memory (no pruning, no limit).
