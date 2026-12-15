[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / signTxPlanArtifact

# Function: signTxPlanArtifact()

> **signTxPlanArtifact**(`input`): `Promise`\<[`SignedTxArtifact`](../interfaces/SignedTxArtifact.md)\>

Defined in: packages/accounts/dist/index.d.ts:234

Main entry point for signing transaction plan artifacts.

## Parameters

### input

#### account?

`HardkasAccount`

#### allowMainnet?

`boolean`

**Deprecated**

HK-12: never lifts the ban on HardKAS's own keys on mainnet (MAINNET_SIGNING_DISABLED on every route, a
direct library call included). With MAINNET_WALLET_SIGNING_ENABLED on (as in this build), `true` is passed to the
signer, which then lets a mainnet plan through when external authorizers sign every input.

#### authorizers?

`Readonly`\<`Record`\<`number`, [`TxInputAuthorizer`](../interfaces/TxInputAuthorizer.md)\>\>

#### config?

`HardkasConfig`

#### keystorePassword?

`string`

The password of the account's keystore, in memory only: never stored, logged or echoed.

#### planArtifact

[`TxPlanArtifact`](../interfaces/TxPlanArtifact.md)

#### target

\{ `domain`: `"kaspa-l1"` \| `"evm-l2"`; `mode`: `"rpc"` \| `"simulator"` \| `"localnet"`; `network`: `string`; \}

#### target.domain

`"kaspa-l1"` \| `"evm-l2"`

#### target.mode

`"rpc"` \| `"simulator"` \| `"localnet"`

#### target.network

`string`

## Returns

`Promise`\<[`SignedTxArtifact`](../interfaces/SignedTxArtifact.md)\>
