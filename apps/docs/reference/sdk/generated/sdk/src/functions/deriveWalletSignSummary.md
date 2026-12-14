[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / deriveWalletSignSummary

# Function: deriveWalletSignSummary()

> **deriveWalletSignSummary**(`request`): \{ `reading`: [`WalletPaymentReading`](../interfaces/WalletPaymentReading.md); `summary`: [`WalletSignSummary`](../interfaces/WalletSignSummary.md); \} \| \{ `issue`: `string`; \}

Defined in: packages/sdk/src/wallets/browser-signer.ts:108

R1-5 · the summary of a payment request derived from its transaction — the strict reading of the very text a wallet is
handed (wallet-transaction.ts) — never from what the request states of itself: the payer, every output in order (its
address, its amount, payment or change), the first payment as `to` / `amountSompi`, the change as `changeAddress` /
`changeSompi`, the fee, the number of inputs. `issue` says why the transaction cannot be read so.

## Parameters

### request

`Pick`\<[`WalletSignRequest`](../interfaces/WalletSignRequest.md), `"networkId"` \| `"address"` \| `"txJsonString"` \| `"txId"`\>

## Returns

\{ `reading`: [`WalletPaymentReading`](../interfaces/WalletPaymentReading.md); `summary`: [`WalletSignSummary`](../interfaces/WalletSignSummary.md); \} \| \{ `issue`: `string`; \}
