[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / verifyArtifactOnNetwork

# Function: verifyArtifactOnNetwork()

> **verifyArtifactOnNetwork**(`input`): `Promise`\<[`ArtifactNetworkVerification`](../interfaces/ArtifactNetworkVerification.md)\>

Defined in: packages/sdk/src/artifact-network-verify.ts:286

One look at the node for the artifact's transaction, never persisted, never sending anything. `node` is the identity
the caller established for `subject.networkId` (a rusty-kaspad, proven by container or endpoint); anything else is
NOT_CHECKED. While MAINNET_CONNECTIONS_ENABLED is off, the caller has already refused mainnet and this refuses it
again (nothing is asked); it is on in this build, so a mainnet record is looked up like any other.

## Parameters

### input

#### addressLookup?

[`ArtifactAddressLookupRequest`](../interfaces/ArtifactAddressLookupRequest.md)

R3-D: find the acceptance first through the history of an address the transaction pays or spends from.

#### client

`KaspaRpcClient`

#### maxBatches?

`number`

#### node

`NetworkIdentity`

#### policy?

`TxStatusPolicy`

#### since?

`string`

A virtual-chain cursor: a chain block the node holds that precedes the acceptance (default: the artifact's own).

#### subject

[`ArtifactNetworkSubject`](../interfaces/ArtifactNetworkSubject.md)

## Returns

`Promise`\<[`ArtifactNetworkVerification`](../interfaces/ArtifactNetworkVerification.md)\>
