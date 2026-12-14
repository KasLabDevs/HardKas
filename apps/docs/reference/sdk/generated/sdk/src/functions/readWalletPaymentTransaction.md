[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / readWalletPaymentTransaction

# Function: readWalletPaymentTransaction()

> **readWalletPaymentTransaction**(`args`): [`WalletPaymentReadingResult`](../type-aliases/WalletPaymentReadingResult.md)

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:234

The strict reading of a payment request's transaction (see the header): `txJsonString` is the very text a wallet would
be handed, `networkId` and `payer` the request's network and address, `txId` the id the request states. Never throws:
a request it cannot settle comes back with the reason.

## Parameters

### args

#### networkId

`unknown`

#### payer

`unknown`

#### txId

`unknown`

#### txJsonString

`unknown`

## Returns

[`WalletPaymentReadingResult`](../type-aliases/WalletPaymentReadingResult.md)
