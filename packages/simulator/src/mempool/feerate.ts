/*
 * The mempool's ready-transaction frontier and its feerate estimator, ported from rusty-kaspa v2.1.0:
 *  - mining/src/mempool/model/frontier.rs `Frontier` (total mass, decayed average transaction mass: initial 2036,
 *    factor 0.99999, updated on every insertion) and `build_feerate_estimator` (removal of high outliers);
 *  - mining/src/mempool/model/frontier/feerate_key.rs `FeerateTransactionKey` (weight = feerate^ALPHA, ALPHA = 3;
 *    order: weight, then fee, then transaction id) and `from_tx` (mass = max of compute, normalized transient and
 *    storage masses);
 *  - mining/src/feerate/mod.rs `FeerateEstimator` / `calc_estimations` (priority, two normal, one low bucket).
 * Deterministic: the estimate depends only on the sequence of insertions and the current ready set. The node's search
 * tree sums weights inside a B+ tree; summed here in ascending key order, which is the same sum while the ready set
 * fits one tree node (verified against the node, .tmp experiment 5 / mempool-rules simnet test).
 */

export const ALPHA = 3;
const INITIAL_AVG_MASS = 2036.0;
const AVG_MASS_DECAY_FACTOR = 0.99999;

export interface FeerateKey {
  readonly id: string;
  readonly fee: bigint;
  readonly mass: bigint;
  readonly weight: number;
}

export function feerateKey(id: string, fee: bigint, mass: bigint): FeerateKey {
  const f = Number(fee) / Number(mass);
  return { id, fee, mass, weight: f * f * f };
}

/** feerate_key.rs `Ord`: weight, then fee, then id (byte order = lowercase hex order). */
export function compareKeys(a: FeerateKey, b: FeerateKey): number {
  if (a.weight !== b.weight) return a.weight < b.weight ? -1 : 1;
  if (a.fee !== b.fee) return a.fee < b.fee ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface FeerateBucket {
  readonly feerate: number;
  readonly estimatedSeconds: number;
}

export interface FeerateEstimations {
  readonly priorityBucket: FeerateBucket;
  readonly normalBuckets: FeerateBucket[];
  readonly lowBuckets: FeerateBucket[];
}

/** feerate/mod.rs FeerateEstimator. */
export class FeerateEstimator {
  constructor(
    private readonly totalWeight: number,
    private readonly inclusionInterval: number,
    private readonly targetTimePerBlockSeconds: number
  ) {}

  feerateToTime(feerate: number): number {
    const c1 = this.inclusionInterval;
    const c2 = this.totalWeight;
    return (c1 * c2) / (feerate * feerate * feerate) + c1;
  }

  private timeToFeerate(time: number): number {
    const c1 = this.inclusionInterval;
    const c2 = this.totalWeight;
    return Math.pow((c1 * c2) / time / (1 - c1 / time), 1 / ALPHA);
  }

  private antiderivative(feerate: number): number {
    const c1 = this.inclusionInterval;
    const c2 = this.totalWeight;
    return (c1 * c2) / (-2 * (feerate * feerate));
  }

  private quantile(lower: number, upper: number, frac: number): number {
    if (lower === upper) return lower;
    const c1 = this.inclusionInterval;
    const c2 = this.totalWeight;
    if (c1 === 0 || c2 === 0) return lower;
    const z1 = this.antiderivative(lower);
    const z2 = this.antiderivative(upper);
    const z = frac * z2 + (1 - frac) * z1;
    return Math.pow((c1 * c2) / (-2 * z), 1 / (ALPHA - 1));
  }

  calcEstimations(minimumStandardFeerate: number): FeerateEstimations {
    const min = minimumStandardFeerate;
    const high = Math.max(this.timeToFeerate(this.targetTimePerBlockSeconds), min);
    const low = Math.max(this.timeToFeerate(3600), this.quantile(min, high, 0.25));
    const normal = Math.max(this.timeToFeerate(60), this.quantile(low, high, 0.66));
    const mid = Math.max(this.timeToFeerate(1800), this.quantile(min, high, 0.5));
    const bucket = (feerate: number): FeerateBucket => ({ feerate, estimatedSeconds: this.feerateToTime(feerate) });
    return { priorityBucket: bucket(high), normalBuckets: [bucket(normal), bucket(mid)], lowBuckets: [bucket(low)] };
  }
}

/** frontier.rs Frontier: the ready transactions, by feerate key. */
export class Frontier {
  private keys: FeerateKey[] = []; // ascending
  private totalMass = 0n;
  private averageTransactionMass = INITIAL_AVG_MASS;

  constructor(private readonly targetTimePerBlockSeconds: number) {}

  get size(): number {
    return this.keys.length;
  }

  getTotalMass(): bigint {
    return this.totalMass;
  }

  /** Ascending key order. */
  ascending(): readonly FeerateKey[] {
    return this.keys;
  }

  has(id: string): boolean {
    return this.keys.some((k) => k.id === id);
  }

  insert(key: FeerateKey): boolean {
    if (this.has(key.id)) return false;
    let i = this.keys.findIndex((k) => compareKeys(key, k) < 0);
    if (i === -1) i = this.keys.length;
    this.keys.splice(i, 0, key);
    this.totalMass += key.mass;
    this.averageTransactionMass = this.averageTransactionMass * AVG_MASS_DECAY_FACTOR + Number(key.mass) * (1.0 - AVG_MASS_DECAY_FACTOR);
    return true;
  }

  remove(id: string): boolean {
    const i = this.keys.findIndex((k) => k.id === id);
    if (i === -1) return false;
    this.totalMass -= this.keys[i]!.mass;
    this.keys.splice(i, 1);
    return true;
  }

  private prefixWeight(upToInclusive: number): number {
    let w = 0;
    for (let i = 0; i <= upToInclusive; i++) w += this.keys[i]!.weight;
    return w;
  }

  totalWeight(): number {
    return this.keys.length === 0 ? 0 : this.prefixWeight(this.keys.length - 1);
  }

  /** frontier.rs `build_feerate_estimator`. */
  buildFeerateEstimator(networkBlocksPerSecond: bigint, maximumMassPerBlock: bigint): FeerateEstimator {
    const average = this.averageTransactionMass;
    const bps = Number(networkBlocksPerSecond);
    let massPerBlock = Number(maximumMassPerBlock);
    let inclusionInterval = average / (massPerBlock * bps);
    let estimator = new FeerateEstimator(this.totalWeight(), inclusionInterval, this.targetTimePerBlockSeconds);
    for (let i = this.keys.length - 1; i >= 0; i--) {
      massPerBlock -= Number(this.keys[i]!.mass);
      if (massPerBlock <= average) break;
      inclusionInterval = average / (massPerBlock * bps);
      const prefix = i - 1 >= 0 ? this.prefixWeight(i - 1) : 0;
      const pending = new FeerateEstimator(prefix, inclusionInterval, this.targetTimePerBlockSeconds);
      if (pending.feerateToTime(1.0) < estimator.feerateToTime(1.0)) estimator = pending;
      else break;
    }
    return estimator;
  }

  clone(): Frontier {
    const f = new Frontier(this.targetTimePerBlockSeconds);
    f.keys = [...this.keys];
    f.totalMass = this.totalMass;
    f.averageTransactionMass = this.averageTransactionMass;
    return f;
  }
}
