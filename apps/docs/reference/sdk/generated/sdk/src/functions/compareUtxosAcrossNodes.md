[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / compareUtxosAcrossNodes

# Function: compareUtxosAcrossNodes()

> **compareUtxosAcrossNodes**(`nodes`, `set`, `addresses`, `options?`): `Promise`\<[`UtxoComparison`](../interfaces/UtxoComparison.md)\>

Defined in: packages/sdk/src/multinode-read.ts:280

The UTXOs of `addresses` at each comparable node (one read each, between two DAA scores), compared outpoint by
outpoint: the same entry everywhere (agreed), a different entry for one outpoint (UTXO_ENTRY_CONFLICT: consensus has
one entry per outpoint, so some node is wrong), or an outpoint some nodes list and others do not — lag when the DAA
scores account for it (a node not yet at the output's block, or listing nodes all behind the ones that no longer list
it), UTXO_PRESENCE_DISAGREES otherwise. A node without a UTXO index, or failing, is reported and left out.

## Parameters

### nodes

readonly [`ReadNode`](../interfaces/ReadNode.md)[]

### set

[`NodeSetReading`](../interfaces/NodeSetReading.md)

### addresses

readonly `string`[]

### options?

#### clientForAddress?

(`node`) => `KaspaRpcClient` \| `Promise`\<`KaspaRpcClient`\>

#### isolateAddresses?

`boolean`

## Returns

`Promise`\<[`UtxoComparison`](../interfaces/UtxoComparison.md)\>
