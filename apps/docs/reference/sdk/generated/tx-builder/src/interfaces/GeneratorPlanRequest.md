[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [tx-builder/src](../README.md) / GeneratorPlanRequest

# Interface: GeneratorPlanRequest

Defined in: packages/tx-builder/src/generator-plan.ts:42

## Properties

### changeAddress

> `readonly` **changeAddress**: `string`

Defined in: packages/tx-builder/src/generator-plan.ts:47

***

### feeFromOutput?

> `readonly` `optional` **feeFromOutput?**: `boolean`

Defined in: packages/tx-builder/src/generator-plan.ts:68

SWEEP-ONE-UTXO · the network fee comes out of the one output (kaspa-wasm `FeeSource.ReceiverPays`), so that one UTXO
can be spent whole to another address. Only with exactly one UTXO and one output of its whole value: the Generator's
compound mode (no outputs) builds nothing from a single UTXO (rusty-kaspa 2.1.0 wallet/core generator.rs: fewer than
two aggregated UTXOs is a no-op). The fee is checked before the Generator runs (see `oneUtxoSweepFee`).

***

### feeRate?

> `readonly` `optional` **feeRate?**: `bigint`

Defined in: packages/tx-builder/src/generator-plan.ts:52

Sompi per gram. At or below the relay minimum (100) the transaction pays the minimum, charged on the compute mass;
above it the rate is priority, priced on max(compute, storage) as the mempool ranks it (FEE-POLICY-1).

***

### networkId?

> `readonly` `optional` **networkId?**: `string`

Defined in: packages/tx-builder/src/generator-plan.ts:43

***

### outputs

> `readonly` **outputs**: readonly `object`[]

Defined in: packages/tx-builder/src/generator-plan.ts:46

Payment outputs. Empty for a consolidation: every selected input goes to `changeAddress`.

***

### payload?

> `readonly` `optional` **payload?**: `string`

Defined in: packages/tx-builder/src/generator-plan.ts:54

Transaction payload (hex); the Generator prices its mass.

***

### syntheticIdentities?

> `readonly` `optional` **syntheticIdentities?**: `boolean`

Defined in: packages/tx-builder/src/generator-plan.ts:61

Plans the simulator's identities (aliases such as `kaspa:sim_alice`, `mock-script`,
transaction ids that are not 64-hex, addresses of any network) under mass-equivalent
simnet stand-ins and maps them back. Only for the simulator: on a real network an
invalid identity must fail.

***

### utxos

> `readonly` **utxos**: readonly [`Utxo`](Utxo.md)[]

Defined in: packages/tx-builder/src/generator-plan.ts:44
