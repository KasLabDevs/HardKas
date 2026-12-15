[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / ConnectBrowserWalletOptions

# Interface: ConnectBrowserWalletOptions

Defined in: packages/sdk/src/wallets/browser-signer.ts:195

## Properties

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:200

The HardKAS network id the session must be on (the plan's network). Mainnet is refused before the wallet is touched
while MAINNET_WALLET_SIGNING_ENABLED is off (on in this build).

***

### onDropped?

> `readonly` `optional` **onDropped?**: (`reason`) => `void`

Defined in: packages/sdk/src/wallets/browser-signer.ts:204

Called once when the session is dropped by the wallet (account or network changed).

#### Parameters

##### reason

`string`

#### Returns

`void`

***

### window?

> `readonly` `optional` **window?**: `unknown`

Defined in: packages/sdk/src/wallets/browser-signer.ts:202

Where the extension is injected (default: globalThis, read when connect is called).
