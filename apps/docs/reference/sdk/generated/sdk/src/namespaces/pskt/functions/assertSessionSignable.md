[**HardKAS SDK**](../../../../../README.md)

***

[HardKAS SDK](../../../../../README.md) / [sdk/src](../../../README.md) / [pskt](../README.md) / assertSessionSignable

# Function: assertSessionSignable()

> **assertSessionSignable**(`session`, `inputIndexes`, `context`): `Promise`\<`void`\>

Defined in: packages/sdk/src/pskt/portable.ts:450

A1 (audit 2026-11-13): checks, without any key, that a session may be signed by this caller.

## Parameters

### session

`PortableSigningSession`

### inputIndexes

readonly `number`[]

### context

[`PsktSignContext`](../interfaces/PsktSignContext.md)

## Returns

`Promise`\<`void`\>
