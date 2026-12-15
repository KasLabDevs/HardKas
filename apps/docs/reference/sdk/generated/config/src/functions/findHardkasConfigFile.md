[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [config/src](../README.md) / findHardkasConfigFile

# Function: findHardkasConfigFile()

> **findHardkasConfigFile**(`startDir`, `stopAt?`): `string`

Defined in: packages/config/src/workspace-root.ts:48

The nearest `hardkas.config.*` at or above `startDir` within the walk's bounds (see above; stopping after `stopAt` when
given), or undefined. Throws CONFIG_UNTRUSTED (POSIX) for a config another account can have written.

## Parameters

### startDir

`string`

### stopAt?

`string`

## Returns

`string`
