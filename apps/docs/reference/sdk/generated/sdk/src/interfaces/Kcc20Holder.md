[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / Kcc20Holder

# Interface: Kcc20Holder

Defined in: packages/sdk/src/kcc20.ts:94

A token output to create: its owner (0x00/0x01 Schnorr or 0x02 compressed ECDSA), optional borrow scheme, amount and KAS.

## Properties

### amount

> `readonly` **amount**: `bigint`

Defined in: packages/sdk/src/kcc20.ts:98

Token base units: an exact integer, 0 to 2^63 - 1.

***

### borrowGuard?

> `readonly` `optional` **borrowGuard?**: `string`

Defined in: packages/sdk/src/kcc20.ts:106

Optional 32-byte hex borrow guard committed on this output (required when borrowScheme is 0x02/0x03, or threshold payload for 0x01).

***

### borrowScheme?

> `readonly` `optional` **borrowScheme?**: `0` \| `1` \| `2` \| `3`

Defined in: packages/sdk/src/kcc20.ts:104

Optional borrow scheme on the created output: 0x00 (disabled, default), 0x01 (amount-threshold), 0x02 (schnorr-signature), 0x03 (hash-chain).

***

### kasSompi?

> `readonly` `optional` **kasSompi?**: `bigint`

Defined in: packages/sdk/src/kcc20.ts:100

KAS locked in the output (sompi); default KCC20_DEFAULT_OUTPUT_SOMPI at deploy, an equal share at transfer.

***

### owner

> `readonly` **owner**: `string`

Defined in: packages/sdk/src/kcc20.ts:96

An account of this workspace, a P2PK address (Schnorr or ECDSA), a 32-byte x-only pubkey (hex), or a 33-byte compressed ECDSA pubkey (hex).

***

### ownerScheme?

> `readonly` `optional` **ownerScheme?**: `0` \| `1` \| `2`

Defined in: packages/sdk/src/kcc20.ts:102

Owner authentication scheme: 0x00 (p2pk-schnorr/v1, default), 0x01 (p2pkh-schnorr/v1), or 0x02 (p2pkh-ecdsa/v1).
