[**HardKAS SDK**](../../../../../README.md)

***

[HardKAS SDK](../../../../../README.md) / [sdk/src](../../../README.md) / [pskt](../README.md) / unsignedTransactionJsonOf

# Function: unsignedTransactionJsonOf()

> **unsignedTransactionJsonOf**(`payload`): `string`

Defined in: packages/sdk/src/pskt.ts:24

R1-5 (2026-12-07) · the one transaction of a PSKT payload as a wallet builds it from the PSKT: kaspa-wasm's safe JSON,
its UTXO entries included, no signature script. A wallet route holds it to the transaction it checked before a wallet is
asked, every field a signature commits to (`checkWalletSignedTransaction(checked, thisJson, [])`): the PSKT HardKAS
builds carries no compute budget and no storage mass, and an input that states no sequence is final (u64::MAX), so a
PSKT can be another transaction with the same outputs, and even the same id. PSKT_PAYLOAD_MALFORMED when the payload does
not hold exactly one transaction; kaspa-wasm's own error when it cannot be loaded. Reads no key; contacts nothing.

## Parameters

### payload

`PortableSigningPayload`

## Returns

`string`
