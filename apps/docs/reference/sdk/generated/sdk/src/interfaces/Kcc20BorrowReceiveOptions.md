[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / Kcc20BorrowReceiveOptions

# Interface: Kcc20BorrowReceiveOptions

Defined in: packages/sdk/src/kcc20.ts:188

## Properties

### borrowSigner?

> `readonly` `optional` **borrowSigner?**: `string`

Defined in: packages/sdk/src/kcc20.ts:201

Required for borrow_scheme 0x02 (`schnorr-signature/v1`): signer account matching `leader.borrowGuard`.

***

### computeBudget?

> `readonly` `optional` **computeBudget?**: `number` \| `"estimate"`

Defined in: packages/sdk/src/kcc20.ts:211

***

### config?

> `readonly` `optional` **config?**: `Kcc20Config`

Defined in: packages/sdk/src/kcc20.ts:212

***

### covenantId

> `readonly` **covenantId**: `string`

Defined in: packages/sdk/src/kcc20.ts:189

***

### extraRecipients?

> `readonly` `optional` **extraRecipients?**: readonly [`Kcc20Holder`](Kcc20Holder.md)[]

Defined in: packages/sdk/src/kcc20.ts:199

Optional additional token recipients beyond borrowed output 0.

***

### feeSompi?

> `readonly` `optional` **feeSompi?**: `bigint`

Defined in: packages/sdk/src/kcc20.ts:209

***

### from?

> `readonly` `optional` **from?**: `string`

Defined in: packages/sdk/src/kcc20.ts:195

Donor account supplying token inputs (selected largest-first, excluding `targetOutpoint`; returns token change to `from`).

***

### funder?

> `readonly` `optional` **funder?**: `string`

Defined in: packages/sdk/src/kcc20.ts:208

***

### maxFeeSompi?

> `readonly` `optional` **maxFeeSompi?**: `bigint`

Defined in: packages/sdk/src/kcc20.ts:210

***

### oneTimeSigner?

> `readonly` `optional` **oneTimeSigner?**: `string`

Defined in: packages/sdk/src/kcc20.ts:205

Required for borrow_scheme 0x03 (`hash-chain/v1`): one-time Schnorr signer matching `oneTimePublicKey`.

***

### receiveAmount

> `readonly` **receiveAmount**: `bigint`

Defined in: packages/sdk/src/kcc20.ts:193

Token base units added to the target output (`successor.amount = target.amount + receiveAmount`).

***

### revealedGuard?

> `readonly` `optional` **revealedGuard?**: `string`

Defined in: packages/sdk/src/kcc20.ts:203

Required for borrow_scheme 0x03 (`hash-chain/v1`): 32-byte revealed link preimage (`Hash(revealed || oneTimeKey) == borrowGuard`).

***

### senderInputs?

> `readonly` `optional` **senderInputs?**: readonly `object`[]

Defined in: packages/sdk/src/kcc20.ts:197

Explicit donor delegator inputs (spent alongside leader `targetOutpoint` as input 0).

***

### targetExtraKasSompi?

> `readonly` `optional` **targetExtraKasSompi?**: `bigint`

Defined in: packages/sdk/src/kcc20.ts:207

Optional non-negative extra KAS added to output 0 (default 0n).

***

### targetOutpoint

> `readonly` **targetOutpoint**: `object`

Defined in: packages/sdk/src/kcc20.ts:191

The receiver's borrowable leader token UTXO (output 0 preserves its owner, schemes, commitment, and at least its KAS).

#### index

> `readonly` **index**: `number`

#### transactionId

> `readonly` **transactionId**: `string`
