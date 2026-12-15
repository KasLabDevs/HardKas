import { Utxo } from "@hardkas/query";
import type { FeePriority } from "./fee-estimator.js";

export interface UtxoStatistics {
  totalUtxos: number;
  availableUtxos: number;
  frozenUtxos: number;
  totalValue: bigint;
  availableValue: bigint;
  frozenValue: bigint;
  averageValue: bigint;
  largest: bigint;
  smallest: bigint;
  includeFrozen: boolean;
}

export interface DustAnalysis {
  dustUtxos: Utxo[];
  normalUtxos: Utxo[];
  totalDustValue: bigint;
  dustPercentage: number;
}

export type Recommendation = "consolidate" | "mergeDust" | "splitLarge" | "none";

export interface WalletAnalysis {
  utxoCount: number;
  fragmentationScore: number; // 0.0 to 1.0 (e.g. dustCount / totalUtxos)
  dustCount: number;
  totalValue: bigint;
  recommendedActions: Recommendation[];
}

export interface ConsolidationPlan {
  strategy: string;
  inputs: Utxo[];
  outputs: any[]; // Target outputs (usually one consolidated output back to the wallet)
  estimatedFee: bigint;
  /**
   * Consolidations and merges: what spending each input alone (one input, two outputs) would pay, less this plan's fee;
   * never below 0. A rough comparison, not a prediction. 0 for splits and sweeps.
   */
  estimatedSavings: bigint;
  warnings: string[];
  /**
   * The fee rate (sompi/gram) the plan was made at, when the wallet's own planner made it (on a WalletToolkit): the one
   * given, else the node's estimate for the priority (never below the relay minimum). Pass it on to sign at the same rate,
   * e.g. `wallet.sweep({ to, feeRate })`. Absent when the fee is the estimate a `WalletUtxoApi` was built with.
   */
  feeRate?: bigint;
}

export interface SplitPlan extends ConsolidationPlan {
  strategy: "split";
}

export interface MergePlan extends ConsolidationPlan {
  strategy: "merge";
}

export interface SweepPlan extends ConsolidationPlan {
  strategy: "sweep";
}

/** UTXO-PLANS-REAL-FEE · what the wallet's planner returns: the transaction its spend path would sign, unsigned. */
export interface PlannedSpend {
  /** The listed UTXOs the transaction spends, in the plan's order (immature coinbase outputs are left out). */
  inputs: Utxo[];
  /** Every output, the change included. */
  outputs: { address: string; amount: bigint }[];
  fee: bigint;
  feeRate: bigint;
  warnings: string[];
  /** Consolidations and merges: the fee of a one-input, two-output spend of the wallet at the same rate. */
  oneInputSpendFee?: bigint;
}

/**
 * UTXO-PLANS-REAL-FEE (SWEEPPLAN-REAL-FEE) · plans `wallet.utxos`' previews with the wallet's own planner, without signing or
 * sending anything: the kaspa-wasm Generator, the fee rate, refusals and fee limit of the wallet's spends. A WalletToolkit
 * gives one to its `utxos` API; a `WalletUtxoApi` built without one prices its plans with the estimate it was given.
 */
export interface WalletUtxoPlanner {
  /** As `wallet.sweep({ to: destinationAddress, feeRate, priority })` would plan these UTXOs. */
  sweep(args: { utxos: Utxo[]; destinationAddress: string; feeRate?: bigint; priority?: FeePriority }): Promise<PlannedSpend>;
  /** As `wallet.consolidate({ to, maxUtxos, feeRate, priority })` would select and plan from these UTXOs. */
  consolidate(args: { utxos: Utxo[]; to?: string; maxUtxos?: number; feeRate?: bigint; priority?: FeePriority }): Promise<PlannedSpend>;
  /** These UTXOs, all of them, into one output to the wallet. */
  merge(args: { utxos: Utxo[]; feeRate?: bigint; priority?: FeePriority }): Promise<PlannedSpend>;
  /** This UTXO alone into outputs to the wallet: the amounts given and the change, or `intoCount` parts of its value. */
  split(args: { utxo: Utxo; intoCount?: number; outputs?: bigint[]; feeRate?: bigint; priority?: FeePriority }): Promise<PlannedSpend>;
}

import { UtxoControlStore, UtxoControlState } from './stores/utxo-control-store.js';

export interface UtxoListOpts { includeFrozen?: boolean | undefined }

/** The fee options of a plan, as the wallet's spends take them. */
export interface PlanFeeOpts {
  /** Sompi per gram, as in `wallet.sweep({ feeRate })`. Ignored by a `WalletUtxoApi` built without a planner. */
  feeRate?: bigint | undefined;
  /** As in `wallet.sweep({ priority })`; used when no `feeRate` is given. Ignored without a planner. */
  priority?: FeePriority | undefined;
}

const feeOpts = (opts: PlanFeeOpts) => ({
  ...(opts.feeRate !== undefined ? { feeRate: opts.feeRate } : {}),
  ...(opts.priority !== undefined ? { priority: opts.priority } : {})
});

export class WalletUtxoApi {
  constructor(
    private readonly fetchUtxos: () => Promise<Utxo[]>,
    private readonly address: () => Promise<string>,
    private readonly estimateFee: (inputs: number, outputs: number) => Promise<bigint>,
    private readonly store: UtxoControlStore,
    /** UTXO-PLANS-REAL-FEE: plans every preview as the wallet's spends would; without it, `estimateFee` prices them. */
    private readonly planner?: WalletUtxoPlanner
  ) {}

  private isFrozen(u: Utxo): boolean {
    const state = this.store.getState();
    return Boolean(state.frozen[u.transactionId] || state.frozen[`${u.transactionId}:${u.outputIndex}`]);
  }

  /** UTXO-PLANS-REAL-FEE · the planner's transaction as a plan of this API. */
  private planned<S extends string>(strategy: S, spend: PlannedSpend, frozenWarning: (count: number) => string): ConsolidationPlan & { strategy: S } {
    const frozen = spend.inputs.filter((u) => this.isFrozen(u)).length;
    const savings = spend.oneInputSpendFee !== undefined ? BigInt(spend.inputs.length) * spend.oneInputSpendFee - spend.fee : 0n;
    return {
      strategy,
      inputs: spend.inputs,
      outputs: spend.outputs,
      estimatedFee: spend.fee,
      estimatedSavings: savings > 0n ? savings : 0n,
      warnings: [...(frozen > 0 ? [frozenWarning(frozen)] : []), ...spend.warnings],
      feeRate: spend.feeRate
    };
  }

  /**
   * List UTXOs currently available in the wallet.
   * Frozen UTXOs are excluded by default unless includeFrozen: true.
   */
  async list(opts?: UtxoListOpts): Promise<Utxo[]> {
    const all = await this.fetchUtxos();
    const state = this.store.getState();
    if (opts?.includeFrozen) {
      return all;
    }
    return all.filter(u => !state.frozen[u.transactionId] && !state.frozen[`${u.transactionId}:${u.outputIndex}`]);
  }

  /**
   * Return basic statistics about the UTXO set.
   */
  async statistics(opts?: UtxoListOpts): Promise<UtxoStatistics> {
    const allUtxos = await this.fetchUtxos();
    const state = this.store.getState();
    
    let totalUtxos = 0;
    let availableUtxos = 0;
    let frozenUtxos = 0;
    
    let totalValue = 0n;
    let availableValue = 0n;
    let frozenValue = 0n;
    
    let largest = -1n;
    let smallest = -1n;

    const includeFrozen = opts?.includeFrozen ?? false;

    for (const u of allUtxos) {
      const amt = BigInt(u.amountSompi);
      const isFrozen = !!(state.frozen[u.transactionId] || state.frozen[`${u.transactionId}:${u.outputIndex}`]);

      totalUtxos++;
      totalValue += amt;

      if (isFrozen) {
        frozenUtxos++;
        frozenValue += amt;
      } else {
        availableUtxos++;
        availableValue += amt;
      }

      // Largest/smallest only counts what is included
      if (includeFrozen || !isFrozen) {
        if (largest === -1n || amt > largest) largest = amt;
        if (smallest === -1n || amt < smallest) smallest = amt;
      }
    }

    const countForAvg = includeFrozen ? totalUtxos : availableUtxos;
    const valueForAvg = includeFrozen ? totalValue : availableValue;

    return {
      totalUtxos,
      availableUtxos,
      frozenUtxos,
      totalValue,
      availableValue,
      frozenValue,
      averageValue: countForAvg === 0 ? 0n : valueForAvg / BigInt(countForAvg),
      largest: largest === -1n ? 0n : largest,
      smallest: smallest === -1n ? 0n : smallest,
      includeFrozen
    };
  }

  /**
   * Classify UTXOs into dust and normal based on a threshold.
   * Default threshold: 10 KAS (1_000_000_000 sompi).
   */
  async analyzeDust(opts?: { thresholdSompi?: bigint, includeFrozen?: boolean | undefined }): Promise<DustAnalysis> {
    const threshold = opts?.thresholdSompi ?? 1_000_000_000n;
    const utxos = await this.list({ includeFrozen: opts?.includeFrozen });

    const dustUtxos: Utxo[] = [];
    const normalUtxos: Utxo[] = [];
    let totalDustValue = 0n;

    for (const u of utxos) {
      const amt = BigInt(u.amountSompi);
      if (amt < threshold) {
        dustUtxos.push(u);
        totalDustValue += amt;
      } else {
        normalUtxos.push(u);
      }
    }

    return {
      dustUtxos,
      normalUtxos,
      totalDustValue,
      dustPercentage: utxos.length > 0 ? dustUtxos.length / utxos.length : 0
    };
  }

  /**
   * High-level diagnostic analysis of the wallet's UTXO health.
   */
  async analyze(opts?: UtxoListOpts): Promise<WalletAnalysis> {
    const stats = await this.statistics(opts);
    const dust = await this.analyzeDust(opts);

    const fragmentationScore = dust.dustPercentage; 
    const actions: Recommendation[] = [];
    
    // We base actions on available counts
    const activeUtxoCount = opts?.includeFrozen ? stats.totalUtxos : stats.availableUtxos;

    if (fragmentationScore > 0.5 && activeUtxoCount > 10) {
      actions.push("consolidate");
    } else if (dust.dustUtxos.length > 5) {
      actions.push("mergeDust");
    }
    
    // Simplistic threshold for splitLarge: if there are very few UTXOs but high value
    if (activeUtxoCount < 3 && stats.largest > 10_000_000_000n) {
      actions.push("splitLarge");
    }

    if (actions.length === 0) {
      actions.push("none");
    }

    return {
      utxoCount: activeUtxoCount,
      fragmentationScore,
      dustCount: dust.dustUtxos.length,
      totalValue: opts?.includeFrozen ? stats.totalValue : stats.availableValue,
      recommendedActions: actions
    };
  }

  /**
   * Plan a UTXO management operation without executing it. Only "consolidation" is implemented (see `consolidate`).
   */
  async plan(opts: {
    strategy: "consolidation" | "split" | "sweep";
    includeFrozen?: boolean | undefined;
    /** As in `wallet.consolidate({ to })`: where the consolidated output goes; the wallet itself by default. */
    to?: string | undefined;
    /** As in `wallet.consolidate({ maxUtxos })`: at most this many of the smallest UTXOs (default 70; 84 without a planner). */
    maxUtxos?: number | undefined;
  } & PlanFeeOpts): Promise<ConsolidationPlan> {
    const utxos = await this.list({ includeFrozen: opts.includeFrozen });

    if (opts.strategy === "consolidation" && this.planner) {
      const spend = await this.planner.consolidate({
        utxos,
        ...(opts.to !== undefined ? { to: opts.to } : {}),
        ...(opts.maxUtxos !== undefined ? { maxUtxos: opts.maxUtxos } : {}),
        ...feeOpts(opts)
      });
      return this.planned("consolidation", spend, (n) => `${n} frozen UTXO(s) included: wallet.consolidate() never spends frozen UTXOs.`);
    }

    const myAddress = await this.address();

    if (opts.strategy === "consolidation") {
      // In a real scenario, the CoinSelector would chunk this to respect mass limits.
      // For Phase 1A, we will just select up to 84 (a safe mass limit approximation for Kaspa).
      const MAX_INPUTS = opts.maxUtxos || 84;

      // Sort smallest first to consolidate dust
      const sorted = [...utxos].sort((a, b) => (BigInt(a.amountSompi) < BigInt(b.amountSompi) ? -1 : 1));
      const inputs = sorted.slice(0, MAX_INPUTS);

      const estimatedFee = await this.estimateFee(inputs.length, 1);

      const totalInputValue = inputs.reduce((sum, u) => sum + BigInt(u.amountSompi), 0n);

      const warnings: string[] = [];
      if (inputs.length < 2) {
        warnings.push("Not enough UTXOs to consolidate.");
      }
      if (totalInputValue <= estimatedFee) {
        warnings.push("Consolidation fee exceeds the value of the selected UTXOs.");
      }

      // If we spent these 84 UTXOs individually in the future, we would pay for 1 input each time.
      // 84 txs with 1 input vs 1 tx with 84 inputs.
      // This is a naive calculation for "estimated savings".
      const individualFee = await this.estimateFee(1, 2);
      const estimatedSavings = (individualFee * BigInt(inputs.length)) - estimatedFee;

      return {
        strategy: opts.strategy,
        inputs,
        outputs: [{ address: opts.to || myAddress, amount: totalInputValue - estimatedFee }],
        estimatedFee,
        estimatedSavings: estimatedSavings > 0n ? estimatedSavings : 0n,
        warnings
      };
    }

    throw new Error(`Strategy '${opts.strategy}' not fully implemented yet.`);
  }

  /**
   * Previews a consolidation. Nothing is signed, sent or recorded.
   *
   * On a WalletToolkit (`wallet.utxos.consolidate`) it is the plan `wallet.consolidate({ to, maxUtxos, feeRate, priority })`
   * would sign now (UTXO-PLANS-REAL-FEE): the same selection (the smallest spendable UTXOs first, at most `maxUtxos`,
   * default 70, what one standard transaction holds), the same planner (the kaspa-wasm Generator), fee rate (`feeRate`, else the node's estimate for
   * `priority`) and refusals: NO_SPENDABLE_UTXOS, CONSOLIDATION_NOT_REQUIRED (one UTXO to the address that holds it),
   * INSUFFICIENT_FUNDS_UPSTREAM, OUTPUT_BELOW_STANDARD_AMOUNT, CONSOLIDATION_IMMATURE_ONLY, MULTI_TRANSACTION_PLAN_REQUIRED
   * (more inputs than one standard transaction holds: pass a smaller `maxUtxos`), FEE_EXCEEDS_MAX (the wallet's fee limit)
   * and the declared-network checks. Immature coinbase outputs are left out, said in `warnings`.
   *
   * A `WalletUtxoApi` built without a planner prices it with the estimate it was given (at most 84 inputs by default) and
   * ignores `feeRate` and `priority`.
   */
  async consolidate(opts?: {
    includeFrozen?: boolean | undefined;
    to?: string | undefined;
    maxUtxos?: number | undefined;
  } & PlanFeeOpts): Promise<ConsolidationPlan> {
    return this.plan({ ...opts, strategy: "consolidation" });
  }

  private _assertNotFrozen(utxoId: string, includeFrozen?: boolean) {
    if (!includeFrozen && this.store.getState().frozen[utxoId]) {
      throw new Error(`UTXO ${utxoId} is frozen and cannot be planned for execution`);
    }
  }

  /**
   * Plans the splitting of a specific large UTXO.
   * Supports symmetric splits (intoCount) OR asymmetric splits (outputs).
   *
   * On a WalletToolkit (UTXO-PLANS-REAL-FEE) the named UTXO alone is planned by the wallet's payment planner (the
   * kaspa-wasm Generator) at the wallet's fee rate (`feeRate`, else the node's estimate for `priority`): with `outputs`,
   * those amounts to the wallet and the change back to it (dust change becomes fee, as the Generator does); with
   * `intoCount`, the UTXO's value less the fee in that many parts, the last one being the change (it carries the
   * remainder of the division). Refusals: INSUFFICIENT_FUNDS_UPSTREAM, OUTPUT_BELOW_STANDARD_AMOUNT and
   * CHANGE_BELOW_STANDARD_OUTPUT (an output too small for a standard transaction), NO_SPENDABLE_UTXOS (a coinbase output
   * not provably mature yet), COVENANT_UTXO_NOT_PAYMENT_INPUT, FEE_EXCEEDS_MAX (the wallet's fee limit) and the
   * declared-network checks. A `WalletUtxoApi` built without a planner prices it with its estimate.
   */
  async splitPlan(opts: {
    utxoId: string;
    intoCount?: number;
    outputs?: { amountSompi: bigint }[];
    includeFrozen?: boolean | undefined;
  } & PlanFeeOpts): Promise<SplitPlan> {
    this._assertNotFrozen(opts.utxoId, opts.includeFrozen);
    const utxos = await this.list({ includeFrozen: opts.includeFrozen });
    const targetUtxo = utxos.find(u => u.transactionId === opts.utxoId || `${u.transactionId}:${u.outputIndex}` === opts.utxoId);

    if (!targetUtxo) {
      throw new Error(`UTXO ${opts.utxoId} not found in wallet.`);
    }

    if (this.planner) {
      // the shapes the estimator path refuses, refused the same way before anything is planned
      if (opts.intoCount !== undefined && opts.outputs === undefined) {
        if (opts.intoCount < 2) throw new Error("splitPlan requires intoCount >= 2.");
        if (!Number.isSafeInteger(opts.intoCount)) throw new Error("splitPlan requires a whole number for intoCount.");
      } else if (opts.outputs !== undefined && opts.intoCount === undefined) {
        if (opts.outputs.length < 2) throw new Error("splitPlan requires outputs.length >= 2.");
        if (opts.outputs.some((o) => typeof o.amountSompi !== "bigint" || o.amountSompi <= 0n)) {
          throw new Error("splitPlan requires every output amount to be a positive bigint (sompi).");
        }
      } else {
        throw new Error("splitPlan requires exactly one of 'intoCount' or 'outputs' to be defined.");
      }
      const spend = await this.planner.split({
        utxo: targetUtxo,
        ...(opts.intoCount !== undefined ? { intoCount: opts.intoCount } : { outputs: opts.outputs!.map((o) => o.amountSompi) }),
        ...feeOpts(opts)
      });
      return this.planned("split", spend, (n) => `${n} frozen UTXO(s) included (includeFrozen).`);
    }

    const myAddress = await this.address();
    const warnings: string[] = [];
    const planOutputs: { address: string, amount: bigint }[] = [];
    
    const targetAmount = BigInt(targetUtxo.amountSompi);
    let outputCount = 0;

    if (opts.intoCount !== undefined && opts.outputs === undefined) {
      outputCount = opts.intoCount;
      if (outputCount < 2) throw new Error("splitPlan requires intoCount >= 2.");
      
      const estimatedFee = await this.estimateFee(1, outputCount);
      const remainingAmount = targetAmount - estimatedFee;
      
      if (remainingAmount <= 0n) {
        throw new Error("Target UTXO does not have enough funds to cover the split and fees.");
      }

      const chunkAmount = remainingAmount / BigInt(outputCount);
      for (let i = 0; i < outputCount; i++) {
        planOutputs.push({ address: myAddress, amount: chunkAmount });
      }
    } else if (opts.outputs !== undefined && opts.intoCount === undefined) {
      outputCount = opts.outputs.length;
      if (outputCount < 2) throw new Error("splitPlan requires outputs.length >= 2.");
      
      const estimatedFee = await this.estimateFee(1, outputCount + 1); // +1 for change
      let sumOutputs = 0n;

      for (const out of opts.outputs) {
        sumOutputs += out.amountSompi;
        planOutputs.push({ address: myAddress, amount: out.amountSompi });
      }

      const changeAmount = targetAmount - sumOutputs - estimatedFee;
      if (changeAmount < 0n) {
        throw new Error("Target UTXO does not have enough funds to cover the requested outputs and fees.");
      }
      
      if (changeAmount > 0n) {
        // Add change output
        planOutputs.push({ address: myAddress, amount: changeAmount });
      }
    } else {
      throw new Error("splitPlan requires exactly one of 'intoCount' or 'outputs' to be defined.");
    }

    const estimatedFee = await this.estimateFee(1, planOutputs.length);
    
    return {
      strategy: "split",
      inputs: [targetUtxo],
      outputs: planOutputs,
      estimatedFee,
      estimatedSavings: 0n,
      warnings
    };
  }

  /**
   * Plans the explicit merging of specific UTXOs.
   *
   * On a WalletToolkit (UTXO-PLANS-REAL-FEE) it is a consolidation of exactly these UTXOs into one output to the wallet,
   * planned as `wallet.consolidate()` plans one (the kaspa-wasm Generator) at the wallet's fee rate (`feeRate`, else the
   * node's estimate for `priority`), with the same refusals and the wallet's fee limit. An immature coinbase among them is
   * left out, said in `warnings`. A `WalletUtxoApi` built without a planner prices it with its estimate.
   */
  async mergePlan(opts: {
    utxoIds: string[];
    includeFrozen?: boolean | undefined;
  } & PlanFeeOpts): Promise<MergePlan> {
    for (const id of opts.utxoIds) {
      this._assertNotFrozen(id, opts.includeFrozen);
    }
    const utxos = await this.list({ includeFrozen: opts.includeFrozen });
    const inputs: Utxo[] = [];
    const named = new Set<string>();

    for (const id of opts.utxoIds) {
      const u = utxos.find(utxo => utxo.transactionId === id || `${utxo.transactionId}:${utxo.outputIndex}` === id);
      if (!u) {
        throw new Error(`UTXO ${id} not found in wallet.`);
      }
      // UTXO-PLANS-REAL-FEE: one UTXO named twice (by id and by id:index) was counted twice
      const key = `${u.transactionId}:${u.outputIndex}`;
      if (named.has(key)) {
        throw new Error(`UTXO ${key} is named more than once.`);
      }
      named.add(key);
      inputs.push(u);
    }

    if (inputs.length < 2) {
      throw new Error("mergePlan requires at least 2 UTXOs to merge.");
    }

    if (this.planner) {
      const spend = await this.planner.merge({ utxos: inputs, ...feeOpts(opts) });
      return this.planned("merge", spend, (n) => `${n} frozen UTXO(s) included (includeFrozen).`);
    }

    const estimatedFee = await this.estimateFee(inputs.length, 1);
    const totalInputValue = inputs.reduce((sum, u) => sum + BigInt(u.amountSompi), 0n);
    const myAddress = await this.address();

    const warnings: string[] = [];
    if (totalInputValue <= estimatedFee) {
      warnings.push("Merge fee exceeds the value of the selected UTXOs.");
    }

    const individualFee = await this.estimateFee(1, 2);
    const estimatedSavings = (individualFee * BigInt(inputs.length)) - estimatedFee;

    return {
      strategy: "merge",
      inputs,
      outputs: [{ address: myAddress, amount: totalInputValue > estimatedFee ? totalInputValue - estimatedFee : 0n }],
      estimatedFee,
      estimatedSavings: estimatedSavings > 0n ? estimatedSavings : 0n,
      warnings
    };
  }

  /**
   * Previews sweeping the whole wallet to `destinationAddress`. Nothing is signed, sent or recorded.
   *
   * On a WalletToolkit (`wallet.utxos.sweepPlan`) it is the plan `wallet.sweep({ to, feeRate, priority })` would sign now
   * (SWEEPPLAN-REAL-FEE): the same planner (the kaspa-wasm Generator), the same fee rate (`feeRate`, else the node's
   * estimate for `priority`, "normal" by default, never below the relay minimum), the same inputs (immature coinbase
   * outputs left out, said in `warnings`) and the same refusals: NO_SPENDABLE_UTXOS, INSUFFICIENT_FUNDS_UPSTREAM,
   * OUTPUT_BELOW_STANDARD_AMOUNT, CONSOLIDATION_NOT_REQUIRED, CONSOLIDATION_IMMATURE_ONLY, FEE_EXCEEDS_MAX (the wallet's
   * fee limit) and the declared-network checks. The fee comes out of what is sent: 203,600 sompi for one Schnorr P2PK
   * UTXO at the relay minimum. `feeRate` in the result is the rate it was planned at. Frozen UTXOs are left out, as
   * `sweep()` leaves them out; `includeFrozen` previews them too, with a warning (`sweep()` never spends them).
   *
   * A `WalletUtxoApi` built without a planner prices it with the estimate it was given, like its other plans, and
   * ignores `feeRate` and `priority`.
   */
  async sweepPlan(opts: {
    destinationAddress: string;
    includeFrozen?: boolean | undefined;
  } & PlanFeeOpts): Promise<SweepPlan> {
    const utxos = await this.list({ includeFrozen: opts.includeFrozen });

    if (this.planner) {
      const spend = await this.planner.sweep({ utxos, destinationAddress: opts.destinationAddress, ...feeOpts(opts) });
      return this.planned("sweep", spend, (n) => `${n} frozen UTXO(s) included: wallet.sweep() never spends frozen UTXOs.`);
    }

    if (utxos.length === 0) {
      throw new Error("Cannot sweep an empty wallet.");
    }

    const estimatedFee = await this.estimateFee(utxos.length, 1);
    const totalInputValue = utxos.reduce((sum, u) => sum + BigInt(u.amountSompi), 0n);
    const warnings: string[] = [];

    if (totalInputValue <= estimatedFee) {
      warnings.push("Sweep fee exceeds the entire wallet balance.");
    }

    return {
      strategy: "sweep",
      inputs: utxos,
      outputs: [{ address: opts.destinationAddress, amount: totalInputValue > estimatedFee ? totalInputValue - estimatedFee : 0n }],
      estimatedFee,
      estimatedSavings: 0n,
      warnings
    };
  }

  // --- Coin Control Persistence ---

  async controlState(): Promise<UtxoControlState> {
    return this.store.getState();
  }

  async freeze(utxoId: string, reason?: string): Promise<void> {
    this.store.freeze(utxoId, reason);
  }

  async unfreeze(utxoId: string): Promise<void> {
    this.store.unfreeze(utxoId);
  }

  public labels = {
    set: async (utxoId: string, label: string): Promise<void> => {
      this.store.setLabel(utxoId, label);
    },
    get: async (utxoId: string): Promise<string | undefined> => {
      return this.store.getLabel(utxoId);
    }
  };

  public notes = {
    set: async (utxoId: string, note: string): Promise<void> => {
      this.store.setNote(utxoId, note);
    },
    get: async (utxoId: string): Promise<string | undefined> => {
      return this.store.getNote(utxoId);
    }
  };
}
