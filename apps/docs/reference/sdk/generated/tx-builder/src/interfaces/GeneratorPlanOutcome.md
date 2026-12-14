[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [tx-builder/src](../README.md) / GeneratorPlanOutcome

# Interface: GeneratorPlanOutcome

Defined in: packages/tx-builder/src/generator-plan.ts:71

## Properties

### changeSompi

> `readonly` **changeSompi**: `bigint`

Defined in: packages/tx-builder/src/generator-plan.ts:76

What the transaction sends to `changeAddress` (all of it, for a consolidation).

***

### feeSompi

> `readonly` **feeSompi**: `bigint`

Defined in: packages/tx-builder/src/generator-plan.ts:77

***

### inputs

> `readonly` **inputs**: readonly [`Utxo`](Utxo.md)[]

Defined in: packages/tx-builder/src/generator-plan.ts:72

***

### mass

> `readonly` **mass**: `bigint`

Defined in: packages/tx-builder/src/generator-plan.ts:78

***

### outputs

> `readonly` **outputs**: readonly `object`[]

Defined in: packages/tx-builder/src/generator-plan.ts:74

The payment outputs; with `feeFromOutput`, what the built output carries (its value less the fee).
