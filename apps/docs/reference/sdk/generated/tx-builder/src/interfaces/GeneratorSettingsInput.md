[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [tx-builder/src](../README.md) / GeneratorSettingsInput

# Interface: GeneratorSettingsInput

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:32

Generator settings passed through unchanged to the WASM SDK.
See kaspa-wasm's `IGeneratorSettingsObject` for the full field list. We
accept `any` for `entries`/`outputs`/`priorityFee` because the SDK accepts
multiple shapes (arrays, single object, `UtxoContext`, `PaymentOutput`, etc.);
validating here would drift from upstream.

## Properties

### changeAddress

> `readonly` **changeAddress**: `string`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:37

***

### entries

> `readonly` **entries**: `unknown`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:34

***

### feeRate?

> `readonly` `optional` **feeRate?**: `number`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:45

Fee rate in sompi per gram, applied by the Generator to every transaction it builds (never below the network minimum).

***

### minimumSignatures?

> `readonly` `optional` **minimumSignatures?**: `number`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:48

***

### networkId

> `readonly` **networkId**: `string`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:33

***

### outputs?

> `readonly` `optional` **outputs?**: `unknown`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:36

Payment outputs. Omit them (an empty list is refused) for a sweep: everything goes to `changeAddress`.

***

### payload?

> `readonly` `optional` **payload?**: `string` \| `Uint8Array`\<`ArrayBufferLike`\>

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:46

***

### priorityFee?

> `readonly` `optional` **priorityFee?**: `number` \| `bigint` \| \{ `amount`: `bigint`; `source?`: `number`; \}

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:43

Absolute extra fee in sompi. Set it, even to 0, when there are outputs; leave it unset for a compound. As an object,
`source` is kaspa-wasm's `FeeSource`: the sender pays (the default), or the receiver (the network fee comes out of the
outputs; the pinned Generator panics when they do not cover it, see generator-plan.ts `oneUtxoSweepFee`).

***

### sigOpCount?

> `readonly` `optional` **sigOpCount?**: `number`

Defined in: packages/tx-builder/src/kaspa-wallet-adapter.ts:47
