import { transactionId as computeTransactionId } from "../crypto/tx-hashing.js";
import { validateTransactionScripts, utxoScriptPublicKey } from "../ledger/script-engine.js";
import { UtxoLedger } from "../ledger/utxo-ledger.js";
import {
  minimumRelayFee,
  nonContextualMasses,
  storageCellsOf,
  DEFAULT_MINIMUM_RELAY_FEERATE,
  MAXIMUM_BLOCK_MASS
} from "../mass.js";
import { V1_MASS_PARAMS, v1StorageMass } from "@hardkas/tx-builder";
import { CONSENSUS_BPS, CONSENSUS_GAS_PER_LANE_LIMIT, CONSENSUS_LANES_PER_BLOCK_LIMIT } from "../params.js";
import { scriptClass, p2shSigScanner, MAX_SCRIPT_PUBLIC_KEY_VERSION, MAX_STANDARD_P2SH_SIG_OPS } from "./standard.js";
import { Frontier, feerateKey, compareKeys, type FeerateEstimations } from "./feerate.js";
import type { SeqCommitAccessor } from "../script/vm.js";
import type { KaspaRpcTransaction, MempoolTransaction, SimulatorUtxo } from "../types.js";

/*
 * The simulator's mempool, ported from rusty-kaspa v2.1.0 mining/src/mempool (and the consensus checks it calls), in the
 * node's order (validate_and_insert_transaction.rs, manager.rs `validate_and_insert_mutable_transaction`):
 *
 *  pre-validation   coinbase (RejectCoinbase) → accepted cache (RejectAlreadyAccepted) → pool duplicate
 *                   (RejectDuplicate) → non-contextual masses → limits in isolation (RejectGas / RejectComputeMass /
 *                   RejectTransientMass, check_transaction_limits.rs) → standard outputs (check_transaction_standard.rs:
 *                   script public key version and class) → replace-by-fee constraint (replace_by_fee.rs) → entries of
 *                   mempool parents (UNACCEPTED_DAA_SCORE)
 *  consensus        isolation, header context and UTXO context (script-engine.ts); a missing input is the orphan path;
 *                   the RBF feerate threshold is checked between the sequence locks and the scripts
 *  post-validation  orphan pool (RejectDisallowedOrphan unless allowed; orphan_pool.rs duplicate, mass, double spend,
 *                   500-orphan limit) → storage mass limit (RejectStorageMass) → standard inputs (class, P2SH sig ops ≤ 15)
 *                   and minimum relay fee (RejectInsufficientComputeFee / TransientFee) → replace by fee (removal of the
 *                   replaced transaction with its redeemers) → insertion → unorphaning of the orphans it completes.
 *
 * Every rejection carries the node's error text (`error`, what follows `Rejected transaction <id>: `) and the upstream
 * variant name (`code`). Verified against rusty-kaspad v2.1.0 (test/mempool-rules.simnet.test.ts, hermetic twin
 * mempool-rules-node-fixture.test.ts).
 *
 * Not reproduced (documented in the README): the node's random weighted selection of block-template transactions when
 * the ready set exceeds one block's mass (the simulator then fills greedily by feerate); mempool size eviction (a
 * million transactions / 1 GB); expiry of low-priority (P2P) transactions — every simulator transaction is an RPC one,
 * which the node never expires; the wall-clock half of the accepted-transaction cache scan.
 */

/** Minimum relay feerate in sompi per gram (config.rs DEFAULT_MINIMUM_RELAY_TRANSACTION_FEE = 100 000 sompi per kg). */
export const DEFAULT_MIN_FEE_RATE = DEFAULT_MINIMUM_RELAY_FEERATE;
export const DEFAULT_MAX_BLOCK_MASS = MAXIMUM_BLOCK_MASS;

/** consensus/core/src/constants.rs UNACCEPTED_DAA_SCORE: the DAA score of a mempool parent's output. */
export const UNACCEPTED_DAA_SCORE = 2n ** 64n - 1n;

/** config.rs DEFAULT_MAXIMUM_ORPHAN_TRANSACTION_COUNT / _NORMALIZED_MASS. */
export const MAXIMUM_ORPHAN_TRANSACTION_COUNT = 500;
export const MAXIMUM_ORPHAN_TRANSACTION_NORMALIZED_MASS = 500_000n;
/** config.rs: accepted transactions are forgotten 120 s (in DAA scores) after their block; scanned every 10 s. */
export const ACCEPTED_TRANSACTION_EXPIRE_INTERVAL_DAA = 120n * CONSENSUS_BPS;
export const ACCEPTED_TRANSACTION_EXPIRE_SCAN_INTERVAL_DAA = 10n * CONSENSUS_BPS;
/** feerate estimation: the network's blocks per second and the normalized block mass (compute limit). */
const TARGET_TIME_PER_BLOCK_SECONDS = 1 / Number(CONSENSUS_BPS);

export { computeTransactionId };

/** Compute mass of a transaction (non-contextual, tx-builder's node-rule mass). */
export function estimateTxMass(tx: KaspaRpcTransaction): bigint {
  return nonContextualMasses(tx).computeMass;
}

export type RbfPolicy = "forbidden" | "allowed" | "mandatory";
export type OrphanPolicy = "forbidden" | "allowed";

export type Rejection = { ok: false; error: string; code: string };
export type Acceptance = {
  ok: true;
  transactionId: string;
  feeSompi: bigint;
  mass: bigint;
  storageMass: bigint;
  /** true when the transaction went to the orphan pool. */
  orphan: boolean;
  /** The transaction replace-by-fee removed (submitTransactionReplacement). */
  removed?: { transactionId: string; transaction: KaspaRpcTransaction };
  /** Orphans this transaction completed, now in the pool. */
  unorphaned: string[];
};

export interface ValidationEnv {
  readonly ledger: UtxoLedger;
  readonly virtualDaaScore: bigint;
  readonly pastMedianTimeMs?: bigint;
  /** OpChainblockSeqCommit's accessor from the sink (processor.rs validate_mempool_transaction: the virtual's selected parent). */
  readonly seqCommit?: SeqCommitAccessor;
}

export interface SubmitOptions {
  readonly orphan?: OrphanPolicy;
  readonly rbf?: RbfPolicy;
}

interface PoolEntry extends MempoolTransaction {
  readonly computeMass: bigint;
  readonly transientMass: bigint;
  readonly storageMass: bigint;
  readonly entries: ReadonlyArray<SimulatorUtxo>;
  parents: Set<string>;
}

interface OrphanEntry {
  readonly transactionId: string;
  readonly transaction: KaspaRpcTransaction;
  readonly computeMass: bigint;
  readonly transientMass: bigint;
  readonly addedAtDaaScore: bigint;
  readonly entries: Array<SimulatorUtxo | undefined>;
}

class MempoolRuleError extends Error {
  constructor(readonly code: string, readonly nodeMessage: string) {
    super(nodeMessage);
  }
}

const outpointKey = (txId: string, index: number) => UtxoLedger.outpointKey(txId, index);
const outpointText = (key: string) => {
  const [txid, index] = key.split(":");
  return `(${txid}, ${index})`;
};
const isCoinbaseTx = (tx: KaspaRpcTransaction) => {
  const s = String(tx.subnetworkId ?? "").toLowerCase();
  return s.length === 40 && s.startsWith("01") && /^0*$/.test(s.slice(2));
};

/** A transaction's gas as a u64; 0 when the field is absent or not an integer (isolation then refuses the transaction). */
function gasOf(tx: KaspaRpcTransaction): bigint {
  try {
    const gas = BigInt(tx.gas ?? 0);
    return gas < 0n ? 0n : gas;
  } catch {
    return 0n;
  }
}

/**
 * frontier/selectors.rs `LaneSelectionState::try_select`: the lanes (subnetwork ids) a block template has occupied and
 * the gas of each. A transaction is taken when its lane is occupied and has gas left for it, or when its lane is new,
 * a lane is free and its gas fits one lane.
 */
class LaneSelectionState {
  private readonly occupied = new Map<string, bigint>();

  public trySelect(lane: string, gas: bigint): boolean {
    const used = this.occupied.get(lane);
    if (used !== undefined) {
      if (used + gas > CONSENSUS_GAS_PER_LANE_LIMIT) return false;
      this.occupied.set(lane, used + gas);
      return true;
    }
    if (this.occupied.size >= CONSENSUS_LANES_PER_BLOCK_LIMIT || gas > CONSENSUS_GAS_PER_LANE_LIMIT) return false;
    this.occupied.set(lane, gas);
    return true;
  }
}

/** mass/mod.rs normalized transient mass (cofactor = compute limit / transient limit, rounded up). */
function normalizedTransient(transientMass: bigint): bigint {
  const { compute, transient } = V1_MASS_PARAMS.blockLimits;
  return (transientMass * compute + transient - 1n) / transient;
}
/** Mass::normalized_max (storage limit = compute limit, so storage is its own normalization). */
function normalizedMax(computeMass: bigint, transientMass: bigint, storageMass: bigint): bigint {
  let m = computeMass;
  const t = normalizedTransient(transientMass);
  if (t > m) m = t;
  const { compute, storage } = V1_MASS_PARAMS.blockLimits;
  const s = (storageMass * compute + storage - 1n) / storage;
  return s > m ? s : m;
}

export class Mempool {
  private transactions = new Map<string, PoolEntry>();
  /** mempool UTXO set `outpoint_owner_id`: outpoint → the pool transaction spending it. */
  private spentOutpoints = new Map<string, string>();
  private orphans = new Map<string, OrphanEntry>();
  private orphanOutpoints = new Map<string, string>();
  /** accepted_transactions.rs: id → DAA score of the block that contained it. */
  private accepted = new Map<string, bigint>();
  private lastAcceptedScanDaa = 0n;
  private frontier = new Frontier(TARGET_TIME_PER_BLOCK_SECONDS);

  /**
   * @param minFeeRate minimum relay feerate, sompi per gram (default: the node's 100).
   * @param options.unsafeRpc like kaspad's `--unsaferpc`: only then does `allowOrphan` reach the orphan pool
   *   (rpc/service submit_transaction_call); otherwise an orphan is RejectDisallowedOrphan, as on a default node.
   */
  constructor(
    private readonly minFeeRate: bigint = DEFAULT_MIN_FEE_RATE,
    private readonly options: { readonly unsafeRpc?: boolean } = {}
  ) {}

  public getMinimumFeeRate(): bigint {
    return this.minFeeRate;
  }

  public isUnsafeRpc(): boolean {
    return Boolean(this.options.unsafeRpc);
  }

  // ── queries ─────────────────────────────────────────────────────────────────────────────────────────────────────

  public getTransaction(txId: string): MempoolTransaction | undefined {
    return this.transactions.get(txId.toLowerCase());
  }

  public hasTransaction(txId: string): boolean {
    return this.transactions.has(txId.toLowerCase());
  }

  public getAllTransactions(): MempoolTransaction[] {
    return Array.from(this.transactions.values());
  }

  public getOrphan(txId: string): { transactionId: string; transaction: KaspaRpcTransaction; addedAtDaaScore: bigint } | undefined {
    return this.orphans.get(txId.toLowerCase());
  }

  public getAllOrphans(): Array<{ transactionId: string; transaction: KaspaRpcTransaction; addedAtDaaScore: bigint }> {
    return Array.from(this.orphans.values());
  }

  public hasAcceptedTransaction(txId: string): boolean {
    return this.accepted.has(txId.toLowerCase());
  }

  public isOutpointSpent(key: string): boolean {
    return this.spentOutpoints.has(key.toLowerCase());
  }

  /** The output of a pool transaction as a child spending it sees it (UNACCEPTED_DAA_SCORE). */
  private poolOutput(txId: string, index: number): SimulatorUtxo | undefined {
    const parent = this.transactions.get(txId.toLowerCase());
    const out = parent?.transaction.outputs[index];
    if (!parent || !out) return undefined;
    return {
      transactionId: parent.transactionId,
      index,
      address: (out as any).address ?? "",
      amountSompi: BigInt(out.amount),
      scriptPublicKey: out.scriptPublicKey.scriptPublicKey,
      blockDaaScore: UNACCEPTED_DAA_SCORE,
      isCoinbase: false,
      scriptPublicKeyVersion: Number(out.scriptPublicKey.version ?? 0),
      ...(out.covenant ? { covenant: out.covenant, covenantId: String(out.covenant.covenantId).toLowerCase() } : {})
    };
  }

  // ── submission ──────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Validates and inserts a transaction as an RPC submission (high priority). Defaults: orphans forbidden, RBF
   * forbidden (submitTransaction); submitTransactionReplacement is `{ rbf: "mandatory", orphan: "forbidden" }`.
   * `allowOrphan` reaches the orphan pool only on an unsafe-RPC mempool, as on the node.
   */
  public submitTransaction(
    tx: KaspaRpcTransaction,
    ledger: UtxoLedger,
    currentDaaScore: bigint,
    context: { readonly pastMedianTimeMs?: bigint; readonly seqCommit?: SeqCommitAccessor } = {},
    opts: SubmitOptions = {}
  ): Acceptance | Rejection {
    const env: ValidationEnv = {
      ledger,
      virtualDaaScore: currentDaaScore,
      ...(context.pastMedianTimeMs !== undefined ? { pastMedianTimeMs: context.pastMedianTimeMs } : {}),
      ...(context.seqCommit ? { seqCommit: context.seqCommit } : {})
    };
    const orphanPolicy: OrphanPolicy = opts.orphan === "allowed" && this.options.unsafeRpc ? "allowed" : "forbidden";
    try {
      const accepted = this.validateAndInsert(tx, env, orphanPolicy, opts.rbf ?? "forbidden");
      if (!accepted.orphan) accepted.unorphaned.push(...this.insertUnorphaned(this.unorphanAfter(accepted.transactionId, tx), env));
      return accepted;
    } catch (e) {
      if (e instanceof MempoolRuleError) return { ok: false, error: e.nodeMessage, code: e.code };
      return { ok: false, error: String((e as any)?.message ?? e), code: String((e as any)?.code ?? "RejectInvalid") };
    }
  }

  /**
   * The node's validation and insertion. `unorphaned` carries an orphan's entries: such a transaction skips the
   * pre-validation (manager.rs `validate_and_insert_unorphaned_transactions` goes straight to consensus and
   * post-validation) and keeps the entries it already holds (consensus prefers a previously populated entry).
   */
  private validateAndInsert(
    tx: KaspaRpcTransaction,
    env: ValidationEnv,
    orphanPolicy: OrphanPolicy,
    rbf: RbfPolicy,
    unorphaned?: ReadonlyArray<SimulatorUtxo | undefined>
  ): Acceptance {
    // ── pre_validate_and_populate_transaction ──
    let txId: string;
    try {
      txId = computeTransactionId(tx);
    } catch (e: any) {
      throw new MempoolRuleError(String(e?.code ?? "RejectTransactionIdUnavailable"), String(e?.message ?? e));
    }
    if (!unorphaned && isCoinbaseTx(tx)) throw new MempoolRuleError("RejectCoinbase", `coinbase transaction ${txId} cannot be added to the mempool`);
    if (!unorphaned) this.validateUnacceptance(txId);
    if (!unorphaned && this.transactions.has(txId)) throw new MempoolRuleError("RejectDuplicate", `transaction ${txId} is already in the mempool`);

    let nc: { computeMass: bigint; transientMass: bigint };
    try {
      nc = nonContextualMasses(tx);
    } catch (e: any) {
      throw new MempoolRuleError("RejectTxRule", String(e?.message ?? e));
    }
    // consensus `validate_transaction_for_non_contextual_masses` runs inside the mass calculation
    const isolation = validateTransactionScripts(tx, [], env.virtualDaaScore, { skipFinality: true, skipScripts: true });
    if (!unorphaned && !isolation.valid && isolation.code !== "TX_MISSING_OUTPOINTS" && ["TX_TOO_MANY_INPUTS", "TX_TOO_MANY_OUTPUTS", "TX_SIGOP_COUNT_IN_V1", "TX_COMPUTE_BUDGET_IN_V0"].includes(String(isolation.code))) {
      throw new MempoolRuleError("RejectTxRule", isolation.nodeMessage ?? String(isolation.error));
    }
    // check_transaction_limits.rs validate_transaction_limits_in_isolation: gas first, then compute and transient mass
    const limits = V1_MASS_PARAMS.blockLimits;
    const gas = gasOf(tx);
    if (!unorphaned && gas > CONSENSUS_GAS_PER_LANE_LIMIT) {
      throw new MempoolRuleError("RejectGas", `transaction gas of ${gas} is larger than max allowed per-lane gas of ${CONSENSUS_GAS_PER_LANE_LIMIT}`);
    }
    if (!unorphaned && nc.computeMass > limits.compute) {
      throw new MempoolRuleError("RejectComputeMass", `transaction compute mass of ${nc.computeMass} is larger than max allowed size of ${limits.compute}`);
    }
    if (!unorphaned && nc.transientMass > limits.transient) {
      throw new MempoolRuleError("RejectTransientMass", `transaction transient (storage) mass of ${nc.transientMass} is larger than max allowed size of ${limits.transient}`);
    }
    if (!unorphaned) this.checkStandardInIsolation(tx, txId);
    const feerateThreshold = unorphaned ? undefined : this.replaceByFeeConstraint(tx, txId, rbf);

    // populate_mempool_entries (pool parents, UNACCEPTED_DAA_SCORE), then consensus
    // populate_mempool_transaction_in_utxo_context (only the entries still empty, from the UTXO set)
    const entries: Array<SimulatorUtxo | undefined> = unorphaned
      ? [...unorphaned]
      : tx.inputs.map((inp) => this.poolOutput(inp.previousOutpoint.transactionId, inp.previousOutpoint.index));
    let missing = false;
    tx.inputs.forEach((inp, i) => {
      if (entries[i]) return;
      const u = env.ledger.getUtxo(inp.previousOutpoint.transactionId, inp.previousOutpoint.index);
      if (u) entries[i] = u;
      else missing = true;
    });

    // ── consensus validate_mempool_transaction: isolation, header context, then UTXO context ──
    if (missing) {
      const pre = validateTransactionScripts(tx, [], env.virtualDaaScore, env.pastMedianTimeMs !== undefined ? { pastMedianTimeMs: env.pastMedianTimeMs } : {});
      if (!pre.valid && pre.code !== "TX_MISSING_OUTPOINTS") throw new MempoolRuleError(this.txRuleCode(pre.code), pre.nodeMessage ?? String(pre.error));
      return this.orphanPath(tx, txId, nc, entries, env, orphanPolicy, rbf);
    }
    const spent = entries as SimulatorUtxo[];
    let storageMass: bigint | undefined;
    try {
      const cells = storageCellsOf(tx, spent);
      storageMass = v1StorageMass(cells.inputs, cells.outputs);
    } catch {
      storageMass = undefined;
    }
    if (storageMass === undefined) {
      // still run isolation / header checks first, as the node does
      const pre = validateTransactionScripts(tx, [], env.virtualDaaScore, env.pastMedianTimeMs !== undefined ? { pastMedianTimeMs: env.pastMedianTimeMs } : {});
      if (!pre.valid && pre.code !== "TX_MISSING_OUTPOINTS") throw new MempoolRuleError(this.txRuleCode(pre.code), pre.nodeMessage ?? String(pre.error));
      throw new MempoolRuleError("RejectTxRule", "contextual mass (including storage mass) is incomputable");
    }
    const contextualMax = normalizedMax(nc.computeMass, nc.transientMass, storageMass);
    const result = validateTransactionScripts(tx, spent, env.virtualDaaScore, {
      ...(env.pastMedianTimeMs !== undefined ? { pastMedianTimeMs: env.pastMedianTimeMs } : {}),
      coinbaseMaturity: env.ledger.getCoinbaseMaturity(),
      ...(env.seqCommit ? { seqCommit: env.seqCommit } : {}),
      ...(feerateThreshold !== undefined ? { feerateThreshold: { contextualMass: contextualMax, threshold: feerateThreshold } } : {})
    });
    if (!result.valid) {
      if (result.code === "TX_IMMATURE_COINBASE_SPEND") {
        throw new MempoolRuleError("RejectImmatureSpend", `one of the transaction inputs spends an immature UTXO: ${result.nodeMessage}`);
      }
      throw new MempoolRuleError(this.txRuleCode(result.code), result.nodeMessage ?? String(result.error));
    }
    const fee = result.feeSompi;

    // ── post_validate_and_insert_transaction ──
    this.validateUnacceptance(txId);
    if (storageMass > limits.storage) {
      throw new MempoolRuleError("RejectStorageMass", `transaction storage mass of ${storageMass} is larger than max allowed size of ${limits.storage}`);
    }
    this.checkStandardInContext(tx, txId, spent, nc, fee);
    const removed = this.executeReplaceByFee(tx, txId, rbf, fee, contextualMax);

    const parents = new Set<string>();
    for (const inp of tx.inputs) {
      const p = inp.previousOutpoint.transactionId.toLowerCase();
      if (this.transactions.has(p)) parents.add(p);
    }
    const committedTx: KaspaRpcTransaction = { ...tx, mass: storageMass };
    const entry: PoolEntry = {
      transactionId: txId,
      transaction: committedTx,
      mass: contextualMax,
      feeSompi: fee,
      feeRate: Number(fee) / Number(contextualMax === 0n ? 1n : contextualMax),
      addedAtDaaScore: env.virtualDaaScore,
      spentOutpoints: tx.inputs.map((i) => outpointKey(i.previousOutpoint.transactionId, i.previousOutpoint.index)),
      computeMass: nc.computeMass,
      transientMass: nc.transientMass,
      storageMass,
      entries: spent,
      parents
    };
    this.addToPool(entry);
    return {
      ok: true,
      transactionId: txId,
      feeSompi: fee,
      mass: contextualMax,
      storageMass,
      orphan: false,
      ...(removed ? { removed } : {}),
      unorphaned: []
    };
  }

  /** The upstream variant a consensus (TxRuleError) failure surfaces as: RejectTxRule, transparent. */
  private txRuleCode(code: string | undefined): string {
    return code === "TX_MISSING_OUTPOINTS" ? "RejectMissingOutpoint" : "RejectTxRule";
  }

  private validateUnacceptance(txId: string): void {
    if (this.accepted.has(txId)) throw new MempoolRuleError("RejectAlreadyAccepted", `transaction ${txId} was already accepted by the consensus`);
  }

  /** check_transaction_standard.rs `check_transaction_standard_in_isolation`. */
  private checkStandardInIsolation(tx: KaspaRpcTransaction, txId: string): void {
    tx.outputs.forEach((out, i) => {
      const version = Number(out.scriptPublicKey.version ?? 0);
      if (version > MAX_SCRIPT_PUBLIC_KEY_VERSION) {
        throw new MempoolRuleError("RejectNonStandard", `transaction ${txId} is not standard: transaction output #${i}: the version of the scriptPublicKey is higher than the known version`);
      }
      if (scriptClass(version, out.scriptPublicKey.scriptPublicKey) === "NonStandard") {
        throw new MempoolRuleError("RejectNonStandard", `transaction ${txId} is not standard: transaction output #${i}: non-standard script form`);
      }
    });
  }

  /** check_transaction_standard.rs `check_transaction_standard_in_context`. */
  private checkStandardInContext(
    tx: KaspaRpcTransaction,
    txId: string,
    spent: ReadonlyArray<SimulatorUtxo>,
    nc: { computeMass: bigint; transientMass: bigint },
    fee: bigint
  ): void {
    tx.inputs.forEach((inp, i) => {
      const spk = utxoScriptPublicKey(spent[i]!);
      const cls = scriptClass(spk.version, spk.script);
      if (cls === "NonStandard") {
        throw new MempoolRuleError("RejectNonStandard", `transaction ${txId} is not standard: transaction input ${i}: non-standard script form`);
      }
      if (cls === "ScriptHash") {
        const n = p2shSigScanner(inp.signatureScript ?? "", spk.version, spk.script);
        if (n > MAX_STANDARD_P2SH_SIG_OPS) {
          throw new MempoolRuleError(
            "RejectNonStandard",
            `transaction ${txId} is not standard: transaction input #${i} has ${n} signature operations which is more than the allowed max amount of ${MAX_STANDARD_P2SH_SIG_OPS}`
          );
        }
      }
    });
    const nt = normalizedTransient(nc.transientMass);
    const feeMass = nc.computeMass > nt ? nc.computeMass : nt;
    const minimumFee = minimumRelayFee(feeMass, this.minFeeRate);
    if (fee < minimumFee) {
      throw nc.computeMass >= nt
        ? new MempoolRuleError("RejectNonStandard", `transaction ${txId} is not standard: transaction has ${fee} fees which is under the required amount of ${minimumFee} for compute mass ${nc.computeMass}`)
        : new MempoolRuleError(
            "RejectNonStandard",
            `transaction ${txId} is not standard: transaction has ${fee} fees which is under the required amount of ${minimumFee} for normalized transient mass ${nt} (proportional to transaction byte size)`
          );
    }
  }

  // ── replace by fee (replace_by_fee.rs) ─────────────────────────────────────────────────────────────────────────

  /** utxo_set.rs `get_double_spend_transaction_ids`: the first double spend of every distinct owner, in input order. */
  private doubleSpends(tx: KaspaRpcTransaction, txId: string): Array<{ outpoint: string; owner: string }> {
    const out: Array<{ outpoint: string; owner: string }> = [];
    const seen = new Set<string>();
    for (const inp of tx.inputs) {
      const key = outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index);
      const owner = this.spentOutpoints.get(key);
      if (owner && owner !== txId && !seen.has(owner)) {
        seen.add(owner);
        out.push({ outpoint: key, owner });
      }
    }
    return out;
  }

  private doubleSpendError(ds: { outpoint: string; owner: string }): MempoolRuleError {
    return new MempoolRuleError("RejectDoubleSpendInMempool", `output ${outpointText(ds.outpoint)} already spent by transaction ${ds.owner} in the mempool`);
  }

  /** `get_replace_by_fee_constraint`: the feerate a replacement must beat, or a policy failure. */
  private replaceByFeeConstraint(tx: KaspaRpcTransaction, txId: string, rbf: RbfPolicy): number | undefined {
    const ds = this.doubleSpends(tx, txId);
    if (rbf === "forbidden") {
      if (ds.length > 0) throw this.doubleSpendError(ds[0]!);
      return undefined;
    }
    if (rbf === "allowed") {
      if (ds.length === 0) return undefined;
      return Math.max(0, ...ds.map((d) => this.transactions.get(d.owner)!.feeRate));
    }
    if (ds.length === 0) throw new MempoolRuleError("RejectRbfNoDoubleSpend", "replace by fee found no double spending transaction in the mempool");
    if (ds.length > 1) throw new MempoolRuleError("RejectRbfTooManyDoubleSpendingTransactions", "replace by fee found more than one double spending transaction in the mempool");
    return this.transactions.get(ds[0]!.owner)!.feeRate;
  }

  /** `validate_replace_by_fee_policy_constraints` (no threshold). */
  private validateRbfPolicy(tx: KaspaRpcTransaction, txId: string, rbf: RbfPolicy): void {
    const ds = this.doubleSpends(tx, txId);
    if (rbf === "forbidden" && ds.length > 0) throw this.doubleSpendError(ds[0]!);
    if (rbf === "mandatory") {
      if (ds.length === 0) throw new MempoolRuleError("RejectRbfNoDoubleSpend", "replace by fee found no double spending transaction in the mempool");
      if (ds.length > 1) throw new MempoolRuleError("RejectRbfTooManyDoubleSpendingTransactions", "replace by fee found more than one double spending transaction in the mempool");
    }
  }

  /** `execute_replace_by_fee`: the incoming feerate must be strictly above each owner's; owners go with their redeemers. */
  private executeReplaceByFee(
    tx: KaspaRpcTransaction,
    txId: string,
    rbf: RbfPolicy,
    fee: bigint,
    mass: bigint
  ): { transactionId: string; transaction: KaspaRpcTransaction } | undefined {
    const ds = this.doubleSpends(tx, txId);
    if (rbf === "forbidden") {
      if (ds.length > 0) throw this.doubleSpendError(ds[0]!);
      return undefined;
    }
    if (ds.length === 0) {
      if (rbf === "mandatory") throw new MempoolRuleError("RejectRbfNoDoubleSpend", "replace by fee found no double spending transaction in the mempool");
      return undefined;
    }
    if (rbf === "mandatory" && ds.length > 1) {
      throw new MempoolRuleError("RejectRbfTooManyDoubleSpendingTransactions", "replace by fee found more than one double spending transaction in the mempool");
    }
    const feerate = Number(fee) / Number(mass);
    for (const d of ds) {
      const owner = this.transactions.get(d.owner)!;
      if (!(feerate > owner.feeRate)) throw this.doubleSpendError(d);
    }
    const first = this.transactions.get(ds[0]!.owner)!;
    const removed = { transactionId: first.transactionId, transaction: first.transaction };
    for (const d of ds) this.removeTransactionWithRedeemers(d.owner, true);
    return removed;
  }

  // ── orphans (orphan_pool.rs) ───────────────────────────────────────────────────────────────────────────────────

  private orphanPath(
    tx: KaspaRpcTransaction,
    txId: string,
    nc: { computeMass: bigint; transientMass: bigint },
    entries: Array<SimulatorUtxo | undefined>,
    env: ValidationEnv,
    orphanPolicy: OrphanPolicy,
    rbf: RbfPolicy
  ): Acceptance {
    this.validateUnacceptance(txId);
    if (orphanPolicy === "forbidden") throw new MempoolRuleError("RejectDisallowedOrphan", `transaction ${txId} is an orphan where orphan is disallowed`);
    this.validateRbfPolicy(tx, txId, rbf);
    if (this.orphans.has(txId)) throw new MempoolRuleError("RejectDuplicateOrphan", `orphan transaction ${txId} is already in the orphan pool`);
    const normalized = normalizedMax(nc.computeMass, nc.transientMass, 0n);
    if (normalized > MAXIMUM_ORPHAN_TRANSACTION_NORMALIZED_MASS) {
      throw new MempoolRuleError("RejectBadOrphanMass", `orphan transaction size of ${normalized} bytes is larger than max allowed size of ${MAXIMUM_ORPHAN_TRANSACTION_NORMALIZED_MASS} bytes`);
    }
    for (const inp of tx.inputs) {
      const other = this.orphanOutpoints.get(outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index));
      if (other && other !== txId) throw new MempoolRuleError("RejectDoubleSpendOrphan", `orphan transaction ${txId} is double spending an input from already existing orphan ${other}`);
    }
    // every RPC orphan is high priority: none can be evicted to make room (limit_orphan_pool_size)
    if (this.orphans.size + 1 > MAXIMUM_ORPHAN_TRANSACTION_COUNT) {
      throw new MempoolRuleError(
        "RejectOrphanPoolIsFull",
        `number of high-priority transactions in orphan pool (${this.orphans.size}) has reached the maximum allowed (${MAXIMUM_ORPHAN_TRANSACTION_COUNT})`
      );
    }
    this.orphans.set(txId, { transactionId: txId, transaction: tx, computeMass: nc.computeMass, transientMass: nc.transientMass, addedAtDaaScore: env.virtualDaaScore, entries });
    for (const inp of tx.inputs) this.orphanOutpoints.set(outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index), txId);
    return { ok: true, transactionId: txId, feeSompi: 0n, mass: normalized, storageMass: 0n, orphan: true, unorphaned: [] };
  }

  private removeOrphan(txId: string): OrphanEntry | undefined {
    const o = this.orphans.get(txId);
    if (!o) return undefined;
    this.orphans.delete(txId);
    for (const inp of o.transaction.inputs) {
      const key = outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index);
      if (this.orphanOutpoints.get(key) === txId) this.orphanOutpoints.delete(key);
    }
    return o;
  }

  /**
   * validate_and_insert_transaction.rs `get_unorphaned_transactions_after_accepted_transaction` and
   * `unorphan_transaction`: every orphan spending an output of `parentTx` whose entry for it was empty gets it
   * (UNACCEPTED_DAA_SCORE); one fully populated by that leaves the orphan pool and passes the unacceptance and RBF
   * policy checks (RBF forbidden: an RPC orphan). Returns those orphans, to be validated and inserted.
   */
  private unorphanAfter(parentId: string, parentTx: KaspaRpcTransaction): OrphanEntry[] {
    const out: OrphanEntry[] = [];
    parentTx.outputs.forEach((output, index) => {
      const key = outpointKey(parentId, index);
      const orphanId = this.orphanOutpoints.get(key);
      if (!orphanId) return;
      const orphan = this.orphans.get(orphanId)!;
      const i = orphan.transaction.inputs.findIndex((inp) => outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index) === key);
      if (i === -1 || orphan.entries[i] !== undefined) return;
      orphan.entries[i] = {
        transactionId: parentId,
        index,
        address: "",
        amountSompi: BigInt(output.amount),
        scriptPublicKey: output.scriptPublicKey.scriptPublicKey,
        blockDaaScore: UNACCEPTED_DAA_SCORE,
        isCoinbase: false,
        scriptPublicKeyVersion: Number(output.scriptPublicKey.version ?? 0),
        ...(output.covenant ? { covenant: output.covenant, covenantId: String(output.covenant.covenantId).toLowerCase() } : {})
      };
      if (!orphan.entries.every((e) => e !== undefined)) return;
      this.removeOrphan(orphanId);
      try {
        this.validateUnacceptance(orphanId);
        this.validateRbfPolicy(orphan.transaction, orphanId, "forbidden");
        out.push(orphan);
      } catch {
        // dropped (the node logs "Failed to unorphan transaction")
      }
    });
    return out;
  }

  /**
   * manager.rs `validate_and_insert_unorphaned_transactions`: each unorphaned transaction is validated by consensus
   * with the entries it holds and post-validated (orphans and RBF forbidden); an accepted one may unorphan others, in
   * waves until none is left. Failures are dropped. Returns the ids inserted.
   */
  private insertUnorphaned(incoming: OrphanEntry[], env: ValidationEnv): string[] {
    const inserted: string[] = [];
    let wave = incoming;
    while (wave.length > 0) {
      const next: OrphanEntry[] = [];
      for (const o of wave) {
        try {
          this.validateAndInsert(o.transaction, env, "forbidden", "forbidden", o.entries);
          inserted.push(o.transactionId);
          next.push(...this.unorphanAfter(o.transactionId, o.transaction));
        } catch {
          // dropped (debug "Failed to unorphan transaction")
        }
      }
      wave = next;
    }
    return inserted;
  }

  // ── pool bookkeeping ───────────────────────────────────────────────────────────────────────────────────────────

  private keyOf(e: PoolEntry) {
    return feerateKey(e.transactionId, e.feeSompi, e.mass);
  }

  private addToPool(entry: PoolEntry): void {
    this.transactions.set(entry.transactionId, entry);
    for (const key of entry.spentOutpoints) this.spentOutpoints.set(key, entry.transactionId);
    if (entry.parents.size === 0) this.frontier.insert(this.keyOf(entry));
  }

  /**
   * transactions_pool.rs `remove_transaction`: one pool transaction leaves; each chained transaction whose last pool
   * parent it was becomes ready (inserted into the frontier, which also moves its average mass, as on the node).
   */
  private removeFromPool(id: string): PoolEntry | undefined {
    const existing = this.transactions.get(id);
    if (!existing) return undefined;
    for (const child of this.transactions.values()) {
      if (child.parents.delete(id) && child.parents.size === 0) this.frontier.insert(this.keyOf(child));
    }
    this.transactions.delete(id);
    this.frontier.remove(id);
    for (const key of existing.spentOutpoints) {
      if (this.spentOutpoints.get(key) === id) this.spentOutpoints.delete(key);
    }
    return existing;
  }

  /** pool.rs `get_redeemer_ids_in_pool` over the transaction pool: descendants, breadth first. */
  private poolRedeemers(id: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const queue = [id];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const tx of this.transactions.values()) {
        if (tx.parents.has(current) && !seen.has(tx.transactionId)) {
          seen.add(tx.transactionId);
          out.push(tx.transactionId);
          queue.push(tx.transactionId);
        }
      }
    }
    return out;
  }

  /** The orphans spending an output of `id`, then theirs (orphan_pool.rs `get_redeemer_ids_in_pool`). */
  private orphanRedeemers(id: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const queue = [id];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const o of this.orphans.values()) {
        if (!seen.has(o.transactionId) && o.transaction.inputs.some((i) => i.previousOutpoint.transactionId.toLowerCase() === current)) {
          seen.add(o.transactionId);
          out.push(o.transactionId);
          queue.push(o.transactionId);
        }
      }
    }
    return out;
  }

  /**
   * orphan_pool.rs `update_orphans_after_transaction_removed`. Without redeemers, as the node: the orphans spending the
   * removed transaction lose the entries it gave them. With redeemers the simulator differs from v2.1.0 on purpose: it
   * removes the orphans spending the removed transaction (and theirs). The node removes none: `remove_redeemers_of`
   * looks the removed id up among the orphans (pool.rs `get_redeemer_ids_in_pool` on the orphan pool), where a pool
   * transaction never is, so those orphans stay and keep the entries of a transaction that is gone. Read from the
   * sources, not observed on a node; listed in the README's known divergences.
   */
  private updateOrphansAfterRemoval(removed: PoolEntry, withRedeemers: boolean): string[] {
    if (withRedeemers) {
      const ids = this.orphanRedeemers(removed.transactionId);
      for (const id of ids) this.removeOrphan(id);
      return ids;
    }
    for (const o of this.orphans.values()) {
      o.transaction.inputs.forEach((inp, i) => {
        if (inp.previousOutpoint.transactionId.toLowerCase() === removed.transactionId) o.entries[i] = undefined;
      });
    }
    return [];
  }

  /** Removes one pool transaction without its redeemers (`remove_transaction(id, false)`). */
  public removeTransaction(txId: string): MempoolTransaction | undefined {
    const id = txId.toLowerCase();
    const removed = this.removeFromPool(id);
    if (removed) this.updateOrphansAfterRemoval(removed, false);
    return removed;
  }

  /**
   * remove_transaction.rs `remove_transaction(id, remove_redeemers)`: an orphan id removes the orphan with its orphan
   * redeemers, whatever `withRedeemers` says (the node calls `remove_orphan(id, true)`); a pool id removes the
   * transaction, then (with redeemers) its descendants breadth first, each also taking the orphans that spend it (see
   * updateOrphansAfterRemoval: the node keeps those). The order matches the node's, so the frontier's average mass
   * moves as on the node (a descendant whose last parent leaves is inserted into the frontier before it is removed).
   * Returns the removed ids.
   */
  public removeTransactionWithRedeemers(txId: string, withRedeemers: boolean): string[] {
    const root = txId.toLowerCase();
    if (this.orphans.has(root)) {
      const ids = [root, ...this.orphanRedeemers(root)];
      for (const id of ids) this.removeOrphan(id);
      return ids;
    }
    if (!this.transactions.has(root)) return [];
    const ids = [root, ...(withRedeemers ? this.poolRedeemers(root) : [])];
    const orphans: string[] = [];
    for (const id of ids) {
      const removed = this.removeFromPool(id);
      if (removed) orphans.push(...this.updateOrphansAfterRemoval(removed, withRedeemers));
    }
    return [...ids, ...orphans];
  }

  /**
   * handle_new_block_transactions.rs, for a block the DAG added: each of its non-coinbase transactions leaves the pool
   * (without redeemers), the pool transactions double spending it go with their redeemers, it leaves the orphan pool,
   * enters the accepted cache at the block's DAA score, and the orphans it completes are unorphaned; those are validated
   * and inserted after the whole block (manager.rs `handle_new_block_transactions`). Then the accepted cache is expired
   * (accepted_transactions.rs `expire`; the node also waits 10 s of wall clock between scans). Returns the ids unorphaned
   * into the pool.
   */
  public handleNewBlockTransactions(blockTransactions: ReadonlyArray<KaspaRpcTransaction>, blockDaaScore: bigint, env: ValidationEnv): string[] {
    const unorphaned: OrphanEntry[] = [];
    for (const tx of blockTransactions) {
      if (isCoinbaseTx(tx)) continue;
      let id: string;
      try {
        id = computeTransactionId(tx);
      } catch {
        continue;
      }
      if (!this.orphans.has(id)) this.removeTransaction(id);
      const owners = new Set<string>();
      for (const inp of tx.inputs) {
        const owner = this.spentOutpoints.get(outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index));
        if (owner) owners.add(owner);
      }
      for (const owner of owners) this.removeTransactionWithRedeemers(owner, true);
      this.removeOrphan(id);
      // accepted_transactions.rs `add` is a map insert: a transaction seen again in a later block takes that block's score
      this.accepted.set(id, blockDaaScore);
      unorphaned.push(...this.unorphanAfter(id, tx));
    }
    const inserted = this.insertUnorphaned(unorphaned, env);
    this.expireAccepted(env.virtualDaaScore);
    return inserted;
  }

  private expireAccepted(virtualDaaScore: bigint): void {
    if (virtualDaaScore < this.lastAcceptedScanDaa + ACCEPTED_TRANSACTION_EXPIRE_SCAN_INTERVAL_DAA) return;
    for (const [id, daa] of this.accepted) {
      if (virtualDaaScore > daa + ACCEPTED_TRANSACTION_EXPIRE_INTERVAL_DAA) this.accepted.delete(id);
    }
    this.lastAcceptedScanDaa = virtualDaaScore;
  }

  // ── block template and fee estimate ────────────────────────────────────────────────────────────────────────────

  /**
   * The block template's candidates (frontier.rs `build_selector`): the ready transactions (no parent in the pool). When
   * their total mass fits one block (500 000) the node takes them all, best key first (TakeAllSelector: weight, fee, id
   * descending) — reproduced exactly, with the selector's lane filter: a transaction whose lane (subnetwork id) would
   * be the block's 51st, or whose gas does not fit what its lane has left of 1 000 000 000, is skipped and stays in the
   * pool (selectors.rs `LaneSelectionState::try_select`). Above one block's mass the node samples the ready
   * transactions at random weighted by feerate³; the simulator then fills greedily in the same order, with the same
   * lane filter (a documented divergence).
   */
  public selectTransactionsForBlock(maxMass: bigint = DEFAULT_MAX_BLOCK_MASS): MempoolTransaction[] {
    const ordered = [...this.frontier.ascending()].reverse();
    const out: MempoolTransaction[] = [];
    const lanes = new LaneSelectionState();
    const fitsLane = (t: MempoolTransaction) => lanes.trySelect(String(t.transaction.subnetworkId ?? "").toLowerCase(), gasOf(t.transaction));
    if (this.frontier.getTotalMass() <= maxMass) {
      for (const k of ordered) {
        const t = this.transactions.get(k.id)!;
        if (fitsLane(t)) out.push(t);
      }
      return out;
    }
    let acc = 0n;
    for (const k of ordered) {
      if (acc + k.mass > maxMass) continue;
      const t = this.transactions.get(k.id)!;
      if (!fitsLane(t)) continue;
      acc += k.mass;
      out.push(t);
    }
    return out;
  }

  /** manager.rs `get_realtime_feerate_estimations` (the node caches the answer for 0.5–1 s; the simulator does not). */
  public feeEstimate(): FeerateEstimations {
    const estimator = this.frontier.buildFeerateEstimator(CONSENSUS_BPS, V1_MASS_PARAMS.blockLimits.compute);
    return estimator.calcEstimations(Number(this.minFeeRate * 1000n) / 1000);
  }

  /** `get_realtime_feerate_estimations_verbose`: the estimate plus the ready set and the next template's feerates. */
  public feeEstimateVerbose(): {
    estimations: FeerateEstimations;
    mempoolReadyTransactionsCount: bigint;
    mempoolReadyTransactionsTotalMass: bigint;
    networkMassPerSecond: bigint;
    nextBlockTemplateFeerateMin: number;
    nextBlockTemplateFeerateMedian: number;
    nextBlockTemplateFeerateMax: number;
  } {
    const template = this.selectTransactionsForBlock();
    // manager.rs feerate_stats: fee / committed storage mass of each template transaction, sorted
    const feerates = template.map((t) => Number(t.feeSompi) / Number(BigInt(t.transaction.mass ?? 0))).sort((a, b) => a - b);
    const stats = feerates.length === 0 ? { min: -1, median: -1, max: -1 } : { min: feerates[0]!, median: feerates[Math.floor(feerates.length / 2)]!, max: feerates[feerates.length - 1]! };
    return {
      estimations: this.feeEstimate(),
      mempoolReadyTransactionsCount: BigInt(this.frontier.size),
      mempoolReadyTransactionsTotalMass: this.frontier.getTotalMass(),
      networkMassPerSecond: CONSENSUS_BPS * V1_MASS_PARAMS.blockLimits.compute,
      nextBlockTemplateFeerateMin: stats.min,
      nextBlockTemplateFeerateMedian: stats.median,
      nextBlockTemplateFeerateMax: stats.max
    };
  }

  /**
   * Forgets the accepted transactions `keep` does not hold on to. For a simulator made to stand for a node that knows
   * fewer blocks (reorganizeToTip): that node never saw the transactions of the blocks it does not know, and must not
   * answer RejectAlreadyAccepted for them.
   */
  public retainAcceptedTransactions(keep: (transactionId: string) => boolean): void {
    for (const id of [...this.accepted.keys()]) if (!keep(id)) this.accepted.delete(id);
  }

  /** Empties the pool and the orphan pool. The accepted-transaction cache is kept (see retainAcceptedTransactions). */
  public clear(): void {
    this.transactions.clear();
    this.spentOutpoints.clear();
    this.orphans.clear();
    this.orphanOutpoints.clear();
    this.frontier = new Frontier(TARGET_TIME_PER_BLOCK_SECONDS);
  }

  public clone(): Mempool {
    const next = new Mempool(this.minFeeRate, this.options);
    next.restoreFrom(this);
    return next;
  }

  /** Makes this mempool an independent copy of `other` (pool, orphans, accepted cache, frontier history). */
  public restoreFrom(other: Mempool): void {
    this.transactions = new Map([...other.transactions].map(([k, v]) => [k, { ...v, parents: new Set(v.parents) }]));
    this.spentOutpoints = new Map(other.spentOutpoints);
    this.orphans = new Map([...other.orphans].map(([k, v]) => [k, { ...v, entries: [...v.entries] }]));
    this.orphanOutpoints = new Map(other.orphanOutpoints);
    this.accepted = new Map(other.accepted);
    this.lastAcceptedScanDaa = other.lastAcceptedScanDaa;
    this.frontier = other.frontier.clone();
  }
}

export { compareKeys };
