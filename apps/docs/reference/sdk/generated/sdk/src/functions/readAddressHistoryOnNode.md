[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / readAddressHistoryOnNode

# Function: readAddressHistoryOnNode()

> **readAddressHistoryOnNode**(`sdk`, `address`, `options?`): `Promise`\<[`AddressHistoryResult`](../interfaces/AddressHistoryResult.md)\>

Defined in: packages/sdk/src/address-history.ts:52

The history of `address` on this instance's node over a bounded window (see @hardkas/query `readAddressHistory`):
every transaction accepted in the window that pays the address or spends an output of it, deduplicated, paged, with
its depth; this workspace's own records merged in. Mainnet is refused before anything is read only while
MAINNET_CONNECTIONS_ENABLED is off (it is on in this build).

## Parameters

### sdk

[`AddressHistorySdk`](../interfaces/AddressHistorySdk.md)

### address

`string`

### options?

[`SdkAddressHistoryOptions`](../interfaces/SdkAddressHistoryOptions.md) = `{}`

## Returns

`Promise`\<[`AddressHistoryResult`](../interfaces/AddressHistoryResult.md)\>
