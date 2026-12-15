[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [artifacts/src](../README.md) / ObserverHistory

# Interface: ObserverHistory

Defined in: packages/artifacts/src/tx-status.ts:86

## Properties

### acceptingBlockHash?

> `optional` **acceptingBlockHash?**: `string`

Defined in: packages/artifacts/src/tx-status.ts:89

***

### confirmations?

> `optional` **confirmations?**: `object`

Defined in: packages/artifacts/src/tx-status.ts:90

#### blue

> **blue**: `string`

#### daa?

> `optional` **daa?**: `string`

#### unit

> **unit**: `"blue-score"`

***

### finality?

> `optional` **finality?**: `object`

Defined in: packages/artifacts/src/tx-status.ts:91

#### asObservedAt

> **asObservedAt**: `object`

Final according to the observed Kaspa virtual-chain finality rule at THIS observation point.

##### asObservedAt.sinkBlueScore

> **sinkBlueScore**: `string`

##### asObservedAt.sinkHash

> **sinkHash**: `string`

##### asObservedAt.virtualDaaScore

> **virtualDaaScore**: `string`

#### depth

> **depth**: `string`

#### observerId

> **observerId**: `string`

#### rule

> **rule**: `"kaspa-virtual-chain-finality"`

***

### isSynced?

> `optional` **isSynced?**: `boolean`

Defined in: packages/artifacts/src/tx-status.ts:95

MB-05: latest reported sync flag for this observer, if any.

***

### latestPoint

> **latestPoint**: `object`

Defined in: packages/artifacts/src/tx-status.ts:92

#### sinkBlueScore

> **sinkBlueScore**: `string`

#### sinkHash

> **sinkHash**: `string`

#### virtualDaaScore

> **virtualDaaScore**: `string`

***

### observationArtifactIds

> **observationArtifactIds**: `string`[]

Defined in: packages/artifacts/src/tx-status.ts:93

***

### observerId

> **observerId**: `string`

Defined in: packages/artifacts/src/tx-status.ts:87

***

### reasons

> **reasons**: `string`[]

Defined in: packages/artifacts/src/tx-status.ts:98

***

### status

> **status**: [`ObserverHistoryStatus`](../type-aliases/ObserverHistoryStatus.md)

Defined in: packages/artifacts/src/tx-status.ts:88

***

### unsyncedObservationsIgnored?

> `optional` **unsyncedObservationsIgnored?**: `number`

Defined in: packages/artifacts/src/tx-status.ts:97

MB-05: count of observations skipped for chain/finality status promotion because `observer.isSynced === false`.
