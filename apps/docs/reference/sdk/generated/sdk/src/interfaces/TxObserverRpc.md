[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / TxObserverRpc

# Interface: TxObserverRpc

Defined in: packages/sdk/src/tx-observer.ts:18

The five reads an observation needs, so tests can script a node without a socket.

## Methods

### getBlockDagInfo()

> **getBlockDagInfo**(): `Promise`\<\{ `isSynced?`: `boolean`; `networkId`: `string`; `pruningPointHash?`: `string`; `serverVersion?`: `string`; `sink`: `string`; `transport?`: `"tls"` \| `"plaintext"`; `virtualDaaScore`: `bigint`; \}\>

Defined in: packages/sdk/src/tx-observer.ts:19

#### Returns

`Promise`\<\{ `isSynced?`: `boolean`; `networkId`: `string`; `pruningPointHash?`: `string`; `serverVersion?`: `string`; `sink`: `string`; `transport?`: `"tls"` \| `"plaintext"`; `virtualDaaScore`: `bigint`; \}\>

***

### getBlockHeader()

> **getBlockHeader**(`hash`): `Promise`\<\{ `blueScore`: `bigint`; `daaScore`: `bigint`; \}\>

Defined in: packages/sdk/src/tx-observer.ts:36

#### Parameters

##### hash

`string`

#### Returns

`Promise`\<\{ `blueScore`: `bigint`; `daaScore`: `bigint`; \}\>

***

### getMempoolEntry()

> **getMempoolEntry**(`txId`): `Promise`\<\{ `feeSompi?`: `string`; `isOrphan`: `boolean`; \}\>

Defined in: packages/sdk/src/tx-observer.ts:30

`null` when the node answers "not found"; transport errors propagate.

#### Parameters

##### txId

`string`

#### Returns

`Promise`\<\{ `feeSompi?`: `string`; `isOrphan`: `boolean`; \}\>

***

### getSinkBlueScore()

> **getSinkBlueScore**(): `Promise`\<`bigint`\>

Defined in: packages/sdk/src/tx-observer.ts:28

#### Returns

`Promise`\<`bigint`\>

***

### getVirtualChainFromBlock()

> **getVirtualChainFromBlock**(`startHash`): `Promise`\<\{ `acceptedTransactionIds`: `object`[]; `addedChainBlockHashes`: `string`[]; `removedChainBlockHashes`: `string`[]; \}\>

Defined in: packages/sdk/src/tx-observer.ts:31

#### Parameters

##### startHash

`string`

#### Returns

`Promise`\<\{ `acceptedTransactionIds`: `object`[]; `addedChainBlockHashes`: `string`[]; `removedChainBlockHashes`: `string`[]; \}\>
