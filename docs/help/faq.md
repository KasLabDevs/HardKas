---
title: FAQ
description: Short answers about what HardKAS is, what it runs on, mainnet and testnet, SilverScript, evidence and replay, L2 and bridges, and AI agents.
---

# FAQ

## What is HardKAS?

An open-source, local-first development framework for Kaspa L1: a CLI
(`@hardkas/cli`) and a TypeScript SDK (`@hardkas/sdk`) that plan, sign, send,
observe and verify transactions and SilverScript contracts, and record each step
as an artifact you can check. See the [documentation home](../README.md).

## Is HardKAS an official Kaspa project?

No. HardKAS is an independent open-source community project (MIT), maintained by
the KasLabDevs GitHub account. It drives the official tools — `rusty-kaspa`,
`kaspa-wasm` and `silverc` — instead of reimplementing them.

## How is HardKAS different from using kaspa-wasm directly?

`kaspa-wasm` is the official SDK, and HardKAS builds on it. HardKAS adds what a
development loop needs around it: a project layout, a managed local simnet node,
development accounts and an encrypted keystore, guards that refuse the wrong
network, and a checkable artifact for every step. For a production wallet, a
browser app or mainnet, use `kaspa-wasm` directly
([HardKAS vs kaspa-wasm or your own test harness](../concepts/hardkas-vs-kaspa-wasm.md)).

## Is there a Hardhat for Kaspa?

HardKAS covers similar ground for Kaspa L1 — a local node, tests and scripted
transactions — without an EVM. See [Hardhat for Kaspa](../guides/hardhat-for-kaspa.md).

## Do I need Docker or a Kaspa node?

Not to start. The [Quickstart](../start/quickstart.md) runs on the simulated
ledger, with no node and no Docker. A real node needs Docker: either the managed
localnet (`hardkas localnet start --toccata`) or a `rusty-kaspad` container of
your own ([Run your own simnet node](../start/simnet-node.md)).

## Which Node.js version?

Node.js 24.22.1 exactly. `hardkas doctor` passes on it, warns on another 24.x
and fails on any other major line ([Install HardKAS](../start/installation.md)).

## Which operating systems are supported?

CI runs the hermetic tests on Linux, Windows and macOS. The node suites run in CI
on Linux only, and the manual and Testnet-10 runs were on Windows 11 x64
([What works in this release](../start/what-works.md)).

## Can I use HardKAS on mainnet?

To read it only. Mainnet support is experimental: HardKAS 1.0.2 reads a mainnet
node you name (`wss://` for a node on another machine), and signs nothing, asks
no wallet to sign and sends nothing there (`MAINNET_SIGNING_DISABLED`,
`MAINNET_BROADCAST_DISABLED`); no flag, option, environment variable or
configuration turns that on. 1.0.1 and earlier refuse mainnet entirely.
HardKAS never generates, imports or signs with a mainnet key of its own, and
SilverScript covenants, KCC-20, escrow, ZK and version-1 transactions stay
refused. HardKAS's tests reach mainnet only through local stand-in nodes
([security model](../concepts/security-model.md#mainnet)).

## Can I use testnet-10?

Yes, experimentally, if you hold testnet funds. The config needs
`experimental: true` and `network: { allowPublic: true }`, and a node endpoint
you choose: HardKAS never picks a public node for you
([Configuration](../start/configuration.md#a-public-testnet); step by step:
[Kaspa Testnet-10](../start/testnet-10.md)).

## Is a simulated result evidence?

No. The simulated ledger (`network: "simulated"`) has synthetic accounts and
transaction ids and runs no node and no Kaspa script. Its records are never
network evidence: their network level is `NOT_CHECKED [SIMULATED_ARTIFACT]`.
`@hardkas/simulator`, the frozen in-memory node behind `hardkas simulator start`,
is an approximate model, not consensus-equivalent. Only a real node's answer
counts ([What works in this release](../start/what-works.md)).

## Does `tx send` wait for confirmation?

No. It returns once the node accepts the submit request (`SUBMITTED`), which says
nothing yet about the DAG. Wait with `hardkas tx wait <txId>`, or send with
`hardkas tx send --wait`. `CONFIRMED` means 100 blue-score confirmations, a
HardKAS policy, not a Kaspa parameter and not finality
([Reading receipts and verification levels](../start/receipts-and-levels.md)).

## Why can't I replay a transaction I sent to a node?

`hardkas replay verify` replays simulated runs only: HardKAS cannot rebuild a
node's past state. A node send records a `TxSubmission`, and the replay refuses
it (`REPLAY_MODE_UNSUPPORTED`). Check a node send with
`hardkas artifact verify --network simnet --require consensus` and
`hardkas tx status <txId>`.

## Where does HardKAS keep its files?

In the workspace's `.hardkas/` folder, which `init` adds to `.gitignore`:

- `artifacts/`: `plans/`, `signed/`, `receipts/` (receipts and submissions) and
  `observations/`;
- `localnet.json`: the simulated ledger;
- `accounts.real.json` and `keystore/`: your real development accounts and their
  encrypted keystores;
- `kaspad/`: the managed localnet's chain, in the workspace that started it;
- `store.db`: the query store, rebuilt from the artifacts.

Toolchains (`kaspa-wasm`, `silverc`) go to `~/.hardkas/toolchains/`; set
`HARDKAS_HOME` to use another folder.

## How do I start the localnet over from an empty chain?

`hardkas localnet reset` stops the managed node and its miner and removes only
this workspace's chain data (`.hardkas/kaspad`); the dev accounts, keys and
records stay. Then `hardkas localnet start --toccata`. It replaces the hidden,
deprecated `hardkas node reset`
([details](../start/simnet-node.md#stop-or-start-over-from-an-empty-chain)).

## Is HardKAS a wallet? Can it hold real funds?

No. It is developer tooling: its keys are development keys, and mainnet keys
are refused. Browser wallets (KasWare, Kastle, Kaspire) can sign for it, as an
experimental, unverified integration ([Browser wallets](../start/browser-wallets.md)).

## Does HardKAS support SilverScript and covenants?

Yes. It runs the pinned SilverScript compiler (`silverc` v1.0.0), and P2SH deploy
and spend and 1:1 covenant transitions (transaction v1, Toccata) were verified
against a real simnet node. 1:N, N:M and termination are experimental
([SilverScript and covenants](../start/silverscript-covenants.md)).

## How do I test a Kaspa SilverScript contract locally?

Start a local node with `hardkas localnet start --toccata`, compile the contract
with `hardkas silver compile`, then deploy and spend it on simnet with
`hardkas silver deploy` and `hardkas silver spend`
([SilverScript and covenants on your simnet](../start/silverscript-covenants.md),
[Testing Kaspa covenants](../guides/testing-kaspa-covenants.md)). `silver test`
is experimental.

## What about ZK and vProgs?

The ZK tools are experimental and local; HardKAS claims no on-chain ZK
verification of its own (the node decides). vProgs is not active on Kaspa L1:
HardKAS only inspects vProgs artifacts.

## Does HardKAS support EVM, L2s or bridges?

Not in this release. Kaspa L1 runs no EVM. The Igra L2 packages (`@hardkas/l2`
and the L2 extension) are not published, and `@hardkas/bridge-local` is an
offline lab, not a bridge: HardKAS makes no deposits, withdrawals or custody.

## Can AI coding agents use HardKAS?

Yes. Point the agent at [Build on Kaspa with AI](../ai/index.md) (on the site,
`https://hardkas.dev/llms.txt`), and have it follow these rules:

- Check what is available first: the SDK's `capabilities.get()`,
  `hardkas doctor --json`, and `hardkas silver doctor --json` for SilverScript
  and covenants.
- Use `--json` and act on the stable error `code`, not on the message text.
- Stay on local networks: the simulated ledger and simnet.
- Never invent a txid, a balance or a confirmation: read them with
  `hardkas tx status <txId>` and `hardkas artifact verify`.
- Check flags with `hardkas <group> --help` or the [CLI reference](../reference/cli.md).

## Where are the error codes?

[Common errors and recovery](../start/common-errors.md) covers the ones met on
the simnet path; [Errors](../reference/errors.md) covers more, with each code's recovery.
