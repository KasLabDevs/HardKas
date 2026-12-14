# @hardkas/node-runner

Documentation: [hardkas.dev/docs](https://hardkas.dev/docs/) · Website: [hardkas.dev](https://hardkas.dev)

A managed kaspad in Docker, pinned by image digest, and the checks of the node's identity.

Part of [HardKAS](https://github.com/KasLabDevs/HardKas), local-first developer tooling for Kaspa L1.

## Install

```sh
npm install @hardkas/node-runner
```

`@hardkas/cli` and `@hardkas/sdk` depend on it.

## What it contains

- `DockerKaspadRunner` and its typed errors.
- `verifyNodeIdentity`, `requireNodeIdentity` and `requireEndpointIdentity`.
- The native process manager that was `@hardkas/node-orchestrator`: `startManagedProcess`, `stopManagedProcess`,
  `getManagedProcessStatus` and `readManagedProcessLog` start, watch and stop a local process HardKAS started, and never
  one it did not: the binary is checked against its pin before it runs, and a stop acts only while the operating
  system confirms the pid is the recorded process (creation instant and executable, `readProcessIdentity`). The
  unpublished l2 extension runs its Anvil node on it. The kaspad helpers next to it
  (`startKaspaNode`, `stopKaspaNode`, `getNodeStatus`, `doctorKaspaNode`) are called by no HardKAS command: the CLI's
  node is the Docker one above. `startKaspaNode` and `buildKaspadArgs` name the network flag explicitly (`simnet` →
  `--simnet`, `devnet` → `--devnet`, `testnet-<n>` → `--testnet --netsuffix=<n>`), refuse every mainnet spelling with
  `MAINNET_CONNECTION_DISABLED` and any other name with `NODE_NETWORK_UNSUPPORTED`, before anything is created or
  started: a kaspad without a network flag would run mainnet. `stopKaspaNode` stops the pid only while it is still the
  process `startKaspaNode` started (its recorded creation instant and executable); a live pid it cannot identify is
  refused with `NODE_PROCESS_UNVERIFIED`.

Its default image is the pinned rusty-kaspad reference image, by digest (`HARDKAS_KASPAD_IMAGE` overrides it). It needs a Docker engine on the machine.

## Status

From 1.0 the boundaries listed as stable follow semantic versioning; preview and experimental surfaces may change between minor releases. [Versioning](https://github.com/KasLabDevs/HardKas/blob/main/docs/status/versioning.md) says what is stable, preview and experimental. This package never starts or manages a mainnet node.

## License

MIT
