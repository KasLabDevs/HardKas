[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [artifacts/src](../README.md) / TxStatusPolicy

# Interface: TxStatusPolicy

Defined in: packages/artifacts/src/tx-status.ts:43

## Properties

### confirmationUnit

> `readonly` **confirmationUnit**: `"blue-score"`

Defined in: packages/artifacts/src/tx-status.ts:50

***

### minConfirmations

> `readonly` **minConfirmations**: `number`

Defined in: packages/artifacts/src/tx-status.ts:49

Blue-score depth at which `isConfirmed(policy)` answers true.

***

### minObserversForFinality?

> `readonly` `optional` **minObserversForFinality?**: `number`

Defined in: packages/artifacts/src/tx-status.ts:55

MB-05: minimum number of independent observers that must agree before `FINALIZED` is declared
(default 1; pass 2 on mainnet to require multi-observer corroboration).

***

### origin

> `readonly` **origin**: `"hardkas-product-default"` \| `"user"`

Defined in: packages/artifacts/src/tx-status.ts:47

Who chose `minConfirmations`: never "kaspa"/"upstream" — depth thresholds are a product choice.

***

### policyId

> `readonly` **policyId**: `string`

Defined in: packages/artifacts/src/tx-status.ts:44

***

### policyVersion

> `readonly` **policyVersion**: `number`

Defined in: packages/artifacts/src/tx-status.ts:45
