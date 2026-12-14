[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / MainnetWalletReview

# Interface: MainnetWalletReview

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:16](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L16)

The wallet route's review of a mainnet transaction.

## Properties

### feeSompi

> `readonly` **feeSompi**: `bigint`

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:29](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L29)

What the inputs hold above the outputs total.

***

### from

> `readonly` **from**: `string`

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:19](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L19)

The payer: the address the plan's inputs are spent from.

***

### inputs

> `readonly` **inputs**: `object`

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:27](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L27)

The transaction's inputs, one for one the plan's, and what the plan says they hold.

#### count

> `readonly` **count**: `number`

#### totalSompi

> `readonly` **totalSompi**: `bigint`

***

### networkId

> `readonly` **networkId**: `string`

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:17](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L17)

***

### outputs

> `readonly` **outputs**: readonly [`MainnetReviewOutput`](MainnetReviewOutput.md)[]

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:25](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L25)

Every output, read from the transaction, each placed as one of the plan's payments or its change.

***

### planContentHash

> `readonly` **planContentHash**: `string`

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:21](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L21)

The checked plan the transaction is built from (its contentHash).

***

### txId

> `readonly` **txId**: `string`

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:23](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L23)

The transaction's id (ids exclude signature scripts: the same before and after signing).
