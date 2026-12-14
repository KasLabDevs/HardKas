# Simulator fixture recorders

The scripts that recorded `packages/simulator/test/fixtures/rusty-kaspad-v2.1.0-simnet-*.json` from a real
rusty-kaspad v2.1.0 on an isolated simnet. They are here so the fixtures can be recorded again when the node moves.
No gate, lint or typecheck runs them. They need Docker (the node's container, through `@hardkas/testing` and
`packages/simulator/test/helpers/kaspad-node.ts`) and the managed kaspa-wasm.

They were moved here from a scratch folder on 2026-12-11 and their paths made relative to the repository. After the
move, on Windows 11, the two exporters and `record-seq.ts` in replay mode (`SEQ_REPLAY_ONLY=1`, `REC_WRITE=1`) were
run on the raw records of 2026-12-02/03 and gave the dag-parity, acceptance and seq-commit fixtures byte for byte.
**The parts that talk to a node (`exp*`, `probe4`, every `record-*` without replay) have not been run since the
move.** The `REC_ZK=r0` switch of `record-zk.ts` is new and has never run; before the move the zk-r0 fixture was
written from the same scenario by a script that was not kept.

Raw records go to `.tmp/dag-parity/out/` (git-ignored). Run everything from the repository root.

| Fixture | How it is recorded |
| :-- | :-- |
| `…-dag-parity.json` | `npx tsx scripts/simulator-recorders/exp1-collect.ts`, then `exp2-timelocks.ts`, then `exp3-reorg.ts`, then `export-fixture.ts` |
| `…-acceptance.json` | `npx tsx scripts/simulator-recorders/probe4.ts`, then `exp4-facts.ts`, then `export-acceptance-fixture.ts` |
| `…-mempool.json` | `npx vitest run --config scripts/simulator-recorders/vitest.record.config.ts` (writes the fixture) |
| `…-depth-finality.json` | the same command with `REC_FILE=record-depth.ts` and `REC_WRITE=1` |
| `…-difficulty.json` | `REC_FILE=record-difficulty.ts`, `REC_WRITE=1` |
| `…-seq-commit.json` | `REC_FILE=record-seq.ts`, `REC_WRITE=1` (`SEQ_REPLAY_ONLY=1` reuses the last record, no node) |
| `…-zk-precompile.json` | `REC_FILE=record-zk.ts`, `REC_NODE=1`, `REC_WRITE=1` |
| `…-zk-r0-succinct.json` | `REC_FILE=record-zk.ts`, `REC_ZK=r0`, `REC_NODE=1`, `REC_WRITE=1` |

Without `REC_WRITE=1` a recorder only prints the differences between the node and the simulator and leaves the
fixture alone (`record-mempool.ts` always writes it).

After recording, the hermetic twins (`packages/simulator/test/*-node-fixture.test.ts`) must pass on the new fixture,
and a fixture's `source` line should name the node image by digest and the day it was recorded. The fixtures of
2026-12-02/03 name the tag `kaspanet/rusty-kaspad:v2.1.0`; the digest they were recorded with was not written down.

`check4.ts` is not a recorder: given a record's file name it checks the simulator's hashing against the recorded
blocks (`npx tsx scripts/simulator-recorders/check4.ts exp4-dag.json`), and the exporters take `rpcTxToSim` from it.
