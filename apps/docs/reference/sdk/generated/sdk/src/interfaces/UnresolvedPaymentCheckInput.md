[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / UnresolvedPaymentCheckInput

# Interface: UnresolvedPaymentCheckInput

Defined in: packages/sdk/src/payment-guard.ts:11

## Properties

### allowNewPaymentAfterUnknown?

> `readonly` `optional` **allowNewPaymentAfterUnknown?**: `boolean`

Defined in: packages/sdk/src/payment-guard.ts:25

***

### config?

> `readonly` `optional` **config?**: `unknown`

Defined in: packages/sdk/src/payment-guard.ts:22

The workspace config. With it, a submission recorded under another name of the same network (an alias the config
declares, another spelling) is seen as this network's.

***

### escapeHint?

> `readonly` `optional` **escapeHint?**: `string`

Defined in: packages/sdk/src/payment-guard.ts:27

How this caller's user lifts the refusal, as the message tells it. Default: the SDK option.

***

### fromAddress

> `readonly` **fromAddress**: `string`

Defined in: packages/sdk/src/payment-guard.ts:23

***

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/sdk/src/payment-guard.ts:17

***

### recipients

> `readonly` **recipients**: readonly [`PaymentGuardRecipient`](PaymentGuardRecipient.md)[]

Defined in: packages/sdk/src/payment-guard.ts:24

***

### sending?

> `readonly` `optional` **sending?**: `object`

Defined in: packages/sdk/src/payment-guard.ts:37

Set by `sdk.tx.send`: the rule is asked for the transaction about to be SENT, not for a plan. A submission (or an
interrupted send) of that same transaction is not a conflict — sending it again is the safe retry, and the send's
own rule (one submission per txId) handles it. One made before `plannedAt` is not one either: it was there when
this transaction was planned, and the plan-time rule dealt with it (refused, or lifted by the caller's explicit
statement). What is left is the case the plan-time rule cannot see: a submission of this same payment made AFTER
this transaction was planned (another plan of it, sent meanwhile, whose outcome nobody knows). A `plannedAt` that
is absent or cannot be read excludes nothing.

#### plannedAt?

> `readonly` `optional` **plannedAt?**: `unknown`

#### txId

> `readonly` **txId**: `string`

***

### store?

> `readonly` `optional` **store?**: `object`

Defined in: packages/sdk/src/payment-guard.ts:14

Where a transaction's observations are read from. Default: the workspace's own store.

#### listObservationsByTxId?

> `optional` **listObservationsByTxId?**: (`txId`) => `object`

##### Parameters

###### txId

`string`

##### Returns

`object`

###### observations?

> `optional` **observations?**: readonly `any`[]

***

### workspaceRoot

> `readonly` **workspaceRoot**: `string`

Defined in: packages/sdk/src/payment-guard.ts:12
