[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / WalletSignRequest

# Interface: WalletSignRequest

Defined in: packages/sdk/src/wallets/browser-signer.ts:126

What HardKAS asks a wallet to sign (made by `prepareWalletPayment` or `sdk.covenants.walletDraftRequest`).

## Properties

### address

> `readonly` **address**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:133

The wallet address whose key signs.

***

### autoFinalized

> `readonly` **autoFinalized**: `boolean`

Defined in: packages/sdk/src/wallets/browser-signer.ts:142

false for contract inputs: the wallet returns the bare signature push, HardKAS assembles the unlock.

***

### draftContentHash?

> `readonly` `optional` **draftContentHash?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:146

Contract requests: the draft whose slots the signatures fill (its contentHash).

***

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:131

The HardKAS network id of the transaction ("simnet", "testnet-10", "devnet", or "mainnet" in Phase 2).

***

### planArtifactId

> `readonly` **planArtifactId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:144

The plan the transaction is built from (its contentHash).

***

### publicKey

> `readonly` **publicKey**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:135

That address's x-only public key (hex): the key each signature is verified against.

***

### purpose

> `readonly` **purpose**: `"payment"` \| `"contract"`

Defined in: packages/sdk/src/wallets/browser-signer.ts:129

A P2PK payment (every input the wallet's), or contract inputs of a v1 engine draft (the wallet signs its slots).

***

### schema

> `readonly` **schema**: `"hardkas.walletSignRequest.v1"`

Defined in: packages/sdk/src/wallets/browser-signer.ts:127

***

### signInputs

> `readonly` **signInputs**: readonly `object`[]

Defined in: packages/sdk/src/wallets/browser-signer.ts:140

Exactly the inputs the wallet signs, SIGHASH_ALL.

***

### summary?

> `readonly` `optional` **summary?**: [`WalletSignSummary`](WalletSignSummary.md)

Defined in: packages/sdk/src/wallets/browser-signer.ts:148

MA-11 · Human-readable transaction summary verified before signing on mainnet.

***

### txId

> `readonly` **txId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:138

***

### txJsonString

> `readonly` **txJsonString**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:137

The SDK's safe JSON of the unsigned transaction HardKAS built.
