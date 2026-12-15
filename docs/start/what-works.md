---
title: What works in this release
description: Which HardKAS features are verified on a real rusty-kaspad node and on which network, which are preview, experimental or unverified, and which are unsupported.
url: /capabilities
---

# What works in this release

In this release HardKAS is verified against a real `rusty-kaspad` node on a local simnet; Testnet-10 is an experimental
opt-in with test funds. Mainnet support is experimental and read-only (HardKAS 1.0.2 signs and sends nothing there),
and checked only against local stand-in nodes.

A plain table for a team deciding what to build on. The authoritative claim
values are generated from the code in [Release Claims](../status/claims.generated.md);
this page explains them by feature and says where each one was checked against
a real node.

Two different things appear side by side:

- **What Kaspa L1 does**: the consensus rules of the node (`rusty-kaspad`),
  which HardKAS does not reimplement and does not replace.
- **What HardKAS does**: planning, signing, records, observation and checks
  around those rules. "Verified" below means a real `rusty-kaspad` v2.1.0
  (pinned by digest) accepted or refused what HardKAS built, with the expected
  result. A simulator result never counts.

> [!WARNING]
> **Mainnet: experimental, read-only** (1.0.1 and earlier refuse it). HardKAS
> 1.0.2 reads from a node you name; it signs nothing, asks no wallet to sign and
> sends nothing there. HardKAS never holds a mainnet key, and SilverScript,
> covenants, KCC-20, escrow, ZK and version-1 transactions stay refused there. No
> mainnet node was used to check
> it: HardKAS's tests reach mainnet only through local stand-in nodes. **Testnet-10:** only for teams that hold testnet
> funds, behind an explicit opt-in. Payments, contracts and covenants were exercised there with `0.13.0-rc.1`, ZK
> locks with the release candidate of 2026-11-13, and the newer commands (covenant topologies and the v1 engine from
> the CLI, KCC-20, `silver test --on-node`, HD wallets) between 2026-11-21 and 2026-11-24, the last run with `1.0.0`
> (see Preview and experimental below); not every command was, and no run used a later version. **vProgs** is not
> active. **No trustless bridge** exists in HardKAS.

## Verified against a real node

| Feature | What Kaspa L1 does | What HardKAS does | Verified on |
| :-- | :-- | :-- | :-- |
| Payment (transaction v0): plan, sign, send | validates the spend, its signatures, mass and fee | plans with the official `kaspa-wasm` Generator, signs (Schnorr), records plan, signed transaction and submission | simnet (this guide); devnet (own node) |
| Payment to several recipients in one transaction | validates the spend, its mass and fee | `sdk.tx.plan({ outputs })`, `tx plan --to <recipient>=<kas>` (repeated), `tx batch --one-transaction`: one output per recipient, one change, one fee, one submission; more than fit in one standard transaction (about 193) refused before signing (`TOO_MANY_OUTPUTS`) | simnet (`tx-batch-one-transaction.simnet`: 3, 20 and 193 recipients) |
| No double send | refuses a second spend of the same outputs | `tx send` sends a recorded or already-seen transaction no second time (`ALREADY_SUBMITTED`) | simnet |
| Waiting and status (`tx wait`, `tx status`) | virtual chain, blue score, DAA score | derives `SUBMITTED` … `CONFIRMED` from recorded observations; the 100 blue-score depth is HardKAS's policy | simnet, devnet |
| `artifact verify` in three levels | — | integrity offline on every network; network and consensus levels from a node of the artifact's own network | simnet, devnet; testnet-10 read-only; not on mainnet |
| Coinbase maturity | rewards spendable 1,000 DAA after their block on simnet | planning skips immature outputs (`NO_SPENDABLE_UTXOS`) | simnet (999 refused, 1,000 accepted), devnet |
| Paying to an ECDSA address | standard ECDSA output script | builds the output | simnet |
| Spending from an ECDSA address | ECDSA P2PK spend | `accounts real generate\|import --ecdsa`; payments signed with ECDSA (RFC 6979, low-S), mixed with Schnorr inputs; the preflight verifies them | simnet (`cltv-ecdsa-node.simnet`) |
| Absolute lock time (CLTV) | `lockTime`, `OpCheckLockTimeVerify` | `tx plan\|send --lock-time-daa\|--lock-time-ms`, SilverScript spends with a lock time; refused before the broadcast until the node passes it | simnet (`cltv-ecdsa-node.simnet`) |
| Relative time lock (input sequence, CSV) | enforces it | `silver spend --sequence` | simnet (`silver.p2sh.relative-timelock.v1`) |
| SilverScript compile | — | runs the official `silverc` v1.0.0 (pinned by SHA-256), records provenance, reproduces it (`silver verify`) | offline |
| SilverScript P2SH deploy and spend (transaction v0) | executes the contract script | funds the P2SH output, builds and signs the entry call | simnet (this guide), devnet |
| Covenant 1:1 genesis and transition (transaction v1, Toccata) | covenant ids, transaction v1 rules | `silver covenant genesis`, `silver covenant transition`, lineage (`silver covenant inspect`) | simnet (this guide), devnet |
| Encrypted development keystores | — | `accounts real generate/import`, encrypted by default; development keys, not a wallet | simnet |
| SDK payment flow | same as the payment above | `tx.plan`, `tx.sign`, `tx.send`, `tx.waitForConfirmations` | simnet (this guide) |
| `hardkas doctor` against your configured node | reports its network, version and sync (`getServerInfo`) | one bounded read of the workspace's node (or `--url`/`--network`): local config, connectivity, network identity, sync and capability, each with a typed code | simnet, devnet; testnet-10 read-only (with the payments' opt-in) |

## Preview and experimental

Each row says which it is, as the command's `--help` does ([Version Guarantees](../status/versioning.md)). "Exercised
on Testnet-10" names a maintainer run with test funds, its date and its version: it is not a claim about later versions.

| Feature | Status |
| :-- | :-- |
| Covenants 1:N, N:M and termination; KCC-20 tokens | **Preview.** Built by the SDK's v1 engine, from the CLI with `silver covenant start\|advance`, `silver engine` and `kcc20 deploy\|transfer\|balance`; accepted by a real simnet node in the repository's node suite, and every invalid shape the engine refuses the node refused too. Exercised on Testnet-10 through the SDK's engine with 0.13.0-rc.1 from npm (1:3, 2:1, 2:2 transitions, a time-locked escrow, a KCC-20 transfer; the attack cases were rejected by the node), and from the CLI on 2026-11-22 (`silver covenant start\|advance`: 1:N, N:M with a leader and a delegate, termination; `silver engine` with a spend signed by two accounts) and on 2026-11-21 and 2026-11-24 (`kcc20 deploy` and `kcc20 transfer` of the reference program, the second time with 1.0.0): rows 39 to 41 of the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md). Still not a corpus capability (general covenant support stays `NOT_CLAIMED`), and no browser wallet has signed a v1 contract or covenant input on Testnet-10. |
| Covenant policy logic (a `require`, amount conservation) | Not evaluated by HardKAS before sending: the node decides and refuses a violation. |
| Recoverable HD wallets (`wallet hd`) | **Preview.** A BIP39 phrase and Kaspa's derivation, encrypted in the workspace; one payment spends from all the wallet's addresses. Proven on the isolated simnet node (`wallet-hd-1-cli.simnet`, `wallet-hd-1-spend.simnet`). Exercised on Testnet-10 on 2026-11-21 (create, address, balance, and a payment spending two addresses) and 2026-11-22 (`import` and `import-watch-only`: the same addresses and balance): rows 43 and 44 of the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md). No HD payment has been sent on Testnet-10 with 1.0.0 or later. |
| Testnet-10 transactions | Behind `experimental: true` and `network.allowPublic: true`. Exercised with 0.13.0-rc.1 from npm against a public Testnet-10 node: payments, a batch, a consolidation of four coins, a double spend (the second rejected by the node), SilverScript deploy and spend, covenants and the escrow above. The runs of 2026-11-21 to 2026-11-24 (the last with 1.0.0) added several recipients in one transaction, the HD wallet, escrows from the CLI, KCC-20, the covenant commands above and `silver test --on-node`. Test funds only; the transaction ids, and what was not exercised, are in the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md). |
| The simulated ledger (`network: "simulated"`) | A local UTXO ledger for the development loop (`@hardkas/localnet`, kept in `.hardkas/localnet.json`): synthetic accounts and transaction ids, no node and no script execution. Never network or consensus evidence. It is not `@hardkas/simulator`, the frozen in-memory node behind `hardkas simulator start`, whose known divergences (the UNVERIFIED `WrongMass` rule among them) are in [Limitations](../status/limitations.md#the-simulator-is-an-approximate-model). |
| ZK: Groth16 math check of local fixtures, RISC Zero inspection | Local and experimental; needs the optional `snarkjs` (GPL-3.0). |
| ZK: RISC Zero Groth16 locks and spends for Toccata (`OpZkPrecompile`) | Experimental. HardKAS builds the lock and its spend (kaspa-wasm's `ZkScriptBuilder`, `buildR0Groth16Transaction`), and `hardkas zk toccata spend` (SDK `spendR0Groth16Lock`) sends the spend through HardKAS's send, recorded like any other send (simnet and testnet-10; the command is proven on simnet, for both receipts and both lock modes, and was run on Testnet-10 on 2026-11-21 and, with 1.0.0, on 2026-11-24, on a proof-and-output-bound lock: row 47 of the evidence index; the Testnet-10 runs of 2026-11-13 below predate it and were sent with the RPC client directly); the verdict is the node's. In the repository's node suites (rusty-kaspad v2.1.0 in Docker, also in CI on Linux) the node accepted a valid spend (proof-only and proof-and-output-bound) and rejected every tampered one: altered proof or journal, truncated proof, v0 transaction, compute budget or fee too low, wrong payout script or amount, two inputs, an input above the bound. Exercised on Testnet-10 on 2026-11-13 with that day's release candidate and a receipt HardKAS made itself (`fixtures/toccata-v2/zk/r0-groth16-hardkas`): proof-and-output-bound locks funded with test funds and spent to their bound payout, and a second run with the whole node-suite matrix (a proof-only lock and an output-bound lock: 11 invalid spends rejected by the node, 7 transactions confirmed); see the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md). Since then that receipt is public too: for a program whose receipts are published (the official vector and HardKAS's own), HardKAS builds no proof-only lock on a public network (anyone could spend it) and builds proof-and-output-bound locks with a warning that anyone can trigger the bound payout. Mainnet is refused. HardKAS claims no on-chain ZK verification of its own. |
| SilverScript tests on a node (`silver test --on-node`) | **Preview.** Each case HardKAS can reproduce runs as the real transaction it describes (its own coin at the contract's P2SH, the real v0 spend or v1 through the SDK's engine), sent through HardKAS's send machinery; the record carries the node's verdict (`CONSENSUS_SIMNET` on simnet, `CONSENSUS_NODE` on another network) and the txid, and a verdict against the expectation fails the run. A case no real transaction reproduces is `NOT_REPRODUCIBLE`, never a pass ([limitations](../status/limitations.md)). Proven on the isolated simnet node through the built CLI (`silver-test-on-node.simnet`: a v0 and a v1 case accepted, two cases the node refused, one not reproducible). Exercised on Testnet-10 with 1.0.0 on 2026-11-24: four cases, a v0 and a v1 case accepted and two rejected by the node as the tests expected (row 42 of the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md)). The runner mode is another thing: Not verified, below. |
| Query store, replay, dev-server and dashboard | Local projections and views of the workspace; replay is for simulated records only. |
| Mainnet reads | **Experimental, read-only** (1.0.1 and earlier refuse mainnet). HardKAS 1.0.2 reads from a mainnet node you name (`wss://` for a node on another machine). It signs nothing, asks no wallet to sign and sends nothing on mainnet (`MAINNET_SIGNING_DISABLED`, `MAINNET_BROADCAST_DISABLED`); the code of the mainnet send is in the release, switched off. Checked only against local stand-in nodes in HardKAS's tests: no mainnet node and no mainnet funds were used ([security model](../concepts/security-model.md#mainnet)). |

## Not verified

| Feature | Why |
| :-- | :-- |
| SilverScript runner (`silver test`, `silver debug`, `silver preflight` at `SCRIPT_VM`) | Upstream publishes no runner binary; a local build is labelled UNVERIFIED and needs `--allow-unverified-runner`. Its verdicts are never a node's acceptance: each record says so (`verdictLevel: SCRIPT_VM`). For a node's verdict, `silver test --on-node` (Preview, above). |
| Linux and macOS | CI runs the hermetic test gate on Linux, Windows and macOS; the node suites run in CI on Linux only, and the manual and Testnet-10 runs were on Windows 11 x64 only. |

## Not supported

| Feature | What Kaspa L1 does | HardKAS |
| :-- | :-- | :-- |
| Signing on mainnet with a HardKAS key | — | refused by policy (`MAINNET_SIGNING_DISABLED`), offline signing included; HardKAS 1.0.2 also asks no wallet to sign and sends nothing on mainnet (`MAINNET_BROADCAST_DISABLED`) |
| SilverScript, covenants, KCC-20, escrow, ZK and version-1 transactions on mainnet | — | refused by policy (`SILVERSCRIPT_MAINNET_NOT_ENABLED`, `MAINNET_SIGNING_DISABLED`, `MAINNET_CONNECTION_DISABLED`, `MAINNET_BROADCAST_DISABLED`) |
| Absolute lock time on the simulator or in consolidations | — | `LOCK_TIME_NOT_SUPPORTED` |
| ECDSA spends on the simulator, in consolidations or in v1 transactions | — | `ECDSA_SPEND_NOT_SUPPORTED` |
| Transaction v1 for plain payments | supports it | payments, batches and consolidations stay v0 by design |
| L2 (Igra) and bridges | — | `@hardkas/l2` and the L2 extension are not published; `@hardkas/bridge-local` is an offline lab, not a bridge |
| vProgs execution | not active on Kaspa L1 | inspection of vProgs artifacts only |
| On-chain ZK verification | — | not claimed |
| Native PSKT addon (`@hardkas/pskt-native`) | — | not published |
| Custody, production wallets | — | not a goal: development keys only |

## Where the evidence comes from

- **This guide**: every command of [Build on your own simnet](./build-on-simnet.md)
  was run as written against an own `rusty-kaspad` v2.1.0 simnet node, with the
  packages installed from this release's tarballs.
- **The repository's node suites** (`pnpm test:simnet`, `pnpm gauntlet:toccata`)
  start their own simnet nodes in Docker; the golden corpus in
  `fixtures/toccata-v2/silver` holds node evidence per SilverScript capability.
- **Release validation** ran the same payment, deploy → spend and genesis →
  transition on an own devnet node, and read earlier testnet-10 records back
  from a public testnet-10 node without sending anything.
- **Testnet-10 runs** by the maintainers, with test funds: 2026-11-11 with
  0.13.0-rc.1 from npm, 2026-11-13 (ZK), and 2026-11-21 to 2026-11-24, the last
  with 1.0.0. Their transaction ids, and what they did not exercise, are in the
  [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md). No run used a
  later version, and all ran on Windows 11 x64.

Each network has its own evidence: simnet does not prove devnet, testnet-10 or
mainnet.
