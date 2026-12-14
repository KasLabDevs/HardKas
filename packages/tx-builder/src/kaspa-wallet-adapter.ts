/**
 * KaspaWalletAdapter (M10-A scaffolding)
 *
 * Thin adapter over the managed kaspa-wasm SDK (the pinned KASPA_WASM_REFERENCE). Purpose: give the rest
 * of HardKAS a place to consume upstream wallet/tx semantics (Generator,
 * UtxoContext, UtxoProcessor, estimateTransactions, getNetworkParams, RPC fee
 * estimate) WITHOUT adopting the managed `Wallet` lifecycle.
 *
 * Rule: wrap upstream primitives 1:1. Do not invent semantics. HardKAS keeps
 * lifecycle/evidence on top; this module is the single point where HardKAS
 * touches wallet-core semantics.
 *
 * Non-goal: introducing HardKAS artifacts here (this module returns upstream
 * types directly; plans are adapted in generator-plan.ts, artifacts wrapped in
 * @hardkas/accounts and @hardkas/sdk).
 *
 * Authority order: wallet-core (rusty-kaspa) > pinned kaspa-wasm (managed) > here.
 */
import { KASPA_WASM_REFERENCE, getCoinbaseMaturity, loadManagedKaspaWasmSync } from "@hardkas/core";
import { covenantIdOf } from "./covenant-utxos.js";

/** The managed WASM SDK, opaque to HardKAS callers. */
type KaspaWasm = ReturnType<typeof loadManagedKaspaWasmSync>;

/**
 * Generator settings passed through unchanged to the WASM SDK.
 * See kaspa-wasm's `IGeneratorSettingsObject` for the full field list. We
 * accept `any` for `entries`/`outputs`/`priorityFee` because the SDK accepts
 * multiple shapes (arrays, single object, `UtxoContext`, `PaymentOutput`, etc.);
 * validating here would drift from upstream.
 */
export interface GeneratorSettingsInput {
  readonly networkId: string;
  readonly entries: unknown;
  /** Payment outputs. Omit them (an empty list is refused) for a sweep: everything goes to `changeAddress`. */
  readonly outputs?: unknown;
  readonly changeAddress: string;
  /**
   * Absolute extra fee in sompi. Set it, even to 0, when there are outputs; leave it unset for a compound. As an object,
   * `source` is kaspa-wasm's `FeeSource`: the sender pays (the default), or the receiver (the network fee comes out of the
   * outputs; the pinned Generator panics when they do not cover it, see generator-plan.ts `oneUtxoSweepFee`).
   */
  readonly priorityFee?: bigint | number | { amount: bigint; source?: number };
  /** Fee rate in sompi per gram, applied by the Generator to every transaction it builds (never below the network minimum). */
  readonly feeRate?: number;
  readonly payload?: string | Uint8Array;
  readonly sigOpCount?: number;
  readonly minimumSignatures?: number;
}

function toWasmSettings(input: GeneratorSettingsInput): Record<string, unknown> {
  const s: Record<string, unknown> = {
    networkId: input.networkId,
    entries: input.entries,
    changeAddress: input.changeAddress
  };
  if (input.outputs !== undefined) s.outputs = input.outputs;
  if (input.priorityFee !== undefined) s.priorityFee = input.priorityFee;
  if (input.feeRate !== undefined) s.feeRate = input.feeRate;
  if (input.payload !== undefined) s.payload = input.payload;
  if (input.sigOpCount !== undefined) s.sigOpCount = input.sigOpCount;
  if (input.minimumSignatures !== undefined) s.minimumSignatures = input.minimumSignatures;
  return s;
}

/**
 * COVENANT-UTXO-PAYMENT-FILTER-1B (F1.0-bis): the pinned Generator spends a covenant's UTXO like any other input, which
 * ends the covenant, so these functions never hand it one. Entries that are not a list (a live `UtxoContext`) cannot be
 * checked and are refused too: nothing is built or estimated from them.
 */
function refuseCovenantEntries(entries: unknown): void {
  if (!Array.isArray(entries)) {
    const err = new Error(
      "COVENANT_UTXO_UNVERIFIED: the entries are not a list (a UtxoContext?), so HardKAS cannot check that none is a covenant's " +
        "UTXO. Pass them as a list of UTXO entries. Nothing was built."
    );
    (err as any).code = "COVENANT_UTXO_UNVERIFIED";
    throw err;
  }
  const covenant = entries.filter((e) => covenantIdOf(e) !== undefined);
  if (covenant.length > 0) {
    const err = new Error(
      `COVENANT_UTXO_NOT_PAYMENT_INPUT: ${covenant.length} entr${covenant.length === 1 ? "y belongs" : "ies belong"} to a covenant ` +
        `(${covenant.map((e: any) => `${String(e?.outpoint?.transactionId)}:${String(e?.outpoint?.index)}`).join(", ")}): the Generator ` +
        "builds ordinary payments only, and a covenant is spent only through its own commands. Nothing was built."
    );
    (err as any).code = "COVENANT_UTXO_NOT_PAYMENT_INPUT";
    throw err;
  }
}

/**
 * Iterates the WASM `Generator` and yields each `PendingTransaction`.
 * Consumer is responsible for signing (`pt.sign([keys])` or `pt.signInput(...)`)
 * and submission (`pt.submit(rpc)`).
 */
export async function* buildTransactions(input: GeneratorSettingsInput): AsyncGenerator<any> {
  refuseCovenantEntries(input.entries);
  const k: KaspaWasm = loadManagedKaspaWasmSync();
  const gen = new k.Generator(toWasmSettings(input));
  while (true) {
    const next = await gen.next();
    if (next === null || next === undefined) return;
    yield next;
  }
}

/**
 * `Generator.estimate()` — no invented conservative padding. Returns the
 * upstream `GeneratorSummary` (fees, mass, utxos, transactions count, ids).
 */
export async function estimateTransactionsUpstream(input: GeneratorSettingsInput): Promise<any> {
  refuseCovenantEntries(input.entries);
  const k: KaspaWasm = loadManagedKaspaWasmSync();
  const gen = new k.Generator(toWasmSettings(input));
  return await gen.estimate();
}

/**
 * `getNetworkParams(networkId)` as the SDK returns it: coinbase and user
 * maturity, coinbase stasis and additional compound-transaction mass. It has no
 * dust or minimum-relay value. HardKAS reads maturities through
 * `@hardkas/core` `sdkNetworkParams` / `getCoinbaseMaturity`.
 */
export function networkParamsUpstream(networkId: string): any {
  const k: KaspaWasm = loadManagedKaspaWasmSync();
  return k.getNetworkParams(networkId);
}

/**
 * The RPC fee estimate from the connected node (via wasm RpcClient). Non-cached.
 * Prefer this over any HardKAS-side default.
 */
export async function rpcFeeEstimate(wasmRpc: any): Promise<any> {
  if (!wasmRpc || typeof wasmRpc.getFeeEstimate !== "function") {
    const err = new Error("KASPA_WALLET_ADAPTER_INVALID_RPC: expected a kaspa-wasm RpcClient with getFeeEstimate");
    (err as any).code = "KASPA_WALLET_ADAPTER_INVALID_RPC";
    throw err;
  }
  return await wasmRpc.getFeeEstimate({});
}

/**
 * UtxoContext lifecycle handle. Wraps a `UtxoProcessor` and a `UtxoContext`,
 * tracks the given addresses, and exposes mature/pending/balance directly from
 * upstream. Callers are responsible for calling `stop()` on teardown.
 *
 * Requires an already-connected wasm `RpcClient` (obtain it from your own
 * caller code; this adapter does not open connections).
 *
 * Reconnects: kaspa-wasm's `UtxoContext.clear()` must be called when the node connection
 * comes back, followed by re-registering the addresses, or the context keeps a stale view
 * (Surface Cut 3b: resubscribing alone kept the inputs spent while disconnected and missed
 * the change). The handle does that on every reconnect: `clear()` → `trackAddresses()` on
 * the tracked addresses, one re-snapshot at a time; reconnects that arrive meanwhile are
 * merged into one more pass, and after `stop()` nothing is registered again.
 */
export interface UtxoContextHandle {
  readonly context: any;
  readonly processor: any;
  /** True while a post-reconnect re-snapshot is running; the context is not a complete view then. */
  readonly resyncing: boolean;
  trackAddresses(addresses: readonly (string | any)[]): Promise<void>;
  unregisterAddresses(addresses: readonly (string | any)[]): Promise<void>;
  matureRange(from: number, to: number): any[];
  pending(): any[];
  balance(): any | undefined;
  matureLength(): number;
  clear(): Promise<void>;
  /** Called once after a completed re-snapshot (merged reconnects give one call). Returns an unsubscribe. */
  onResync(listener: () => void): () => void;
  /** Called when a re-snapshot fails; the next reconnect re-snapshots again. Returns an unsubscribe. */
  onError(listener: (error: unknown) => void): () => void;
  stop(): Promise<void>;
}

export interface CreateUtxoContextInput {
  readonly wasmRpc: any;
  readonly networkId: string;
  readonly addresses?: readonly (string | any)[];
  /** Optional 32-byte hex id for the UtxoContext. If omitted, upstream generates one. */
  readonly id?: string;
  /**
   * A4 (audit 2026-11-13): runs before every post-reconnect re-snapshot, before the context is cleared or any address is read
   * from the node again. It throws to refuse the re-snapshot (e.g. the node behind the URL now serves another network):
   * nothing is read, and the failure goes to `onError` listeners.
   */
  readonly beforeResnapshot?: () => Promise<void>;
  /**
   * The longest one call of a post-reconnect re-snapshot (`clear()`, `trackAddresses()`) may take, and the longest
   * `stop()` waits for a re-snapshot in flight, in ms (default 120 000). A node that keeps the socket open and stops
   * answering used to hold the re-snapshot for ever: every later reconnect was skipped and `stop()` never returned.
   * Past the bound the pass fails with `KASPA_WALLET_ADAPTER_RESNAPSHOT_TIMEOUT` (to `onError`) and the next reconnect
   * re-snapshots again; `stop()` goes on and stops the processor. The abandoned call is not cancelled.
   */
  readonly resnapshotTimeoutMs?: number;
}

const DEFAULT_RESNAPSHOT_TIMEOUT_MS = 120_000;

/** `promise`, or a KASPA_WALLET_ADAPTER_RESNAPSHOT_TIMEOUT error once `ms` have passed (the timer never outlives it). */
function boundedResnapshotCall<T>(promise: Promise<T>, ms: number, operation: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(
        `KASPA_WALLET_ADAPTER_RESNAPSHOT_TIMEOUT: ${operation} did not finish within ${ms} ms after a reconnect; ` +
          "the re-snapshot was abandoned and the next reconnect tries again"
      );
      (err as any).code = "KASPA_WALLET_ADAPTER_RESNAPSHOT_TIMEOUT";
      (err as any).operation = operation;
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Constructs `UtxoProcessor(rpc, networkId)` + `UtxoContext(processor)`,
 * starts the processor, and (if `addresses` is given) tracks them. The
 * processor is stopped when `handle.stop()` is called.
 */
export async function createUtxoContext(input: CreateUtxoContextInput): Promise<UtxoContextHandle> {
  if (!input?.wasmRpc) {
    const err = new Error("KASPA_WALLET_ADAPTER_MISSING_RPC: createUtxoContext requires a wasm RpcClient");
    (err as any).code = "KASPA_WALLET_ADAPTER_MISSING_RPC";
    throw err;
  }
  const k: KaspaWasm = loadManagedKaspaWasmSync();
  const processor = new k.UtxoProcessor({ rpc: input.wasmRpc, networkId: input.networkId });
  await processor.start();
  const context = new k.UtxoContext({ processor, ...(input.id ? { id: input.id } : {}) });
  const tracked = new Map<string, string | any>();
  for (const a of input.addresses ?? []) tracked.set(String(a), a);
  if (tracked.size > 0) {
    await context.trackAddresses([...tracked.values()]);
  }

  const limitMs =
    typeof input.resnapshotTimeoutMs === "number" && Number.isFinite(input.resnapshotTimeoutMs) && input.resnapshotTimeoutMs > 0
      ? input.resnapshotTimeoutMs
      : DEFAULT_RESNAPSHOT_TIMEOUT_MS;
  const resyncListeners = new Set<() => void>();
  const errorListeners = new Set<(error: unknown) => void>();
  const notify = <A extends unknown[]>(listeners: Set<(...a: A) => void>, ...args: A) => {
    for (const l of [...listeners]) {
      try {
        l(...args);
      } catch {
        // A listener's failure is its own; the re-snapshot already happened.
      }
    }
  };
  let closed = false;
  let requested = false;
  let running: Promise<void> | null = null;
  const resnapshot = (): void => {
    if (running || closed) return;
    running = (async () => {
      let completed = false;
      try {
        while (requested && !closed) {
          requested = false;
          // A4: the caller's identity check of the new connection, before anything is cleared or read from it
          if (input.beforeResnapshot) await input.beforeResnapshot();
          if (closed) return;
          await boundedResnapshotCall(context.clear(), limitMs, "clear()");
          if (closed) return;
          if (tracked.size > 0) {
            await boundedResnapshotCall(context.trackAddresses([...tracked.values()]), limitMs, "trackAddresses()");
          }
          if (closed) return;
          completed = true;
        }
      } catch (error) {
        completed = false;
        if (!closed) notify(errorListeners, error);
      } finally {
        running = null;
      }
      if (completed && !closed) notify(resyncListeners);
      // A reconnect that arrived after the last pass started needs one more.
      if (requested && !closed) resnapshot();
    })();
  };
  // Attached after the first registration: only reconnects re-snapshot.
  processor.addEventListener((event: any) => {
    if (event?.type !== "connect" || closed) return;
    requested = true;
    resnapshot();
  });

  return {
    context,
    processor,
    get resyncing() {
      return running !== null;
    },
    trackAddresses: async (addresses) => {
      for (const a of addresses) tracked.set(String(a), a);
      await context.trackAddresses([...addresses]);
    },
    unregisterAddresses: async (addresses) => {
      for (const a of addresses) tracked.delete(String(a));
      await context.unregisterAddresses([...addresses]);
    },
    matureRange: (from, to) => context.getMatureRange(from, to),
    pending: () => context.getPending(),
    balance: () => context.balance,
    matureLength: () => context.matureLength,
    clear: () => context.clear(),
    onResync: (listener) => {
      resyncListeners.add(listener);
      return () => resyncListeners.delete(listener);
    },
    onError: (listener) => {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    stop: async () => {
      closed = true;
      resyncListeners.clear();
      errorListeners.clear();
      // A re-snapshot in flight finishes its current await and then stops (it checks `closed`); a hung one is
      // waited for at most `resnapshotTimeoutMs`, then the processor is stopped anyway.
      if (running) {
        try {
          await boundedResnapshotCall(running, limitMs, "stop() waiting for the re-snapshot in flight");
        } catch {}
      }
      try {
        await boundedResnapshotCall(context.clear(), limitMs, "clear()");
      } catch {}
      await processor.stop();
    }
  };
}

/**
 * One-shot UTXO discovery over a wasm RpcClient with **upstream-authoritative**
 * coinbase-maturity filtering (via `k.getNetworkParams(networkId)`). Replaces
 * the HardKAS pattern of calling `rpc.getUtxosByAddress(addr)` + filtering
 * `!u.isCoinbase || u.blockDaaScore + N < virt` with an inlined maturity `N`.
 *
 * Prefer {@link createUtxoContext} when the caller needs live UTXO tracking
 * (mature/pending) and event notifications. Use this helper only for a single
 * synchronous read.
 */
export interface DiscoverUtxosInput {
  readonly wasmRpc: any;
  readonly networkId: string;
  readonly address: string;
  /** When true, skip the mature-only filter and return all UTXOs (mature + immature coinbases). */
  readonly includeImmatureCoinbase?: boolean;
}

export interface DiscoverUtxosResult {
  readonly utxos: any[];
  readonly virtualDaaScore: bigint;
  readonly coinbaseMaturity: bigint;
  readonly immatureCoinbaseCount: number;
}

export async function discoverUtxos(input: DiscoverUtxosInput): Promise<DiscoverUtxosResult> {
  if (!input?.wasmRpc || typeof input.wasmRpc.getUtxosByAddresses !== "function") {
    const err = new Error("KASPA_WALLET_ADAPTER_INVALID_RPC: expected a kaspa-wasm RpcClient");
    (err as any).code = "KASPA_WALLET_ADAPTER_INVALID_RPC";
    throw err;
  }
  const maturity = coinbaseMaturityOf(input.networkId);
  const dag = await input.wasmRpc.getBlockDagInfo();
  const virtualDaaScore = BigInt(dag.virtualDaaScore);
  const utxosResp = await input.wasmRpc.getUtxosByAddresses({ addresses: [input.address] });
  const entries: any[] = utxosResp?.entries ?? utxosResp?.utxos ?? [];
  let immature = 0;
  const filtered = input.includeImmatureCoinbase
    ? entries
    : entries.filter((u: any) => {
        const e = u?.utxoEntry ?? u;
        if (!e?.isCoinbase) return true;
        const blockDaa = BigInt(e.blockDaaScore ?? 0);
        const mature = (virtualDaaScore - blockDaa) >= maturity;
        if (!mature) immature += 1;
        return mature;
      });
  return { utxos: filtered, virtualDaaScore, coinbaseMaturity: maturity, immatureCoinbaseCount: immature };
}

/**
 * Pure filter over an already-fetched UTXO list, using **upstream** coinbase
 * maturity (`k.getNetworkParams(networkId).coinbaseTransactionMaturityPeriodDaa`).
 * Callers can supply UTXOs from any RPC client (@hardkas/kaspa-rpc,
 * wasm RpcClient, or a mock) — this function only classifies.
 *
 * Replaces the HardKAS pattern `!u.isCoinbase || u.blockDaaScore + N < virt`
 * with hardcoded `N` (600/100/1000). N is read from upstream network params.
 */
export interface FilterMatureUtxosInput {
  readonly networkId: string;
  readonly virtualDaaScore: bigint;
  readonly utxos: readonly any[];
  /** How to read the score / coinbase flag from each element. Defaults to `utxoEntry` wrapper shape. */
  readonly readEntry?: (u: any) => { blockDaaScore: bigint; isCoinbase: boolean };
}

export interface FilterMatureUtxosResult<T = any> {
  readonly mature: T[];
  readonly immature: T[];
  readonly coinbaseMaturity: bigint;
}

function defaultReadEntry(u: any): { blockDaaScore: bigint; isCoinbase: boolean } {
  const e = u?.utxoEntry ?? u;
  return {
    blockDaaScore: BigInt(e?.blockDaaScore ?? e?.block_daa_score ?? 0),
    isCoinbase: Boolean(e?.isCoinbase ?? e?.is_coinbase)
  };
}

/**
 * Consensus coinbase maturity at 10 BPS: 100 × BPS = 1000 DAA (rusty-kaspa v2.1.0 consensus/core/src/config/bps.rs
 * `coinbase_maturity`; every network, devnet included — params.rs DEVNET_PARAMS `BlockrateParams::new::<10>()`).
 */
const CONSENSUS_COINBASE_MATURITY_DAA = 1000n;

/**
 * Coinbase maturity in DAA blocks, from the SDK's network parameters. L1-09: the SDK's devnet setting is a wallet
 * constant of 100 DAA (wallet/core/src/utxo/settings.rs) while consensus requires 1000, so a coinbase of 100-999 DAA
 * would be selected and refused (ImmatureCoinbaseSpend); on devnet the consensus value applies when it is higher.
 */
function coinbaseMaturityOf(networkId: string): bigint {
  const sdk = getCoinbaseMaturity(networkId);
  return /^devnet(-\d+)?$/.test(networkId) && sdk < CONSENSUS_COINBASE_MATURITY_DAA ? CONSENSUS_COINBASE_MATURITY_DAA : sdk;
}

export function filterMatureUtxos<T = any>(input: FilterMatureUtxosInput): FilterMatureUtxosResult<T> {
  const maturity = coinbaseMaturityOf(input.networkId);
  const read = input.readEntry ?? defaultReadEntry;
  const mature: T[] = [];
  const immature: T[] = [];
  for (const u of input.utxos) {
    const e = read(u);
    if (!e.isCoinbase || (input.virtualDaaScore - e.blockDaaScore) >= maturity) {
      mature.push(u as T);
    } else {
      immature.push(u as T);
    }
  }
  return { mature, immature, coinbaseMaturity: maturity };
}

/** The pinned WASM SDK version this adapter binds to, for evidence/provenance. */
export function adapterAuthority(): { sdk: string; version: string } {
  return { sdk: "kaspa-wasm", version: KASPA_WASM_REFERENCE.version };
}
