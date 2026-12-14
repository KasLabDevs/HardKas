---
channel: verify-your-tx
sources:
  - docs/start/receipts-and-levels.md
  - README.md
---
# 🔍 Facts, Identifiers & Immutable Artifacts

HardKAS records **facts** (`hashVersion: 5`) and **derives states** from them under a versioned policy:
• `plan.json` (`hardkas.txPlan`, written by `tx plan`) — inputs, outputs, fee, mass, network. No key involved.
• `signed.json` (`hardkas.signedTx`, written by `tx sign`) — signed tx & `txId`, linked to its plan.
• `txSubmission-<id>.json` (`hardkas.txSubmission.v1`, written by `tx send`) — what the node answered, `submitPoint` (DAA/sink), derived fee, endpoint.
• `txReceipt-<id>.json` (`hardkas.txReceipt`) — simulated ledger execution only.
• Observations (`hardkas.txObservation.v1`, written by `tx wait` / `tx status`) — each look at the node.

**Do not confuse identifiers:**
• `contentHash` / `artifactId`: SHA-256 over canonical content (omitting `createdAt` / `hardkasVersion`).
• `lineage.parentArtifactId`: points to the previous step; editing any file breaks verification (`ARTIFACT_HASH_MISMATCH`).
• `planId` / `signedId`: short labels (`plan-<16hex>`, `signed-<16hex>`).
• `txId`: transaction ID (`synthetic-<hash>` when simulated; pass `hardkas explain --tx <txId>` to locate its submission).

```bash
npx hardkas tx send signed.json --network simnet --yes --wait
npx hardkas tx receipt <txId> --json
npx hardkas tx status <txId> --address <addr>
```
📖 [Reading receipts and verification levels](repo:docs/start/receipts-and-levels.md)

<!-- embed -->
# 🚦 Transaction States

`tx status <txId>` and `tx wait <txId>` derive a state from recorded facts (never stored as static truth):

• `SUBMITTED` — `submitTransaction` succeeded on the node. ❗Does **not** mean it is in the DAG.
• `MEMPOOL_ACCEPTED` / `MEMPOOL_ORPHAN` — seen in that node's mempool; can still be dropped.
• `ACCEPTED` — accepted by a chain block of the node's virtual chain, below policy depth.
• `CONFIRMED` — accepting chain block has **≥ 100 blue-score confirmations** (HardKAS policy `hardkas.txStatusPolicy.default` v1, not a Kaspa protocol rule).
• `FINALIZED` — final by the Kaspa virtual-chain finality rule as seen by one node at one observation point.
• `REORGED` — evidence that acceptance was lost.
• `REJECTED_BY_NODE` — node answered and refused the submission.
• `INSUFFICIENT_EVIDENCE`, `CONFLICTING_OBSERVATIONS`, `UNOBSERVABLE_PRUNED` — evidence cannot decide.
• `SYNTHETIC_EXECUTED` — executed by the simulated ledger (says nothing about a real network).

> **Submitted, accepted, confirmed, and final are four different things.** `tx send` succeeding proves only the first.

<!-- embed -->
# ✅ Three Levels of Verification

```bash
npx hardkas artifact verify signed.json
npx hardkas artifact verify signed.json --network simnet --require consensus
npx hardkas artifact verify signed.json --address <addr> --network simnet
```

**1. Integrity** — `INTEGRITY_VERIFIED` or failure (`ARTIFACT_HASH_MISMATCH`, …)
Decided by the file alone, offline, on every network (mainnet included, offline only).
**2. Network** — `NETWORK_OBSERVED` / `NOT_OBSERVED` / `NOT_CHECKED`
Decided by one synced node of the artifact's own network (virtual chain, UTXO set, or mempool).
**3. Consensus** — `CONSENSUS_CONFIRMED` / `NOT_CONFIRMED` / `NOT_CHECKED`
Inclusion at the policy's blue-score depth (100 by default) on a synced node.

`--require integrity|network|consensus` sets the minimum exit-0 level (`VERIFICATION_LEVEL_NOT_REACHED` otherwise).

**Important boundaries:**
• Mempool is not consensus (`NETWORK_OBSERVED`, never `CONSENSUS_CONFIRMED`).
• **Evidence does not expire:** artifacts >30 days old still verify with a `STALE_ARTIFACT` warning; only pre-execution signing/sending refuses them (`STALE_ARTIFACT_REFUSED`).
• `artifact verify` checks that the node reports the expected network (`ARTIFACT_NETWORK_MISMATCH`) and notes `ARTIFACT_ORIGIN_NOT_AUTHENTICATED` (origin is self-recorded unless independently verified on-node).
• Mainnet is verified **offline only**.

<!-- embed -->
# 🧬 Lineage, Why & Offline Replay

Inspect provenance and human-readable summaries of any artifact:
```bash
npx hardkas artifact lineage tx-signed.json
npx hardkas why <artifactId>       # walks receipt -> signed -> plan
npx hardkas explain <artifactId>   # explains a single artifact
npx hardkas verify                 # verifies all hashes + lineage in .hardkas/artifacts/
```

**Deterministic Replay (simulated runs only)**
`replay verify` reconstructs a simulated workflow from its `TxReceipt` and checks determinism. Real-node sends write a `TxSubmission` and refuse replay (`REPLAY_MODE_UNSUPPORTED` — use `artifact verify --network` and `tx status` instead).
```bash
npx hardkas replay verify <receipt-path-or-artifactId>
```
```ts
// SDK: replay is addressed by the receipt's contentHash, not by txId
const replay = await sdk.replay.verify(receipt.contentHash);
```

📖 [Artifact Auditing](repo:docs/guides/artifact-auditing.md) · [Replay Verification](repo:docs/guides/replay-verification.md) · [Artifacts & Evidence](repo:docs/concepts/artifacts-and-evidence.md)
