---
title: Build on Kaspa with AI
description: Canonical AI-agent guide for HardKAS — capabilities, CLI vs SDK routing, environment boundaries, and verified Kaspa L1 workflows.
---

# Build on Kaspa with AI

HardKAS is an open-source, local-first development framework for **Kaspa L1**: a CLI and a TypeScript SDK to plan, send and verify transactions and SilverScript contracts on your own simnet node. For an agent it is a transaction planner/signer, a SilverScript toolchain wrapper and an artifact verifier.

> [!IMPORTANT]
> **Kaspa L1 is a Proof-of-Work UTXO BlockDAG, NOT an EVM.**
> - Do not write Solidity or EVM RPC scripts for Kaspa L1.
> - Do not write custom `kaspa-wasm` payment/signing scripts when a HardKAS CLI command or SDK method already implements the operation.
> - Do not treat `simulated` ledger runs or local `silver test` (`SCRIPT_VM`) runs as real node consensus proof.

## Versions & Pinned Toolchain

- **Repository development version:** `1.0.2` (may be ahead of npm `latest`; check `npm view @hardkas/cli dist-tags` and use `npx @hardkas/cli@latest` when installing from npm outside the monorepo)
- **Localnet node (`--profile toccata-v2`):** `rusty-kaspad` `v2.1.0` (container `hardkas-kaspad-toccata-v2`, JSON wRPC port `18210`; custom Docker setups may publish another port such as `26510`)
- **SilverScript compiler:** `silverc` `v1.0.0` (installed via `hardkas toolchain install silverc`)
- **Node.js requirement:** `24.22.1`

## What HardKAS Does (and Does Not Do)

| Area | Status in this release | Notes for agents |
| :--- | :--- | :--- |
| Payments (`tx plan`, `tx sign`, `tx send`, `tx wait`, `tx status`) | Verified on `simnet` | Uses upstream `kaspa-wasm` Generator; supports Schnorr & ECDSA, CLTV (`--lock-time-daa` / `--lock-time-ms`), and multi-recipient batches. |
| SilverScript P2SH (`silver compile`, `verify`, `deploy`, `spend`) | Verified on `simnet` | Compiles `.sil` with pinned `silverc v1.0.0`, deploys and spends v0 P2SH contracts. |
| Toccata 1:1 Covenants (`silver covenant genesis`, `transition`, `inspect`) | Verified on `simnet` | Real v1 transactions on `rusty-kaspad v2.1.0` with `covenant_id` lineage checks. |
| Artifact & Receipt Verification (`artifact inspect`, `artifact verify`, `tx receipt`) | Verified | Integrity check works offline on all networks; network & consensus checks query a real node of the artifact's network. |
| `silver covenant start\|advance` (1:N, N:M), `silver engine`, `kcc20`, `silver test --on-node`, `wallet hd`, `accounts consolidate` | **Preview** | Proven on `simnet`; most were also exercised on Testnet-10 in dated maintainer runs. They may change in a minor release: do not present them as stable. |
| `zk toccata spend`, `testnet-10` | **Experimental** | Explicitly opt-in or experimental; do not present them as stable. |
| `silver test`, `silver debug`, `silver preflight` (local runner) | **Unverified (`SCRIPT_VM`)** | Requires `--allow-unverified-runner` with a local build; **never** independent consensus proof. Use `--on-node` or real node spends for consensus checks. |
| `mainnet` (reads only) | **Experimental, read-only** | HardKAS 1.0.2 reads a node the user names (`wss://` when remote; `experimental: true` and `allowPublic: true` in the SDK). It signs nothing, asks no wallet to sign and sends nothing on mainnet, on any route: every signature is `MAINNET_SIGNING_DISABLED` and every send `MAINNET_BROADCAST_DISABLED`, and no flag, option, environment variable or configuration turns them on. Do not try to send on mainnet. 1.0.1 and earlier refuse all of mainnet. See the [security model](../concepts/security-model.md#mainnet). |
| `vProgs`, trustless bridges, `@hardkas/l2`, `@hardkas/pskt-native` | **Not supported / Not published** | Only offline artifact inspection for vProgs; do not invent bridge or L2 commands. |

## Environment Matrix

| Environment | `network` flag | Node required | Consensus proof? | Typical use |
| :--- | :--- | :--- | :--- | :--- |
| In-memory ledger | `simulated` | No | **No** (synthetic UTXOs, no script VM) | Fast local loop, `replay verify` |
| Managed or custom simnet | `simnet` | Yes (`rusty-kaspad 2.1.0`) | **Yes** (local node consensus) | Payments, SilverScript P2SH, Toccata v1 covenants |
| Public Testnet-10 | `testnet-10` | Yes (opt-in) | Yes (experimental) | Public test funds only (`experimental: true`, `allowPublic: true`) |
| Mainnet | `mainnet` | Yes (a node the user names) | Reads only (experimental) | Reads only: HardKAS 1.0.2 signs and sends nothing on mainnet |

## First Checks Before Running Tasks

Run these machine-readable checks first so you never assume unavailable features:

```bash
hardkas doctor --json
hardkas silver doctor --network simnet --json
```

In TypeScript SDK code, call `sdk.capabilities.get()` before invoking optional or experimental namespaces.

## Canonical Entry Points

- **Step-by-step agent recipes (6 core tasks):** [Canonical Workflows](./workflows.md)
- **Error codes & recovery:** [AI Troubleshooting](./troubleshooting.md)
- **Agent setup for Claude Code & Cursor:** [Claude Code & Cursor Guide](./claude-code-and-cursor.md)
- **Machine-readable maps:** [`/llms.txt`](https://hardkas.dev/llms.txt) (short navigation map) and [`/llms-full.txt`](https://hardkas.dev/llms-full.txt) (complete AI reference)
- **Full human guide for simnet:** `docs/start/build-on-simnet.md` in the repository
- **Video tutorials:** [KasLabDevs on YouTube](https://www.youtube.com/@kaslabdevs)
