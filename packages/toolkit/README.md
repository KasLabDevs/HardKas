# @hardkas/toolkit

Documentation: [hardkas.dev/docs](https://hardkas.dev/docs/) · Website: [hardkas.dev](https://hardkas.dev)

A backend kit for Kaspa apps: wallets, payments, UTXO reservations, an indexer, jobs, DAG and snapshot helpers, fee estimation.

Part of [HardKAS](https://github.com/KasLabDevs/HardKas), local-first developer tooling for Kaspa L1.

## Install

```sh
npm install @hardkas/toolkit
```

`@hardkas/sdk` depends on it.

## What it contains

- `WalletToolkit`, `PaymentToolkit` and `IndexerToolkit`.
- The job queue that was `@hardkas/jobs`: `JobRunner`, the `JobStore` interface and its file store `JobStoreJson`,
  `RetryPolicy`, `JobCheckpoint`, `BatchCursor` and `ProgressReporter`, with `JobsToolkit` on top of them.
- An invoice store, UTXO helpers, `watchAddress` and a fee estimator.
- A query API over the query store.

It carries no SilverScript compiler: SilverScript lives in `@hardkas/core` and `hardkas silver`.

## Status

From 1.0 the boundaries listed as stable follow semantic versioning; preview and experimental surfaces may change between minor releases. [Versioning](https://github.com/KasLabDevs/HardKas/blob/main/docs/status/versioning.md) says what is stable, preview and experimental. Mainnet support is experimental and read-only: HardKAS 1.0.2 reads mainnet and signs and sends nothing there (1.0.1 and earlier refuse mainnet); `WalletToolkit` never spends on mainnet.

## License

MIT
