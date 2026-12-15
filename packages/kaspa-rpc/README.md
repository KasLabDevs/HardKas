# @hardkas/kaspa-rpc

Documentation: [hardkas.dev/docs](https://hardkas.dev/docs/) · Website: [hardkas.dev](https://hardkas.dev)

The wRPC client HardKAS uses to talk to a Kaspa node (kaspad).

Part of [HardKAS](https://github.com/KasLabDevs/HardKas), local-first developer tooling for Kaspa L1.

## Install

```sh
npm install @hardkas/kaspa-rpc
```

`@hardkas/cli` and `@hardkas/sdk` depend on it.

## What it contains

- `JsonWrpcKaspaClient`, a typed client over the official kaspa-wasm `RpcClient`.
- Typed RPC errors, health checks and resilience helpers.

A client can be bound to a network: then a connection is refused unless the node says it serves that network.

## Status

From 1.0 the boundaries listed as stable follow semantic versioning; preview and experimental surfaces may change between minor releases. [Versioning](https://github.com/KasLabDevs/HardKas/blob/main/docs/status/versioning.md) says what is stable, preview and experimental. Mainnet support is experimental and read-only: HardKAS 1.0.2 reads mainnet and signs and sends nothing there (1.0.1 and earlier refuse mainnet). These clients read mainnet but never submit to it (`MAINNET_DIRECT_SUBMIT_REFUSED`), and `hardkas tx send` and `sdk.tx.send` of `@hardkas/sdk` refuse a mainnet send in 1.0.2 (`MAINNET_BROADCAST_DISABLED`). The client `officialRpcFactory` builds is read-only on every network (`OFFICIAL_RPC_FACTORY_READ_ONLY`).

## License

MIT
