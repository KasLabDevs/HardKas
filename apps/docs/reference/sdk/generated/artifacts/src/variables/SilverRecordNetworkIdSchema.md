[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [artifacts/src](../README.md) / SilverRecordNetworkIdSchema

# Variable: SilverRecordNetworkIdSchema

> `const` **SilverRecordNetworkIdSchema**: `ZodUnion`\<readonly \[`ZodLiteral`\<`"simnet"`\>, `ZodLiteral`\<`"devnet"`\>, `ZodString`, `ZodLiteral`\<`"mainnet"`\>\]\>

Defined in: packages/artifacts/src/schemas.ts:1099

INT9-A (I-1): the networks a Silver record can name. Deploy, spend and covenant records name the network they ran
on: simnet, devnet (an own `rusty-kaspad --devnet`, proven by its endpoint), or testnet-\<n\> behind the payments'
opt-in (it was simnet and testnet-\<n\> only: a devnet run was sent and its record then failed `artifact verify`).
`mainnet` is accepted ONLY so a record can be read and verified: no HardKAS command writes one (Silver is refused on
mainnet); `artifact verify` checks its integrity offline, and contacts a mainnet node only for a network check asked
for while MAINNET_CONNECTIONS_ENABLED is on (as in this build). `simulated` is never a Silver network: HardKAS has no
Silver simulator, and a Silver record must name a verified rusty-kaspad.
