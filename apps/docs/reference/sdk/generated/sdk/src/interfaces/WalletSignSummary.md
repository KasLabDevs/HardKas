[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / WalletSignSummary

# Interface: WalletSignSummary

Defined in: packages/sdk/src/wallets/browser-signer.ts:67

MA-11 · Human-readable transaction summary attached to a wallet sign request and verified before mainnet signing.
R1-5: for a payment it is derived from the transaction itself (`deriveWalletSignSummary`): `to` / `amountSompi` are its
first payment output, `changeAddress` / `changeSompi` its change (the last output, back to the payer, when it is not the
only one), `feeSompi` what the inputs hold above the outputs, `outputs` every output in order.

## Properties

### amountSompi?

> `readonly` `optional` **amountSompi?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:71

***

### changeAddress?

> `readonly` `optional` **changeAddress?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:72

***

### changeSompi?

> `readonly` `optional` **changeSompi?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:73

***

### feeSompi?

> `readonly` `optional` **feeSompi?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:74

***

### from

> `readonly` **from**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:69

***

### inputCount

> `readonly` **inputCount**: `number`

Defined in: packages/sdk/src/wallets/browser-signer.ts:75

***

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:68

***

### outputs?

> `readonly` `optional` **outputs?**: readonly [`WalletSummaryOutput`](WalletSummaryOutput.md)[]

Defined in: packages/sdk/src/wallets/browser-signer.ts:78

R1-5 · every output of the transaction in order: required on mainnet, compared wherever it is stated.

***

### to?

> `readonly` `optional` **to?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:70

***

### txId

> `readonly` **txId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:76
