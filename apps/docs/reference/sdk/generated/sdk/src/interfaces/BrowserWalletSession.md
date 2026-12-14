[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / BrowserWalletSession

# Interface: BrowserWalletSession

Defined in: packages/sdk/src/wallets/browser-signer.ts:253

## Properties

### active

> `readonly` **active**: `boolean`

Defined in: packages/sdk/src/wallets/browser-signer.ts:263

false once the session was dropped (account or network changed, closed).

***

### address

> `readonly` **address**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:255

***

### droppedReason?

> `readonly` `optional` **droppedReason?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:264

***

### kind

> `readonly` **kind**: [`BrowserWalletKind`](../type-aliases/BrowserWalletKind.md)

Defined in: packages/sdk/src/wallets/browser-signer.ts:254

***

### networkEvidence

> `readonly` **networkEvidence**: `"wallet"` \| `"connect"` \| `"address-prefix"`

Defined in: packages/sdk/src/wallets/browser-signer.ts:259

How the wallet's network was established: its own answer, the id it was connected with, or its address prefix only.

***

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:257

The HardKAS network id the session is for.

***

### statedPublicKey?

> `readonly` `optional` **statedPublicKey?**: `string`

Defined in: packages/sdk/src/wallets/browser-signer.ts:261

The public key the wallet states, if it states one (informational: HardKAS verifies against the address's key).

## Methods

### close()

> **close**(): `void`

Defined in: packages/sdk/src/wallets/browser-signer.ts:279

Drops the session and its event listeners.

#### Returns

`void`

***

### refresh()

> **refresh**(): `Promise`\<`void`\>

Defined in: packages/sdk/src/wallets/browser-signer.ts:266

Reads the wallet's active address and network again; refuses (and drops the session) when they are not the session's.

#### Returns

`Promise`\<`void`\>

***

### signMessage()

> **signMessage**(`message`): `Promise`\<[`WalletSignedMessage`](WalletSignedMessage.md)\>

Defined in: packages/sdk/src/wallets/browser-signer.ts:277

Asks the wallet to sign a text message (`signMessage(message)`, one argument) and normalizes its answer (one of the
three shapes of message-signature.ts). The signature is NOT verified here: verify it with
`verifyWalletMessageSignature` (a page's own kaspa-wasm) or, on the Node side, `verifyWalletMessage`.

#### Parameters

##### message

`string`

#### Returns

`Promise`\<[`WalletSignedMessage`](WalletSignedMessage.md)\>

***

### signTransaction()

> **signTransaction**(`request`, `options?`): `Promise`\<[`WalletSignedTransaction`](WalletSignedTransaction.md)\>

Defined in: packages/sdk/src/wallets/browser-signer.ts:271

Asks the wallet to sign exactly the request's inputs, then checks what came back (see the header). R1-5: when the
page knows what the person asked for, `options.expect` holds the transaction to it before the wallet is asked.

#### Parameters

##### request

[`WalletSignRequest`](WalletSignRequest.md)

##### options?

[`WalletSignOptions`](WalletSignOptions.md)

#### Returns

`Promise`\<[`WalletSignedTransaction`](WalletSignedTransaction.md)\>
