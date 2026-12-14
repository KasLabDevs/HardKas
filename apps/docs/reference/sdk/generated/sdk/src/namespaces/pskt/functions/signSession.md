[**HardKAS SDK**](../../../../../README.md)

***

[HardKAS SDK](../../../../../README.md) / [sdk/src](../../../README.md) / [pskt](../README.md) / signSession

# Function: signSession()

> **signSession**(`session`, `request`, `context?`, `options?`): `Promise`\<`PortableSigningSession`\>

Defined in: packages/sdk/src/pskt/portable.ts:463

Signs the inputs `request.inputIndexes` of a session after A1 network+UTXO verification and §2.3 item 4 payload
cross-checking.

## Parameters

### session

`PortableSigningSession`

### request

`PsktSignRequest`

### context?

[`PsktSignContext`](../interfaces/PsktSignContext.md)

### options?

[`PortableFallbackOptions`](../interfaces/PortableFallbackOptions.md)

## Returns

`Promise`\<`PortableSigningSession`\>
