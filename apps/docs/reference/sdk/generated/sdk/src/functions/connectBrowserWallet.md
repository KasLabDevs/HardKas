[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / connectBrowserWallet

# Function: connectBrowserWallet()

> **connectBrowserWallet**(`kind`, `options`): `Promise`\<[`BrowserWalletSession`](../interfaces/BrowserWalletSession.md)\>

Defined in: packages/sdk/src/wallets/browser-signer.ts:391

Connects to a browser wallet for transactions on `options.networkId`: mainnet refused before the wallet is touched
while MAINNET_WALLET_SIGNING_ENABLED is off (on in this build); the extension looked up now; the connection asked (a
popup); the active address and network read and checked; the session dropped on `accountsChanged` / `networkChanged`.

## Parameters

### kind

[`BrowserWalletKind`](../type-aliases/BrowserWalletKind.md)

### options

[`ConnectBrowserWalletOptions`](../interfaces/ConnectBrowserWalletOptions.md)

## Returns

`Promise`\<[`BrowserWalletSession`](../interfaces/BrowserWalletSession.md)\>
