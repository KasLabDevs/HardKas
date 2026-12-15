---
channel: what-is-hardkas
sources:
  - README.md
  - docs/README.md
  - docs/concepts/why-hardkas.md
  - docs/status/claims.generated.md
---
# 📌 What is HardKAS? (v{{version}})

**HardKAS** is an open-source, **local-first** development framework for **Kaspa L1**: a CLI (`@hardkas/cli`), a TypeScript SDK (`@hardkas/sdk`), and a visual desktop workbench ([HardKAS IDE]({{ideRepoUrl}})) to plan, send, and verify transactions and SilverScript contracts on your own simnet node. It is an independent community project (MIT), not an official Kaspa tool.

Inspired by **Hardhat** and **Foundry**, HardKAS drives Kaspa's official tools (`rusty-kaspad`, `kaspa-wasm`, `silverc`) and provides:
• 🧪 **Instant In-Memory Simulator** (experimental / simulated ledger): test Kaspa transaction workflows locally in seconds with no node and no Docker.
• 🐳 **Managed Docker Localnet**: one-command local `simnet` running official `rusty-kaspad v2.1.0` (pinned by digest) with automated CPU mining and treasury seeding.
• 👥 **Deterministic Accounts**: pre-configured `alice` … `erin` accounts plus encrypted development keystores and optional BIP39 HD wallets.
• 🧩 **SilverScript & Covenants Toolchain**: managed `silverc v1.0.0`, P2SH deploy/spend, and Toccata 1:1 auth-bound covenants (plus experimental 1:N, N:M, KCC-20 & ZK locks).
• 🔐 **Cryptographic Artifacts**: every plan, signed payload, receipt, submission, and observation is hashed (`hashVersion: 5`) into immutable JSON artifacts verifiable offline.

> ⚠️ **Kaspa L1 is a UTXO BlockDAG, NOT an EVM.** HardKAS is built from first principles for Kaspa's UTXO and Kaspa Script architecture without pretending Kaspa is an EVM or executing Solidity bytecode on L1.

📖 [README](repo:README.md) · [Kaspa L1 Development Framework](repo:docs/concepts/kaspa-l1-development-framework.md) · [HardKAS vs kaspa-wasm](repo:docs/concepts/hardkas-vs-kaspa-wasm.md)

<!-- embed -->
# 🎯 What Problem Does It Solve?

In a typical wallet or SDK, the transaction flow happens opaquely in memory:
```txt
request -> mutation -> hope
create tx -> sign -> send
```
If something fails (node rejection, invalid signature, process crash), diagnostic state is lost.

HardKAS **forces the pipeline to halt and checkpoint at every critical boundary**:
```txt
intent -> artifact -> verification -> execution -> replay / node check
plan -> txPlan.json -> artifact verify -> sign -> signedTx.json -> send -> receipt/submission.json
```

**Why it is designed this way:**
1️⃣ **Reproducibility & Debugging**: if a transaction fails, you have the exact `txPlan.json` artifact on disk to inspect, share, or verify offline without risking funds.
2️⃣ **Auditing (The Signer Does Not Own Planning)**: planning and signing are isolated. An auditor, CI pipeline, or user can inspect `txPlan.json` **before** any key is touched.
3️⃣ **Security**: private keys exist only transiently during signing, and every send validates plan consistency (`SIGNED_PLAN_MISMATCH`), node sync (`NODE_NOT_SYNCED`), and network guards.
4️⃣ **Stability**: UTXO selection uses the official `kaspa-wasm` Generator before signing, bounded within safe memory and network transaction mass limits.

📖 [Why HardKAS is Designed This Way](repo:docs/concepts/why-hardkas.md)

<!-- embed -->
# ⚖️ HardKAS vs. Hardhat & Foundry

**Ledger Model**
Ethereum: Account-based global state · **Kaspa (HardKAS): UTXO Proof-of-Work GHOSTDAG (BlockDAG)**

**Smart Contracts**
Ethereum: EVM Bytecode (Solidity / Vyper) · **Kaspa: Kaspa Script & SilverScript Covenants (Toccata)**

**Fast Unit Testing**
Ethereum: Hardhat Network / Anvil · **Kaspa: HardKAS Simulator / Simulated Ledger**

**Local Node Testing**
Ethereum: Local `geth` or `anvil` · **Kaspa: Managed Docker `rusty-kaspad` v2.1.0 on `simnet` with CPU miner**

**State Inspection**
Ethereum: Transaction traces & state diffs · **Kaspa: Verifiable JSON Artifacts (`TxPlan`, `SignedTx`, `TxReceipt` / `TxSubmission`)**

**Verification & Debug**
Ethereum: `console.log` · **Kaspa: Offline `artifact verify`, node `tx status`, and deterministic simulator replay**

**IDE & Agent Tooling**
Ethereum: Remix / Foundry · **Kaspa: HardKAS IDE (`hardkas.dev/ide`), Dev Server (`hardkas dev`), and `llms.txt` / MCP**

📖 [Hardhat for Kaspa Guide](repo:docs/guides/hardhat-for-kaspa.md)

<!-- embed -->
# 🚫 What HardKAS Is Not (& 1.0.0 Claims)

HardKAS is **not**:
• a production wallet or custody software (development keys only)
• a consensus layer (the `rusty-kaspad` node decides what is valid)
• a trustless bridge (`@hardkas/l2` & `@hardkas/ext-l2` are unpublished; `@hardkas/bridge-local` is an offline lab)
• network evidence when run in `simulated` mode (simulated runs execute no Kaspa script)

**Official `{{version}}` Claims (`LOCAL_FIRST_DEVELOPER_RUNTIME_HARDENED`):**
• Local-first runtime, Toccata v2 localnet baseline, corpus verifier, release gauntlet, SDK/CLI parity: **`READY`**
• `artifactCoherence`: **`READY_MATCH`** · `runtimeOutcome`: **`PARTIAL`** · `vmConsensusEquivalence`: **`NOT_CLAIMED`**
• `mainnet`: **`BLOCKED_BY_POLICY`** 🔒 (no connection, reads included, no signing, no broadcast)
• `testnet`: **`BLOCKED_BY_POLICY`** by default (experimental opt-in via `experimental: true` + `network.allowPublic: true`)

📖 [Release Claims (generated)](repo:docs/status/claims.generated.md) · [Limitations](repo:docs/status/limitations.md) · [What Works](repo:docs/start/what-works.md)
