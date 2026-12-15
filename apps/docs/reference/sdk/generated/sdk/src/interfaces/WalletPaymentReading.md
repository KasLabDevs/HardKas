[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / WalletPaymentReading

# Interface: WalletPaymentReading

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:39

What the strict reading of a payment request's transaction settles.

## Properties

### feeSompi

> `readonly` **feeSompi**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:54

What the inputs hold above the outputs: it goes to the miners.

***

### inputs

> `readonly` **inputs**: readonly `object`[]

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:49

***

### inputsTotalSompi

> `readonly` **inputsTotalSompi**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:51

***

### mainnet

> `readonly` **mainnet**: `boolean`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:42

***

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:41

The HardKAS network id the request names ("mainnet", "testnet-10", "simnet", "devnet").

***

### outputs

> `readonly` **outputs**: readonly [`WalletSummaryOutput`](WalletSummaryOutput.md)[]

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:50

***

### outputsTotalSompi

> `readonly` **outputsTotalSompi**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:52

***

### payer

> `readonly` **payer**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:44

The payer: the request's address, every input's owner.

***

### payerKey

> `readonly` **payerKey**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:46

The payer's x-only public key (hex): every input's UTXO is the P2PK script of this key.

***

### txId

> `readonly` **txId**: `string`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:47

***

### version

> `readonly` **version**: `number`

Defined in: packages/sdk/src/wallets/wallet-transaction.ts:48
