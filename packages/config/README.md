# @hardkas/config

Documentation: [hardkas.dev/docs](https://hardkas.dev/docs/) · Website: [hardkas.dev](https://hardkas.dev)

Loading and resolution of `hardkas.config.*` (networks, accounts, targets and endpoints).

Part of [HardKAS](https://github.com/KasLabDevs/HardKas), local-first developer tooling for Kaspa L1.

## Install

```sh
npm install @hardkas/config
```

`@hardkas/cli` and `@hardkas/sdk` depend on it.

## What it contains

- `defineHardkasConfig` for a typed config file.
- `loadHardkasConfig` to load the config of a workspace.
- Target, provider and endpoint resolution, and the config schema.

## Status

From 1.0 the boundaries listed as stable follow semantic versioning; preview and experimental surfaces may change between minor releases. [Versioning](https://github.com/KasLabDevs/HardKas/blob/main/docs/status/versioning.md) says what is stable, preview and experimental. Mainnet support is experimental and read-only: HardKAS 1.0.2 reads mainnet and signs and sends nothing there (1.0.1 and earlier refuse mainnet).

## License

MIT
