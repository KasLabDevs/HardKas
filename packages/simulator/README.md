# @hardkas/simulator

Documentation: [hardkas.dev/docs](https://hardkas.dev/docs/) · Website: [hardkas.dev](https://hardkas.dev)

**Status: EXPERIMENTAL.** An in-memory Kaspa node for local development and fast tests: it starts without Docker,
answers the wRPC (SerdeJson) and an HTTP JSON-RPC like rusty-kaspad 2.1.0, mines on demand, and takes snapshots.
It **approximates** the node's rules. It is **not consensus-equivalent** and nothing it accepts or refuses is evidence of
what a rusty-kaspad would do: validate timelocks, covenants, masses and transaction rules against a real node (the
simnet harness of `@hardkas/testing`).

```ts
import { createKaspaSimulator, SimulatorRpcServer } from "@hardkas/simulator";
const sim = createKaspaSimulator({ networkId: "simnet", bootstrapDevAccounts: true });
const server = new SimulatorRpcServer(sim);
const { wsUrl } = await server.start({ port: 19110 }); // loopback by default
```

CLI: `hardkas simulator start` or the `kaspa-simulator` binary (`--help`).

## Identity: never the canonical node

- `getServerInfo`/`getInfo` report `2.1.0-kaspa-simulator` (`SIMULATOR_SERVER_VERSION`).
- `@hardkas/core` keeps a separate expectation for it (`SIMULATOR_NODE_EXPECTATION`, kind `kaspa-simulator`, own port,
  no container). The canonical expectation (container, image digest, endpoint) refuses it, so `hardkas localnet`,
  `hardkas silver deploy|spend|covenant`, `capabilities` and `SimnetNodeHarness.attach` never take it for rusty-kaspad.
- `HARDKAS_SIMULATOR` / `HARDKAS_ALLOW_SIMULATOR_NODE` have no effect (they used to switch the canonical check off).
- Default port 19110: never a canonical localnet port nor a Kaspa network's. `mainnet` is refused (the dev accounts'
  keys derive from a public seed: never send real funds to them).

## What follows rusty-kaspa v2.1.0 (and from where)

| Area | Source of truth |
| :-- | :-- |
| Signature hash | `@hardkas/core` (upstream vectors) |
| v0 transaction id | local hasher (`id_v0`), checked against kaspa-wasm |
| v1 transaction id | the managed kaspa-wasm; without it `SIMULATOR_TXID_V1_UNAVAILABLE` (no fallback). The coinbase's, which the simulator builds itself, by a local `id_v1` hasher checked against the node's ids |
| Masses | `@hardkas/tx-builder` v1-mass (compute, transient normalized, KIP-9 storage with covenant plurality) |
| Relay fee | 100 sompi per gram of max(compute, normalized transient); storage mass not charged (`RejectInsufficientComputeFee` / `TransientFee` texts) |
| Mempool | `mining/src/mempool` in the node's order: coinbase, already accepted (cache of 1200 DAA scores), duplicate, limits in isolation (gas 1 000 000 000, `RejectGas`; then compute 500 000, transient 1 000 000; no 100 000 standard bound), standard outputs (script class and version), replace by fee (`submitTransactionReplacement`: exactly one double spend, strictly higher feerate over max(compute, normalized transient, storage), replaced transaction removed with its redeemers), orphans (`allowOrphan` honoured only with `unsafeRpc: true`, as `--unsaferpc`; duplicate, double spend, mass, 500 high-priority orphans, unorphaning; RPC orphans never expire), storage mass 500 000, standard inputs (P2SH ≤ 15 sig ops). Rejections carry the node's text, `Rejected transaction <id>: <rule>`, and the upstream variant as `code`. Verified: 69 operations, same verdicts and texts (`mempool-rules.simnet.test.ts`, hermetic twin on a recorded node log). The gas limit is not among those 69: it follows `check_transaction_limits.rs` as read, not a node recording |
| Standardness | `ScriptClass::from_script` and `p2sh_sig_scanner`; kaspad always enforces it (`relay_non_std_transactions = false`); no dust rule (a tiny output fails its storage mass) |
| Coinbase maturity | 1000 DAA scores (10 BPS) |
| Fee estimate | `feerate/mod.rs` from the ready transactions' frontier (feerate³ weights, decayed average mass, outlier removal), `getFeeEstimateExperimental` verbose included: equal to the node's to the last bit in the recorded scenario. The node caches its answer for up to 1 s; the simulator does not |
| Unconfirmed chains | a child may spend a mempool parent's output (`UNACCEPTED_DAA_SCORE`); blocks take parents first |
| Acceptance | `calculate_utxo_state`: the chain block merging a block accepts its transactions in consensus order, each validated in UTXO context at the accepting block's DAA score (inputs, maturity, amounts, mass commitment, sequence locks, covenants, scripts); an invalid one is simply not accepted. A block whose coinbase is not the expected one, whose first parent is not its selected parent or whose own transactions are invalid is disqualified from the chain (verified: a node DAG of 1305 blocks replayed with the same chain, sink and accepted transactions, `docs/ghostdag-architecture.md`) |
| Coinbase | `coinbase.rs`: the merging block pays each blue of its mergeset its subsidy plus the fees it accepted, red rewards to its own miner; node payload and transaction id; subsidy schedule of `calc_block_subsidy` (simnet 50 KAS) |
| Virtual / sink | `sink_search_algorithm` (best qualified tip by blue work) and `pick_virtual_parents` (max parents: simnet 64, others 16; mergeset ≤ 248) |
| Block rules | `submitBlock`, in the node's order. Header: a given timestamp at most 132 s ahead of the clock (`TimeTooFarIntoTheFuture`), NoParents, TooManyParents, MissingParents, InvalidParentsRelation, a given DAA score and bits, a given timestamp after the past median time (`TimeTooOld`), MergeSetTooBig, ViolatingBoundedMergeDepth. Body: coinbase first and only once, every transaction valid in isolation, the block's compute (500 000), transient (1 000 000) and storage (500 000) masses, at most 50 lanes (subnetwork ids) and 1 000 000 000 gas per lane (`ExceedsLanesPerBlockLimit`, `ExceedsGasPerLaneLimit`), duplicates, double spends and chained transactions, payload blue score and subsidy, lock times final at the block's DAA score. The timestamp, mass, lane and gas rules follow the sources as read (`pre_ghostdag_validation.rs`, `post_pow_validation.rs`, `body_validation_in_isolation.rs`); no node recording covers them |
| Template | ready transactions only (no mempool parent) in the frontier's order (weight, fee, id) when they fit one block (the node's `TakeAllSelector`), skipping one that would open a 51st lane or whose gas does not fit what its lane has left (it stays in the pool), each valid in the virtual's UTXO context; an invalid one leaves the mempool (with its redeemers unless an input is missing). A mined block runs `handle_new_block_transactions` (removal, double spends with redeemers, accepted cache, unorphaning) |
| Header hash / hash merkle root | `header.rs` / `merkle.rs` (1306 / 1306 node blocks); `getBlock` reports the block's hash merkle root and the node's verbose data (children, mergeset blues and reds, `isChainBlock`) |
| GHOSTDAG | K = 124; selected parent, coloring, blue score and blue work as `ghostdag/protocol.rs` (verified field by field on a 610-block node DAG) |
| DAA score, past median time | `difficulty.rs` / `window.rs` / `past_median_time.rs` rules (verified per block and for the virtual); the mempool checks lock times and sequence locks against the virtual's |
| Difficulty | `window.rs` sampled difficulty window and `difficulty.rs` `calculate_difficulty_bits` (genesis / selected parent bits below the minimum window, then average target × measured / expected duration, capped at the maximum target); blue work is `calc_work` of each block's bits; `submitBlock` refuses a header whose DAA score or bits differ (`UnexpectedHeaderDaaScore`, `UnexpectedDifficulty`); `getBlockTemplate` carries the virtual's bits. Window, minimum and sample rate are options (`difficultyWindowSize`, `minDifficultyWindowSize`, `difficultySampleRate`, as kaspad's `--override-params-file`). Verified: 80 node blocks with 37 distinct bits, same DAA score, bits and blue work per block and for the virtual (`difficulty.simnet.test.ts`, hermetic twin on a recorded DAG) |
| Merge depth / finality | `block_depth.rs` (merge depth root, finality point), `check_bounded_merge_depth` (`ViolatingBoundedMergeDepth`: a red outside the merge depth root's future must be in the past of a kosherizing blue), `remove_bounded_merge_breaking_parents` and the finality rule of `sink_search_algorithm`; depths are options (`mergeDepth`, `finalityDepth`; defaults 36 000 / 432 000). Verified with two nodes at K = 4, merge depth 12, finality 40: same refused block, sink, virtual parents and per-block GHOSTDAG on 117 blocks (`depth-finality.simnet.test.ts`, hermetic twin) |
| ZK precompile | `OpZkPrecompile` (0xa6) with the Groth16 tag (0x20): tag cost 14 000 000 script units plus 250 000 per public input, verifying key / proof / inputs decoded as arkworks 0.6 (compressed BN254 points, subgroup checks, field ranges, trailing bytes), the pairing check, and the node's `ZK Integrity: …` error texts. Verified: 34 spends (3 valid, 31 invalid) with the node's verdicts and texts (`zk-precompile.simnet.test.ts`, hermetic twin on a recorded node log) |
| ZK precompile, RISC Zero succinct (0x21) | Tag cost 25 000 000 script units, then the eight stack items (claim, control index, control proof digests, seal, journal, image id, control id, hash function) go to rusty-kaspa v2.1.0's own Rust verifier (`crypto/txscript/src/zk_precompiles/risc0`, risc0-zkp 3.0.4 / risc0-circuit-recursion 4.0.4: STARK over BabyBear, Poseidon2 control root) compiled to WebAssembly (`wasm/risc0-succinct-verifier.wasm`, 474 KB, no imports, loaded on the first 0x21 spend; ~30 ms per receipt; source and Docker build in `native/risc0-succinct-verifier`). Verified: 32 spends of rusty-kaspa's own receipt (3 valid, accepted and paid at the version 1 and version 0 metering boundaries; 29 invalid: metering, stack, every parse error, claim / image id / journal / control bindings, corrupted seals) with the node's verdicts and texts (`zk-r0.simnet.test.ts`, hermetic twin on a recorded node log). Without the module the opcode fails closed (`SCRIPT_UNSUPPORTED_OPCODE`) |
| Sequencing commitment (KIP-21) | `consensus/seq-commit` hashing and `recompute_seq_commit`: per chain block, the mergeset's miner payload leaves and context (selected parent's timestamp, DAA and blue score), activity leaves per lane (subnetwork) in acceptance order, lane tips anchored on the active tip or, for a new or expired lane (untouched for more than the finality depth), on the parent's commitment, the 256-bit sparse Merkle tree of active lanes, and the inactivity shortcut (`compute_inactivity_shortcut_block`). It is each mined block's and chain block's `acceptedIdMerkleRoot`, the template's, and `submitBlock` disqualifies a chain block whose header carries another one (`BadAcceptedIDMerkleRoot`). Verified: 154 chain blocks and the template of a node DAG with user lanes, lane expiry and reactivation, mergesets of two and the shortcut past the genesis, same commitment (`seq-commit.simnet.test.ts`, hermetic twin on a recorded DAG) |
| `OpChainblockSeqCommit` (0xd4) | `opcodes/mod.rs` with `seq_commit_accessor.rs`: from the validating block's selected parent (the sink for the mempool and the template), an unknown block is "already pruned", a block off the selected chain "not selected", one with blue score + finality depth ≤ the point of view's "too deep", a push of another length than 32 "blockhash must be exactly 32 bytes long"; otherwise the block's commitment is pushed. Without the DAG's accessor (a bare `ScriptVM.execute`) it is an invalid opcode, as on the node. Verified: 6 spends (right and wrong commitment, sibling off the chain, unknown, too deep, 31 bytes) with the node's verdicts and texts, and rusty-kaspa's `script_tests.json` vector |

## Known divergences (do not rely on the simulator for these)

- **Script VM and covenants**: see the consensus notes of `src/script` (timelocks, covenant contexts and introspection were
  contrasted with a real node in the 6-nov-2026 audit; check every contract on simnet).
- **ZK opcodes**: with one RISC Zero succinct spend per block (its ~891 000 transient mass), the node picks the template's
  spend at random among the pool's; the simulator takes one of them in its own order.
- **GHOSTDAG / DAG**: simulator block hashes are not the node's (the header commits to fields the simulator does not
  compute, below), so hash tie-breaks (selected parent at equal blue work, window sampling) can differ from what the node
  would choose for the same shape. Replaying a node's blocks with their own hashes gives the node's answers.
- **Header commitments**: the UTXO commitment (MuHash of the UTXO set) is zero; parents by level hold only level 0 (no
  PoW levels, so no pruning proof). The sequencing commitment (accepted id merkle root) is computed, but only on simnet
  does the genesis stand for the node's (genesis.rs SIMNET_GENESIS hash); a DAG restored from a snapshot without its
  acceptance data has no commitments for new blocks (zero in `getBlock`, `OpChainblockSeqCommit` answers "too deep").
- **Pruning**: none. The pruning point stays at the genesis (as on a node whose DAG is shallower than the pruning
  depth, 1 080 000 at 10 BPS), nothing is ever pruned, and `pruning_depth` / pruning point movement are not modelled.
- **Difficulty / PoW**: bits follow the node's DAA, but no proof of work is checked or done (simnet's
  `skip_proof_of_work`); the RPC `estimateNetworkHashesPerSecond` is not offered.
- **Virtual parents**: the node draws the second half of them at random among the candidates; the simulator keeps them in
  blue-work order (one of the node's possible draws).
- **Mempool**: when the ready transactions exceed one block's mass the node samples them at random, weighted by
  feerate³; the simulator then fills greedily in frontier order. Every simulator submission is an RPC one (high
  priority), so there is no low-priority expiry, no P2P relay and no eviction of a full mempool (1 000 000 transactions).
  `getMempoolEntries` lists in insertion order (the node's order is a hash map's). The accepted-transaction cache is
  scanned every 100 DAA scores (the node also waits 10 s of wall clock). With several children of one parent removed
  together, the node's frontier average moves in hash-set order (last bits of a fee estimate may then differ). When a
  pool transaction is removed with its redeemers (replace by fee, a double spend in a block, an invalid template
  candidate), the simulator also removes the orphans that spend it; v2.1.0 keeps them (read from `orphan_pool.rs`, not
  observed on a node).
- **Networks other than simnet**: `devnet`, `testnet-10` and `testnet-11` take their address prefix, parents limit and
  subsidy rules, but start from simnet's genesis (timestamp, bits), so difficulty bits and commitments differ from a
  node of that network from the first block. rusty-kaspa v2.1.0 has no `testnet-11`.
- **Block template / headers**: `getBlockTemplate` gives the virtual's parents, header version 2, the virtual's bits and
  sequencing commitment, but no coinbase, a zero hash merkle root and UTXO commitment (not submittable: the simulator
  mines with `mine()`); block headers carry the hash merkle root, the sequencing commitment, a zero UTXO commitment and
  the genesis as pruning point.
- **RPC**: about 35 methods; an unknown one is an error (`SIMULATOR_RPC_METHOD_UNSUPPORTED`). `getTransaction` is a
  simulator extension. Browser origins are refused unless allowed (`allowedOrigins`); the `kaspasim_*` dev methods can be
  switched off (`devMethods: false`).

## Tests

`pnpm --filter @hardkas/simulator test` runs the unit suite: it checks the simulator against itself (and kaspa-wasm
where a test says so), never against a live node; `dag-parity-node-fixture.test.ts`,
`dag-acceptance-node-fixture.test.ts`, `depth-finality-node-fixture.test.ts`, `difficulty-node-fixture.test.ts` and
`seq-commit-node-fixture.test.ts` replay DAGs recorded from one, and `mempool-rules-node-fixture.test.ts` and `zk-precompile-node-fixture.test.ts`
compare with a recorded node log (`test/fixtures/`). Tests that need the managed kaspa-wasm are skipped, with the reason, when it
is not installed. Comparisons with rusty-kaspad are `*.simnet.test.ts` (Docker; they fail without the node).
