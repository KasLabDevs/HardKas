[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [artifacts/src](../README.md) / DerivedTxStatus

# Interface: DerivedTxStatus

Defined in: packages/artifacts/src/tx-status.ts:101

## Properties

### acceptingBlockHash?

> `optional` **acceptingBlockHash?**: `string`

Defined in: packages/artifacts/src/tx-status.ts:107

***

### confirmations?

> `optional` **confirmations?**: `object`

Defined in: packages/artifacts/src/tx-status.ts:106

Objective depth of the accepting block: the MINIMUM across the observers that agree on it.

#### blue

> **blue**: `string`

#### daa?

> `optional` **daa?**: `string`

#### unit

> **unit**: `"blue-score"`

***

### evidence

> **evidence**: `object`

Defined in: packages/artifacts/src/tx-status.ts:135

#### ignored

> **ignored**: `object`[]

#### observationArtifactIds

> **observationArtifactIds**: `string`[]

#### submissionArtifactId?

> `optional` **submissionArtifactId?**: `string`

***

### finality?

> `optional` **finality?**: `object`

Defined in: packages/artifacts/src/tx-status.ts:108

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

### isFinal

> **isFinal**: `boolean`

Defined in: packages/artifacts/src/tx-status.ts:142

Only FINALIZED is terminal for a txId.

***

### observers

> **observers**: `object`[]

Defined in: packages/artifacts/src/tx-status.ts:118

The observer(s) whose evidence decided; descriptions, never node identities (D-Q1.a interim).

#### description

> **description**: `string`

#### isSynced?

> `optional` **isSynced?**: `boolean`

#### kind

> **kind**: `"rpc"` \| `"synthetic"`

#### networkId

> **networkId**: `string`

#### observerId

> **observerId**: `string`

#### serverVersion?

> `optional` **serverVersion?**: `string`

#### transport?

> `optional` **transport?**: `"tls"` \| `"plaintext"`

***

### perObserver

> **perObserver**: [`ObserverHistory`](ObserverHistory.md)[]

Defined in: packages/artifacts/src/tx-status.ts:116

Each observer's own history; the top-level status is a combination of these, never a merge of their timelines.

***

### policy

> **policy**: [`TxStatusPolicy`](TxStatusPolicy.md)

Defined in: packages/artifacts/src/tx-status.ts:104

***

### reasons

> **reasons**: `string`[]

Defined in: packages/artifacts/src/tx-status.ts:140

***

### status

> **status**: [`TxStatusKind`](../type-aliases/TxStatusKind.md)

Defined in: packages/artifacts/src/tx-status.ts:103

***

### trust?

> `optional` **trust?**: `object`

Defined in: packages/artifacts/src/tx-status.ts:128

MB-05: explicit provenance scope for read-only consumers (single-observer vs multi-observer).

#### corroboratedFinality

> **corroboratedFinality**: `boolean`

#### observerCount

> **observerCount**: `number`

#### scope

> **scope**: `"single-observer"` \| `"multi-observer"`

#### transport?

> `optional` **transport?**: (`"tls"` \| `"plaintext"`)[]

#### unsyncedObservationsIgnored

> **unsyncedObservationsIgnored**: `number`

***

### txId

> **txId**: `string`

Defined in: packages/artifacts/src/tx-status.ts:102
