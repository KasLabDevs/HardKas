---
title: "Wallet UTXO management"
sidebar_label: "09 - Wallet UTXO Management (Phase 1A)"
description: "Coin control with the wallet.utxos API of @hardkas/toolkit: measure the UTXO fragmentation of a simnet development wallet and plan around it."
---

# 09 - Wallet UTXO Management (Phase 1A)

When building professional Wallets, Treasury management tools, or Merchant services on Kaspa, standard send and receive functions are not enough. High-volume systems require granular **Coin Control** to manage fragmentation and optimize fees.

The `@hardkas/toolkit` includes built-in UTXO analysis and planning through the `wallet.utxos` API.

## Analysis and Diagnostics

Instead of blindly parsing arrays of UTXOs, you can instantly measure the health of a wallet:

> `WalletToolkit` is a **simnet-only development wallet** with a synthetic identity (its keys are derivable from the wallet name). It refuses public networks; never send real funds to its addresses.

```typescript
const wallet = WalletToolkit.open("merchant-vault", { networkId: "simnet" });

// Quick stats
const stats = await wallet.utxos.statistics();
console.log(`Total UTXOs: ${stats.totalUtxos}, Average Size: ${stats.averageValue} Sompi`);

// Detect dust
const dust = await wallet.utxos.analyzeDust({ thresholdSompi: 10_00000000n });
console.log(`Dust percentage: ${dust.dustPercentage * 100}%`);

// High level analysis and recommendations
const analysis = await wallet.utxos.analyze();
console.log(analysis.recommendedActions); // e.g. ["consolidate"]
```

## Planning Consolidations

If a wallet becomes too fragmented (containing hundreds of small UTXOs), subsequent transactions will incur massive mass penalties, or even fail if they exceed the maximum inputs per transaction.

To solve this, HardKAS provides built-in consolidation planning:

```typescript
const plan = await wallet.utxos.consolidate();

console.log(`Selected inputs: ${plan.inputs.length}`);
console.log(`Fee to consolidate: ${plan.estimatedFee} sompi at ${plan.feeRate} sompi/gram`);
console.log(`Estimated future fee savings: ${plan.estimatedSavings}`);
```

*Note: `wallet.utxos.consolidate()` only returns a `ConsolidationPlan` to inspect: it signs, sends and records nothing. `wallet.consolidate()` is the spend it previews.*

*The plan is the one `wallet.consolidate({ to, maxUtxos, feeRate, priority })` would sign now, with the same options: the same selection (the smallest spendable UTXOs first, at most `maxUtxos`, 70 by default), the same planner (the kaspa-wasm Generator), the same fee rate (`feeRate`, else the node's estimate for `priority`) and the same refusals, including the wallet's fee limit. Immature coinbase outputs are left out, said in `warnings`. `estimatedSavings` compares the fee with spending each input alone (one input, two outputs) at the same rate: a rough comparison, not a prediction. The default fits in one standard transaction: 70 Schnorr P2PK inputs pay 7,876,600 sompi at the relay minimum, within the default fee limit (0.1 KAS) up to 126 sompi/gram (`FEE_EXCEEDS_MAX` above it). A wallet holding more consolidates over several calls. A larger `maxUtxos` can select more inputs than one standard transaction holds (100 do not fit): they are refused (`MULTI_TRANSACTION_PLAN_REQUIRED`), here and by `wallet.consolidate()`. To sign at the rate the preview used, pass it on: `wallet.consolidate({ feeRate: plan.feeRate })`.*

## Granular Transaction Planning (Phase 1B)

Beyond general consolidation, the UTXO Toolkit allows for explicit control over UTXO management without mutating the wallet state. All of these methods return a structured `Plan` (e.g., `SplitPlan`, `MergePlan`, `SweepPlan`) that describes the transaction's inputs and outputs. Each one is planned like `consolidate()`: by the wallet's own planner (the kaspa-wasm Generator) at the wallet's fee rate (`feeRate`, else the node's estimate for `priority`), with the planner's refusals and the wallet's fee limit; `feeRate` in the result is the rate it was planned at.

### Splitting UTXOs

To break a large UTXO into smaller chunks (useful for concurrent spending):

```typescript
// Symmetrical split (e.g., divide into 5 equal parts)
const split = await wallet.utxos.splitPlan({
  utxoId: "a1b2c3d4...",
  intoCount: 5
});

// Asymmetrical split (e.g., specific exact outputs, rest goes to change)
const asymSplit = await wallet.utxos.splitPlan({
  utxoId: "a1b2c3d4...",
  outputs: [
    { amountSompi: 10_00000000n }, 
    { amountSompi: 20_00000000n }
  ]
});
```

*`splitPlan` spends the named UTXO alone, through the wallet's payment planner. With `outputs`, those amounts go to the wallet and the change comes back to it (the planner turns only dust change into fee). With `intoCount`, the UTXO's value less the fee is cut into that many parts; the last one is the change and carries the remainder of the division. Refusals: `INSUFFICIENT_FUNDS_UPSTREAM` (the UTXO does not cover the outputs and the fee), `OUTPUT_BELOW_STANDARD_AMOUNT` and `CHANGE_BELOW_STANDARD_OUTPUT` (a part too small for a standard output), `NO_SPENDABLE_UTXOS` (a coinbase output not provably mature yet), `COVENANT_UTXO_NOT_PAYMENT_INPUT` (a covenant's UTXO) and `FEE_EXCEEDS_MAX`.*

### Merging Specific UTXOs

If you want to merge specific UTXOs (e.g., all the dust UTXOs you analyzed earlier):

```typescript
const dust = await wallet.utxos.analyzeDust();
const merge = await wallet.utxos.mergePlan({
  utxoIds: dust.dustUtxos.map(u => u.transactionId)
});
```

*`mergePlan` is a consolidation of exactly the named UTXOs into one output to the wallet, planned as `wallet.consolidate()` plans one, with the same refusals. An immature coinbase among them is left out (said in `warnings`); a UTXO named twice (by `txid` and by `txid:index`) is refused. When the named UTXOs are the wallet's smallest, the plan is the one `wallet.consolidate({ maxUtxos })` would sign.*

### Sweeping the Wallet

To transfer the entire balance of the wallet to a destination address:

```typescript
const sweep = await wallet.utxos.sweepPlan({
  destinationAddress: "kaspasim:qz7u9..."
});
console.log(`Fee: ${sweep.estimatedFee} sompi at ${sweep.feeRate} sompi/gram`);
```

*`sweepPlan` is the plan `wallet.sweep({ to })` would sign, without signing or sending it: the same planner (the kaspa-wasm Generator), the same fee rate (`feeRate`, else the node's estimate for `priority`) and the same refusals, including the wallet's fee limit. The network fee comes out of what is sent, also when the wallet holds a single UTXO (203,600 sompi for one Schnorr P2PK UTXO at the relay minimum). To sign at the rate the preview used, pass it on: `wallet.sweep({ to, feeRate: sweep.feeRate })`.*

## The "Plan Only" Philosophy

In HardKAS, the Toolkit describes, plans, and diagnoses. The execution belongs to lower layers. 
Methods like `consolidate`, `splitPlan`, `mergePlan`, and `sweepPlan` will never broadcast a transaction or mutate the local database. They return a plan that you can inspect, serialize, simulate, or ask the user to approve before execution. A plan made without a `feeRate` follows the node's current fee estimate, so the same call can price differently later; give the `feeRate` to fix it.

## Coin Control Persistence (Phase 1C)

Effective treasury management requires locking specific UTXOs so they aren't accidentally spent by automated planners. HardKAS introduces **Coin Control State**, a local persistence layer stored next to the wallet store: the store's path with `.json` replaced by `-utxo-control.json`, or `default-utxo-control.json` in the current directory when the wallet has no `storePath`.

### Freezing UTXOs

When you freeze a UTXO, it is automatically excluded from **all** diagnostic tools and planners:

```typescript
await wallet.utxos.freeze("a1b2c3d4...", "Reserved for manual spending");

// The frozen UTXO is excluded by default
const stats = await wallet.utxos.statistics();
console.log(stats.availableUtxos); // Excludes frozen
console.log(stats.frozenUtxos);    // 1

// Planners will throw an error if you try to use a frozen UTXO explicitly
// unless you override the safety lock.
```

### Overriding the Lock

If you absolutely must inspect or plan a transaction using frozen UTXOs, use the `includeFrozen: true` override:

```typescript
const fullStats = await wallet.utxos.statistics({ includeFrozen: true });
const split = await wallet.utxos.splitPlan({ 
  utxoId: "a1b2c3d4...", 
  intoCount: 2, 
  includeFrozen: true 
});
```

### Labels and Notes

You can attach metadata to UTXOs for organizational purposes. This metadata is purely local and never enters a transaction unless you explicitly map it to a payload:

```typescript
await wallet.utxos.labels.set("a1b2c3d4...", "DoNotSpend-Dust");
await wallet.utxos.notes.set("a1b2c3d4...", "Waiting for fees to drop");

const label = await wallet.utxos.labels.get("a1b2c3d4...");
```
