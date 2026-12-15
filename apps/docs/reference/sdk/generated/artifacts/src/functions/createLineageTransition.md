[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [artifacts/src](../README.md) / createLineageTransition

# Function: createLineageTransition()

> **createLineageTransition**(`parent`, `_childType`): `object`

Defined in: packages/artifacts/src/lineage.ts:240

Creates a valid lineage transition object for a new child artifact based on its parent.
This should be attached to the child artifact before calculating its final hash.

FOLLOWUP-CHECK 2026-12-02 (4e): the parent is named by its content hash, its identity, or not at all. A parent without
one used to be named by a label (`artifactId`, `planId`, `signedId`) or by "0"×64: the child was written with a parent
reference no store can resolve. Now that refuses (LINEAGE_PARENT_IDENTITY_MISSING) before the child exists.

## Parameters

### parent

`any`

### \_childType

`string`

## Returns

`object`

### artifactId

> **artifactId**: `string`

### lineageId

> **lineageId**: `string`

### parentArtifactId

> **parentArtifactId**: `string`

### rootArtifactId

> **rootArtifactId**: `string`

### sequence

> **sequence**: `number`
