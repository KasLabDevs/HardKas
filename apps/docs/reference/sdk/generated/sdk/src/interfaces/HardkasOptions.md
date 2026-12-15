[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / HardkasOptions

# Interface: HardkasOptions

Defined in: packages/sdk/src/index.ts:450

## Properties

### allowInsecureTransport?

> `optional` **allowInsecureTransport?**: `boolean`

Defined in: packages/sdk/src/index.ts:473

MB-06: explicitly allow plaintext ws:// / http:// on remote public network hosts (default: wss:// TLS required).

***

### autoBootstrap?

> `optional` **autoBootstrap?**: `boolean`

Defined in: packages/sdk/src/index.ts:474

***

### configPath?

> `optional` **configPath?**: `string`

Defined in: packages/sdk/src/index.ts:452

***

### cwd?

> `optional` **cwd?**: `string`

Defined in: packages/sdk/src/index.ts:451

***

### hardkasDir?

> `optional` **hardkasDir?**: `string`

Defined in: packages/sdk/src/index.ts:454

***

### logger?

> `optional` **logger?**: `object`

Defined in: packages/sdk/src/index.ts:482

#### Index Signature

\[`key`: `string`\]: `any`

#### debug

> **debug**: (`msg`) => `void`

##### Parameters

###### msg

`string`

##### Returns

`void`

#### error

> **error**: (`msg`) => `void`

##### Parameters

###### msg

`string`

##### Returns

`void`

#### info

> **info**: (`msg`) => `void`

##### Parameters

###### msg

`string`

##### Returns

`void`

#### warn

> **warn**: (`msg`) => `void`

##### Parameters

###### msg

`string`

##### Returns

`void`

***

### mode?

> `optional` **mode?**: `"developer"` \| `"agent"`

Defined in: packages/sdk/src/index.ts:455

***

### network?

> `optional` **network?**: `string`

Defined in: packages/sdk/src/index.ts:461

A network id (a key of the config's `networks`, built-ins included: simulated, simnet, devnet, testnet-10, mainnet…)
to run on instead of the workspace's default execution target. Validated as a network id — never read as a target
name; with `target` it must be that target's network.

***

### policy?

> `optional` **policy?**: `object`

Defined in: packages/sdk/src/index.ts:489

#### allowExternalWallet?

> `optional` **allowExternalWallet?**: `boolean`

#### allowNetwork?

> `optional` **allowNetwork?**: `boolean`

#### allowPublic?

> `optional` **allowPublic?**: `boolean`

#### requireDryRun?

> `optional` **requireDryRun?**: `boolean`

***

### requireSyncedNode?

> `optional` **requireSyncedNode?**: `boolean`

Defined in: packages/sdk/src/index.ts:480

INT9-A (I-3b): the default RPC client of a real Kaspa world also refuses (NODE_NOT_SYNCED) a node that does not say
it is synced — for callers whose operations need the current chain state (the CLI's `tx wait`). Off by default:
a well-identified node is used for reads and diagnostics whatever its sync state.

***

### rpcUrl?

> `optional` **rpcUrl?**: `string`

Defined in: packages/sdk/src/index.ts:471

Explicit node wRPC endpoint URL override for non-simulated networks. Validated through `resolveNodeEndpoint`
(TLS `wss://` required for remote public endpoints unless `allowInsecureTransport` is true).

***

### signer?

> `optional` **signer?**: `ExternalHardkasSigner`

Defined in: packages/sdk/src/index.ts:481

***

### target?

> `optional` **target?**: `string`

Defined in: packages/sdk/src/index.ts:466

WORKSPACE-AUTHORITY-2: a named execution target of the config (`execution.targets[name]`, as `--target` in the
CLI). Without `target` and `network` the workspace's `execution.default` (or its single `execution`) decides.

***

### wasm?

> `optional` **wasm?**: `object`

Defined in: packages/sdk/src/index.ts:495

#### path?

> `optional` **path?**: `string`

#### provider

> **provider**: `"managed"` \| `"local"` \| `"release-asset"`

***

### workspaceRoot?

> `optional` **workspaceRoot?**: `string`

Defined in: packages/sdk/src/index.ts:453
