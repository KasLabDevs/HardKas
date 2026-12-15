[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / validateWalletSignSummary

# Function: validateWalletSignSummary()

> **validateWalletSignSummary**(`request`): `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:166

Validates that `request.summary` is well-formed and matches `request` (`txId`, `networkId`, `address`, inputs and
outputs). R1-5: a payment's summary is compared with the one derived from its transaction (`deriveWalletSignSummary`):
every recipient, amount, the change, its address and the fee; on mainnet all of them and every output must be stated.
Returns `undefined` when valid or a concise mismatch reason string.

## Parameters

### request

[`WalletSignRequest`](../interfaces/WalletSignRequest.md)

## Returns

`string`
