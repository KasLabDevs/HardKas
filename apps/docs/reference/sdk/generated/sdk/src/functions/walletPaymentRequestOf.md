[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / walletPaymentRequestOf

# Function: walletPaymentRequestOf()

> **walletPaymentRequestOf**(`sdk`, `plan`, `options?`): `Promise`\<\{ `request`: [`WalletSignRequest`](../interfaces/WalletSignRequest.md); `unsignedTransaction`: `unknown`; \}\>

Defined in: [packages/sdk/src/wallets/wallet-payments.ts:227](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/wallets/wallet-payments.ts#L227)

MAINNET-ONE-DOOR-1 (R-14) · the request a wallet signs for a payment plan of its own address that exists already: the
unsigned transaction exactly as the payment signer builds it, every input the wallet's (WALLET_INPUT_NOT_OWNED
otherwise), the summary of its header. `unsignedTransaction` is that transaction as kaspa-wasm's `serializeToObject()`
gives it (amounts exact): what `reviewMainnetWalletPlan` reads. The payer is the plan's `from.address`.

On mainnet the plan passed in is not what is used: the request is built from this workspace's stored copy under that
plan's contentHash, checked by `tx.checkMainnetWalletPlan` (MAINNET_WALLET_PLAN_UNRESOLVED when it is not stored,
MAINNET_FOREIGN_PLAN_REFUSED when this user did not plan it on this computer, and the rest of that check).
`hardkas pskt sign --external-signed` rebuilds the request this way, then completes the payment with
`completeWalletPayment` (through `sdk.tx.sign`). A plan that declares mainnet is refused on any other network
(WALLET_NETWORK_MISMATCH). Nothing is signed; no key is read (HardKAS holds none for the wallet).

Off mainnet (A18-1) the plan must be one this user made on this computer that still hashes to its contentHash
(TX_PLAN_NOT_AUTHORED otherwise): a plan's network label is its own word, and a signature does not commit to a network.
With `allowForeignPlan` another plan is taken when this instance's node lists every input as unspent
(WALLET_INPUT_NOT_ON_NETWORK otherwise).

## Parameters

### sdk

[`Hardkas`](../classes/Hardkas.md)

### plan

[`TxPlanArtifact`](../interfaces/TxPlanArtifact.md)

### options?

#### allowForeignPlan?

`boolean`

A18-1 · off mainnet: the plan was not made by this user here (another machine or person, or changed after it was
planned). With it, this instance's node must list every input as unspent. On mainnet nothing lifts authorship.

## Returns

`Promise`\<\{ `request`: [`WalletSignRequest`](../interfaces/WalletSignRequest.md); `unsignedTransaction`: `unknown`; \}\>
