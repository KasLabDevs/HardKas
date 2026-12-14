---
title: PSKT (experimental, hidden)
description: Partially Signed Kaspa Transactions in HardKAS are experimental; what the hidden hardkas pskt commands do and do not do.
---

# PSKT (Partially Signed Kaspa Transactions)

> [!WARNING]
> **Experimental and hidden.** `hardkas pskt` does not appear in the help and warns when it runs. It uses the local
> kaspa-wasm adapter (`kaspa-wasm-local`, the SDK's default on Node), which implements export, import, inspect, sign,
> combine, finalize and extract; `hardkas pskt capabilities` prints what the adapter in use implements. In the CLI,
> `hardkas pskt import` and signing with `--account`, `--keystore` or `--key-stdin` are not implemented and refuse
> (`PSKT_NOT_IMPLEMENTED`). `hardkas pskt inspect` shows a session file's metadata and the summary the file itself
> carries: it does not decode the payload, so it is no pre-signing check. The native PSKT addon
> (`@hardkas/pskt-native`) is on hold and not published.

PSKT is the upstream Kaspa format for carrying a transaction between machines while signatures accumulate (offline,
air-gapped or multi-party signing). It is a transport container, not a spending condition: multisig is a script that
consensus enforces, and a PSKT only carries the transaction to its signers.

`hardkas pskt export` hands a wallet only a plan made here, or one whose inputs your own node lists
(`--foreign-plan`); see [`TX_PLAN_NOT_AUTHORED`](../../reference/errors.md). An external key can also sign outside
HardKAS, or through a [browser wallet](../../start/browser-wallets.md) (experimental). `hardkas tx sign --threshold` is
a synthetic multisig for tests: it produces no Kaspa multisig script. See the
[security model](../security-model.md#when-hardkas-does-not-hold-the-key).
