[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / prepareWalletPayment

# Function: prepareWalletPayment()

> **prepareWalletPayment**(`sdk`, `options`): `Promise`\<\{ `plan`: [`TxPlanArtifact`](../interfaces/TxPlanArtifact.md); `request`: [`WalletSignRequest`](../interfaces/WalletSignRequest.md); \}\>

Defined in: [packages/sdk/src/wallets/wallet-payments.ts:195](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/wallets/wallet-payments.ts#L195)

Plans a P2PK payment from a browser wallet's address (`sdk.tx.plan`) and the request the page hands the wallet.
Elsewhere the plan is stored once signed. On mainnet (MAINNET-ONE-DOOR-1, R-14) it is written to this workspace's store
now, as `hardkas tx plan` keeps its copy, and the request is built from the copy `tx.checkMainnetWalletPlan` reads back
and checks as a mainnet send checks it (a HardKAS-managed key, the fee limit, the header, the change, authorship…):
HardKAS asks a wallet to sign nothing that check refuses. A plan it refuses stays in the store, and the sign and the send
refuse it too. Nothing is signed; no key is read (HardKAS holds none for the wallet).

## Parameters

### sdk

[`Hardkas`](../classes/Hardkas.md)

### options

[`WalletPaymentOptions`](../interfaces/WalletPaymentOptions.md)

## Returns

`Promise`\<\{ `plan`: [`TxPlanArtifact`](../interfaces/TxPlanArtifact.md); `request`: [`WalletSignRequest`](../interfaces/WalletSignRequest.md); \}\>
