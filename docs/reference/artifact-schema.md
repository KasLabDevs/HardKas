---
title: "Artifact Schema Reference"
description: "The common header of every HardKAS artifact (schema, version, hash version), the fields of txPlan and signedTx, and the levels of artifact verify."
---

# Artifact Schema Reference

Every artifact shares a common header:
```json
{
  "schema": HardkasSchemas.TxPlan,
  "schemaVersion": HardkasSchemas.ArtifactV1,
  "hardkasVersion": "1.0.2",
  "hashVersion": 5,
  "createdAt": "2026-06-06T12:00:00Z"
}
```

`hashVersion` is the identity scheme the `contentHash` was computed with. HardKAS writes **5** (`CURRENT_HASH_VERSION` in `@hardkas/artifacts`) and reads 1 to 5. An artifact of hash version 4 or lower is read with the `LEGACY` authentication scope, which no decision path (a replay verdict, for example) accepts. Re-issue it with `hardkas artifact migrate <path> --to 5` (see `docs/migrations/0.12-to-0.13.md`).

## `txPlan` Specifics
- `networkId`: The target Kaspa network.
- `amountSompi`: The exact transfer amount.
- `from.address`: Source address.
- `to.address`: Destination address.

## `signedTx` Specifics
- `sourcePlanId`: The parent plan's `planId` (for example `plan-e260046f110236f6`); the plan's hash is `lineage.parentArtifactId`.
- `signedTransaction.payload`: The raw hex string to be broadcast to the node.

## Verification levels (`hardkas artifact verify`)

`artifact verify <file>` reports three levels in `result.levels`. Each level says what it rests on; a level that was not checked is `NOT_CHECKED` with a reason, never a pass.

| Level | Meaning | Needs |
| :-- | :-- | :-- |
| `INTEGRITY_VERIFIED` | The artifact's own content hash, schema and coherence (for a Silver record: its node's reported network and its addresses agree with the network it names). | Nothing: offline, on every network, mainnet included. |
| `NETWORK_OBSERVED` | One node of the artifact's own network sees the transaction: accepted in its virtual chain, an output of it in its UTXO set, or in its mempool. The level carries the node's identity (type, evidence, trust, sync state), the source and the scope of the look. | `--network`, `--url` or `--since`; a node that proves its identity. |
| `CONSENSUS_CONFIRMED` | Inclusion with at least the declared policy's blue-score depth (default: the HardKAS product policy, 100; `--min-confirmations`) on a node that says it is synced. A policy depth seen by one node at one point: not irreversible finality. | As above, and a synced node. |

Rules:

- **Mainnet needs a node you name.** For a mainnet artifact (experimental, read-only in 1.0.2) the network levels read a mainnet node from `--url` or the workspace config (`wss://` for a node on another machine); with none they are `NOT_CHECKED` (`NETWORK_ENDPOINT_REQUIRED`). 1.0.1 and earlier verify mainnet artifacts offline only (`MAINNET_NETWORK_CHECK_BLOCKED`).
- **Mempool is not confirmation** (`MEMPOOL_IS_NOT_CONFIRMATION`). A node that does not say it is synced never confirms (`NODE_NOT_SYNCED`).
- **A simulated artifact exists on no network.** Its only node evidence is the simulator's own; the network levels are `NOT_CHECKED` (`SIMULATED_ARTIFACT`). The HardKAS simulator answering at a URL is never a node.
- **One network is never read as another.** `--network` must be the artifact's own (`ARTIFACT_NETWORK_MISMATCH`), and the node must report it. An address prefix proves no network: every testnet shares `kaspatest`.
- **No node is asked about an artifact that failed integrity.** A directory is verified offline only.
- `--require integrity|network|consensus` makes the command fail (`VERIFICATION_LEVEL_NOT_REACHED`, exit 1) when the level is not reached.
- **What a node cannot show is a limitation, not inexistence.** A transaction the node was asked about and does not show is `NOT_OBSERVED`, with one of two reasons, and `network.window` says what the look read (its start, how that start was chosen, whether it reached the node's tip, whether a pruning-point start is the genesis):
  - `NOT_FOUND` only where absence is established: a node that says it is synced, the whole virtual-chain window up to the node's tip, from a start that precedes any acceptance (`--since`, the artifact's own submit point while the node still serves it, or a pruning point that is the genesis), nothing in the mempool and no output in the UTXO set;
  - `NOT_OBSERVABLE_HERE` otherwise, with `network.causes`: `NODE_NOT_SYNCED` (an unsynced node gives no negative, as it gives no confirmation), `PRUNED_HISTORY` (the chain could only be read from the node's pruning point), `CURSOR_NOT_SERVED` (the artifact's submit point is pruned or unknown to the node), `SCAN_INCOMPLETE` (the read stopped before the tip), `NO_CHAIN_START`, and for the UTXO set `OUTPUTS_SPENT_OR_ABSENT` (spent since, or never created: the set cannot tell), `NO_OUTPUTS_NAMED` (a submission) or `UTXO_LOOKUP_FAILED`. An old transaction, confirmed long ago with its outputs spent, looks like this. Consensus is then `NOT_CONFIRMED` with the same reason: this node says nothing about it either way.

The node identity (`hardkas.networkIdentity.v1`, `@hardkas/core`) keeps apart the network family and id, the id the node reported, the endpoint, the node type (`rusty-kaspad`, `simulator`, `unverified`), the identity evidence (a container whose image digest was compared, or only what the endpoint reported), the sync state and the trust level. A node proven by its endpoint carries no image digest: none was compared.

Silver records name `simnet`, `devnet` or `testnet-<n>`; `mainnet` is accepted only to be verified offline (no command writes one). Records evidenced by a node HardKAS does not manage have `mode: "rpc"`; earlier records said `localnet` and are read by their `node.verification`.
