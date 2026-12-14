[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / WalletSignExpectation

# Interface: WalletSignExpectation

Defined in: packages/sdk/src/wallets/browser-signer.ts:226

R1-5 · what the person asked for, as the page knows it (what they typed), independent of the request: a request whose
transaction and summary were both changed agree with each other, never with this. Each payment (an output that does
not return to the payer as the change) must be one of `payments`, in order, the same address and amount, and nothing
more; the fee must not exceed `maxFeeSompi`. Payments only.

## Properties

### maxFeeSompi?

> `readonly` `optional` **maxFeeSompi?**: `string` \| `bigint`

Defined in: packages/sdk/src/wallets/browser-signer.ts:228

***

### payments?

> `readonly` `optional` **payments?**: readonly `object`[]

Defined in: packages/sdk/src/wallets/browser-signer.ts:227
