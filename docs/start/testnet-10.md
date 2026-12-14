---
title: "Kaspa Testnet-10 with HardKAS (experimental opt-in)"
sidebar_label: "Testnet-10 (experimental)"
description: "How to point HardKAS at Kaspa Testnet-10 with test funds: the explicit opt-in, an account, funding from a faucet, browser wallets, and what was exercised."
---

# Kaspa Testnet-10 (experimental)

HardKAS can plan, sign and send on Kaspa Testnet-10, the public test network, behind an explicit, experimental opt-in
and with test funds only. Its release claims are proven on a local simnet: Testnet-10 use is not claimed as ready.
Mainnet is not part of this page: its support is experimental and read-only (HardKAS 1.0.2 signs and sends nothing
there).

Get your workflow working on your own simnet node first ([Run your own simnet node](simnet-node.md)), then move it to
Testnet-10 to see it on a public network.

## 1. Opt in

A public testnet needs two settings together, `experimental: true` and `network: { allowPublic: true }`, and a node
you choose: HardKAS never picks a public node for you. To make Testnet-10 the workspace's default target:

```ts
export default {
  execution: { default: "tn10", targets: { tn10: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
  networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "<your Testnet-10 node>" } },
  network: { allowPublic: true },
  experimental: true
};
```

`allowPublic` without `experimental` is refused when the config loads (`HARDKAS_CONFIG_ERROR`). The other fields are in
[Configuration](configuration.md#a-public-testnet).

A node on another machine needs `wss://` (a rule new in 1.0.2). A remote `ws://`
endpoint is refused (`INSECURE_TRANSPORT_FORBIDDEN`); read commands accept `--insecure-transport`, but `tx plan`,
`tx send` and the other send-side commands have no working opt-out yet. Use `wss://`, or a node on this machine.

## 2. Make an account

```bash
export PW=<keystore password>
hardkas accounts real generate --name tn-payer --network testnet-10 --password-env PW
```

The key is encrypted in `.hardkas/keystore/`. To use a key you already have, import it with
`hardkas accounts real import --network testnet-10 --acknowledge-key-reuse` (with the options of the command); a
`kaspatest:` address needs `--network`, and `--acknowledge-key-reuse` confirms the key holds no mainnet funds: the same
key controls its mainnet address ([Accounts](../guides/accounts.md)). A mainnet network or address is refused.

## 3. Fund it

HardKAS has no Testnet-10 faucet: `hardkas localnet fund` mines on your local node only. Send test KAS to the
account's `kaspatest:` address from a Testnet-10 faucet ([kaspa.org/build](https://kaspa.org/build) links to one).

## 4. Send and check

Plan, sign and send as on simnet ([Plan, sign and send a transaction](../guides/transactions/plan-sign-send.md)), on
`testnet-10` (the default target above, or `--network testnet-10`). Then follow the transaction with
`hardkas tx status <txId>` and check its records with `hardkas artifact verify`
([Reading receipts and verification levels](receipts-and-levels.md)).

## Browser wallets

KasWare, Kastle and Kaspire can sign for HardKAS on Testnet-10, as an experimental integration. On 21-nov-2026 the probe
page was run against the real extensions on Testnet-10: payments were signed through KasWare and Kaspire, and messages
through all three ([Browser wallets](browser-wallets.md)).

## What was exercised on Testnet-10

Dated maintainer runs with test funds against a public Testnet-10 node. They are not release checks: no check of a
release runs on Testnet-10.

- **2026-11-11, with 0.13.0-rc.1 from npm:** payments, a batch, a consolidation of four coins, a double spend (the
  second rejected by the node), SilverScript deploy and spend, covenants and an escrow.
- **2026-11-21 to 2026-11-24, with the tree after 0.13.0-rc.3 and, on the last day, with 1.0.0:** covenant shapes
  other than 1:1 and the v1 engine from the CLI, a KCC-20 deploy and transfer, `silver test --on-node`, HD wallets, a
  batch in one transaction, escrow release and rescue, a ZK lock spend, and payments signed by KasWare and Kaspire.

No run used a version later than 1.0.0. The transactions are in the
[evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md); the details, and what is verified only on simnet, are
in [What works in this release](what-works.md).

## What stays off

- **Mainnet** support is experimental and read-only: HardKAS 1.0.2 signs and sends nothing there, and never signs
  there with a key of its own, so the account of this page cannot pay on mainnet
  ([security model](../concepts/security-model.md#mainnet)).
- HardKAS makes no claim that Testnet-10 behaves like mainnet, and the boundaries of this release are listed in
  [Limitations and Boundaries](../status/limitations.md).
