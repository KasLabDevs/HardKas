[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / MainnetReviewOutput

# Interface: MainnetReviewOutput

Defined in: [packages/sdk/src/mainnet-door/question.ts:14](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/question.ts#L14)

One output as the review shows it: read from the transaction itself, its role from the plan it was checked against.

## Properties

### amountSompi

> `readonly` **amountSompi**: `bigint`

Defined in: [packages/sdk/src/mainnet-door/question.ts:15](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/question.ts#L15)

***

### destination

> `readonly` **destination**: `string`

Defined in: [packages/sdk/src/mainnet-door/question.ts:17](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/question.ts#L17)

The output's address on mainnet, or `script <hex>` when its script is not a standard address.

***

### role

> `readonly` **role**: `"payment"` \| `"change"`

Defined in: [packages/sdk/src/mainnet-door/question.ts:18](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/question.ts#L18)
