[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / reviewMainnetWalletPlan

# Function: reviewMainnetWalletPlan()

> **reviewMainnetWalletPlan**(`args`): [`MainnetWalletReview`](../interfaces/MainnetWalletReview.md)

Defined in: [packages/sdk/src/mainnet-door/wallet-review.ts:68](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/mainnet-door/wallet-review.ts#L68)

The review of a checked mainnet plan's transaction. The transaction is, in this order:
 - `transaction` (an unsigned or signed transaction as kaspa-wasm's `serializeToObject()` gives it), `txId` its id;
 - else the one PSKB transaction of `payload` (a PSKT session's payload: what `pskt export` hands the wallet), its id
   computed here;
 - else the PSKT built from the plan, its id computed here.
It must be a version 0 transaction; its inputs must be the plan's, one for one, holding what the plan says when the
transaction states it; its outputs are read from it, each one of the plan's payments in its place or its change.
Anything else, or outputs above what the inputs hold, refuses (MAINNET_REVIEW_UNREADABLE). Pure.

## Parameters

### args

#### payload?

`unknown`

#### plan

`unknown`

#### transaction?

`unknown`

#### txId?

`string`

## Returns

[`MainnetWalletReview`](../interfaces/MainnetWalletReview.md)
