[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / notCheckedNetworkVerification

# Function: notCheckedNetworkVerification()

> **notCheckedNetworkVerification**(`reason`, `message`, `options?`): [`ArtifactNetworkVerification`](../interfaces/ArtifactNetworkVerification.md)

Defined in: packages/sdk/src/artifact-network-verify.ts:245

The verification of an artifact that no node was asked about (offline, mainnet while MAINNET_CONNECTIONS_ENABLED is
off, simulated, no endpoint...).

## Parameters

### reason

[`ArtifactNetworkReason`](../type-aliases/ArtifactNetworkReason.md)

### message

`string`

### options?

#### node?

`NetworkIdentity`

#### policy?

`TxStatusPolicy`

## Returns

[`ArtifactNetworkVerification`](../interfaces/ArtifactNetworkVerification.md)
