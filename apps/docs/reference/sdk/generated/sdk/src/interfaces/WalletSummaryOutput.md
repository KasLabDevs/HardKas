[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / WalletSummaryOutput

# Interface: WalletSummaryOutput

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:31

One output of a payment as a person reviews it: where it pays, how much, and whether it is the change.

## Properties

### address

> `readonly` **address**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:32

***

### amountSompi

> `readonly` **amountSompi**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:33

***

### role

> `readonly` **role**: `"payment"` \| `"change"`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:35

"change": the last output, back to the payer's own address, when it is not the only one. "payment": any other.
