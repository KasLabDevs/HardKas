// Demo-cut step 2 · Wave 2(f) / T-A14b — `hardkas tx wait` on the Q4 model.
//
// The previous runner declared "Settlement Proof: PASS / Status: CONFIRMED" as soon
// as a txId left the mempool (and, without --address, simply assumed it). It now
// polls the configured observer through `sdk.tx.observe` (one sealed observation per
// look) and stops when the DERIVED state reaches the requested target:
//   accepted  → ACCEPTED, CONFIRMED or FINALIZED (observed acceptance by a chain block)
//   confirmed → `isConfirmed(derived)`: blue-score depth ≥ the policy, or FINALIZED
// A rejected submission or conflicting observations end the wait as a failure; the
// timeout ends it as a failure that names the last derived state. Nothing is assumed.
//
// Demo-ready · post-confirmation view: once the derived state reaches the target, the wait
// continues — inside the same --timeout — until the same node's UTXO view reflects the
// transaction: an output of it is listed for every address the plan pays, and the inputs it
// spent are no longer listed for the sender. The node's UTXO index can trail acceptance by
// seconds, so balances read right after CONFIRMED could otherwise be stale. This is a view
// condition, not a transaction state: the derived state stays what the observations say.
// TX-WAIT-CHAINED-SPEND-1: an output spent since by a later transaction (a batch's next payment
// spending this one's change) is never listed again, so the view also reflects the transaction
// once an output of it is listed and none of its inputs is (see waitForUtxoView).
// RPC-RESPONSE-TOO-LARGE-1: an address whose UTXO list is too large to read (RPC_RESPONSE_TOO_LARGE, more than about
// 277,000 UTXOs) is read once, left out of the view (`tooLargeToRead`) and never fails the wait on its own: with nothing
// readable left the view is "not checked: too large to read" and the state is the chain observations'.

import { isConfirmed, type DerivedTxStatus } from "@hardkas/artifacts";
import { SYNTHETIC_TXID, openSdkForTx, stateHeadline } from "./tx-status-runner.js";

export type TxWaitTarget = "accepted" | "confirmed";

export interface TxWaitUtxoView {
  /** False when the workspace holds no verifiable plan for the txId (nothing to compare with). */
  checked: boolean;
  converged: boolean;
  reason?: string;
  /** Addresses the plan pays (recipients and change) whose view must list an output of the tx. */
  addresses: string[];
  missingOutputsFor: string[];
  /** Outpoints (`txId:index`) the tx spends that the sender's view still listed at the last look. */
  inputsStillListed: string[];
  /**
   * TX-WAIT-CHAINED-SPEND-1: addresses whose output of the tx the converged view no longer lists — the view lists another
   * output of it and none of its inputs, so it has applied the tx and that output was spent since.
   */
  outputsNoLongerListed?: string[];
  /** INT9 · C3: the view of a tx with no plan here (`--address`): its inputs are unknown, so they were not checked. */
  inputsUnknown?: true;
  /**
   * TX-WAIT-ADDRESS-SPENT-1 (`--address`): no output of the tx is listed at the --address addresses any more, but the
   * node's index lists there an output of ANOTHER transaction accepted at or after this one's accepting chain block. The
   * index applies chain blocks in order, so it is at or past this transaction's accepting block. B8: that is all it
   * proves: no spend of this transaction's outputs is observed (the address may never have been paid by it).
   */
  indexPastAcceptance?: { address: string; outpoint: string; blockDaaScore: string; acceptingDaaScore: string };
  /**
   * RPC-RESPONSE-TOO-LARGE-1: addresses whose UTXO list the node cannot hand over in one message HardKAS reads (more than
   * about 277,000 UTXOs; RPC_RESPONSE_TOO_LARGE). Read once, never again in the wait, and not checked: the view is checked
   * on the other addresses only, and when nothing else is left to check it is `checked: false` (reason: too large) and the
   * state is the chain observations' alone.
   */
  tooLargeToRead?: string[];
  looks: number;
}

export interface TxWaitRunnerInput {
  txId: string;
  until: TxWaitTarget;
  timeoutMs: number;
  intervalMs: number;
  network?: string;
  /**
   * STAGE-B-2 · C3: the virtual-chain cursor of the first look that succeeds (`tx status --since`'s contract); later looks
   * continue from the window a stored look verified.
   */
  since?: string;
  /**
   * INT9 · C3: addresses the transaction pays (`--address`), for a tx with no local cursor (no submission, no stored
   * look, no --since). See `externalCursor`.
   */
  addresses?: string[];
  /**
   * RC1 · D2 (`--lookback`): with `addresses`, how many chain blocks the wait may walk back from its sink cursor, along
   * the node's selected chain, when an output of the tx shows it was accepted before that cursor. Default
   * TX_WAIT_DEFAULT_LOOKBACK; 0 never walks; at most TX_WAIT_MAX_LOOKBACK.
   */
  lookback?: number;
  /**
   * TX-WAIT-URL-1 (`--url`): the node that observes, instead of the network's configured endpoint (as `tx send --url`).
   * The observations record that node as their observer. Ignored for a simulator txId (there is no node to ask).
   */
  url?: string;
  /** MB-06: opt in to plaintext ws:// on a non-loopback public network endpoint. */
  allowInsecureTransport?: boolean;
  workspaceRoot?: string;
  /** Test injection: an opened SDK whose RPC is scripted. */
  sdk?: any;
  /** Called once per change of the derived headline. */
  onUpdate?: (line: string, derived: DerivedTxStatus) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface TxWaitRunnerResult {
  txId: string;
  network: string;
  outcome: "reached" | "synthetic";
  until: TxWaitTarget;
  derived: DerivedTxStatus;
  looks: number;
  elapsedMs: number;
  /** The observation persisted by the last look (absent for a simulator txId). */
  lastObservationArtifactId?: string;
  /** The node's UTXO view after the target was reached (absent for a simulator txId). */
  utxoView?: TxWaitUtxoView;
  /** INT9 · C3: the chain block the wait's first look scanned from, when the wait chose it (`--address`) or was given it. */
  cursor?: TxWaitCursor;
}

/**
 * INT9 · C3: where the virtual-chain scan of a wait starts when the wait itself had to choose. `wait-start`: the node's
 * sink at the wait's first look (chosen with `--address`, for a tx with no local cursor); `since`: the caller's --since.
 */
export interface TxWaitCursor {
  hash: string;
  /**
   * RC1 · D2 · `lookback`: the chain block the wait walked back to from its sink cursor (the first one, along the node's
   * selected chain, whose DAA score is below the DAA score of the tx's listed output), see `lookback`.
   */
  origin: "wait-start" | "since" | "lookback";
  /** The DAA score of that chain block, read from its header (absent when the node did not serve it). */
  daaScore?: string;
  /** RC1 · D2: how a `lookback` cursor was found. */
  lookback?: TxWaitLookback;
}

/** RC1 · D2: the bounded walk back that found a `lookback` cursor (the node's own answers; never the mempool). */
export interface TxWaitLookback {
  /** The sink cursor the walk started from, and its DAA score. */
  from: string;
  fromDaaScore: string;
  /** Selected-parent steps taken (≤ limit). */
  steps: number;
  /** --lookback in force. */
  limit: number;
  /** The output that showed the acceptance was behind the sink cursor, and its DAA score (its accepting chain block's). */
  outpoint: string;
  outputDaaScore: string;
}

/** RC1 · D2: chain blocks a `tx wait --address` may walk back by default, and at most (`--lookback`). */
export const TX_WAIT_DEFAULT_LOOKBACK = 1000;
export const TX_WAIT_MAX_LOOKBACK = 10_000;

type LookbackWalk =
  | { kind: "found"; hash: string; daaScore: bigint; steps: number }
  | { kind: "exhausted"; steps: number; lastHash: string; lastDaaScore: bigint }
  | { kind: "stopped"; steps: number; at: string; reason: string };

/**
 * RC1 · D2: from `from`, along the node's selected chain (getBlock → verboseData.selectedParentHash), to the first chain
 * block whose DAA score is below `below`, taking at most `limit` steps. Every step is the node's own answer (rusty-kaspa
 * 2.1.0 serves the verbose data with includeTransactions false; checked on a real node, R1 probe). A chain block's DAA
 * score never exceeds its chain child's, so that block precedes the accepting one, and the virtual chain from it names
 * the acceptance (getVirtualChainFromBlock), which the observer seals. Never unbounded; never the mempool.
 */
async function walkBackBelow(sdk: any, from: string, below: bigint, limit: number): Promise<LookbackWalk> {
  let hash = from;
  let steps = 0;
  for (;;) {
    let raw: any;
    try {
      raw = await sdk.rpc.call("getBlock", { hash, includeTransactions: false });
    } catch (e: unknown) {
      return { kind: "stopped", steps, at: hash, reason: `the node did not serve chain block ${hash} (${String((e as Error)?.message ?? e).slice(0, 200)})` };
    }
    const block: any = raw?.block ?? raw?.getBlockResponse?.block ?? raw;
    const daa = block?.header?.daaScore;
    if (daa === undefined || daa === null) return { kind: "stopped", steps, at: hash, reason: `chain block ${hash} came back with no DAA score` };
    const daaScore = BigInt(daa);
    if (daaScore < below) return { kind: "found", hash, daaScore, steps };
    if (steps >= limit) return { kind: "exhausted", steps, lastHash: hash, lastDaaScore: daaScore };
    const parent = block?.verboseData?.selectedParentHash;
    if (typeof parent !== "string" || !/^[0-9a-f]{64}$/.test(parent) || /^0{64}$/.test(parent)) {
      return { kind: "stopped", steps, at: hash, reason: `chain block ${hash} names no selected parent` };
    }
    hash = parent;
    steps++;
  }
}

const outpointKey = (o: { transactionId: string; index: number | string }) => `${o.transactionId}:${Number(o.index)}`;

const isTooLargeToRead = (e: unknown): boolean => (e as { code?: unknown } | null | undefined)?.code === "RPC_RESPONSE_TOO_LARGE";

/**
 * RPC-RESPONSE-TOO-LARGE-1: the UTXO list of each address not yet known to be too large to read; an address whose list
 * is refused for its size (RPC_RESPONSE_TOO_LARGE) joins `tooLarge` and is never asked for again in this wait (each ask
 * makes the node build the whole answer once more). Any other failure is thrown, as before.
 */
async function readViews(sdk: any, addresses: Iterable<string>, tooLarge: Set<string>): Promise<Map<string, any[]>> {
  const views = new Map<string, any[]>();
  for (const a of new Set(addresses)) {
    if (tooLarge.has(a)) continue;
    try {
      views.set(a, (await sdk.rpc.getUtxosByAddress(a)) ?? []);
    } catch (e: unknown) {
      if (!isTooLargeToRead(e)) throw e;
      tooLarge.add(a);
    }
  }
  return views;
}

/** RPC-RESPONSE-TOO-LARGE-1: why `addresses` were not checked (the words of the `UTXO View` row and the JSON reason). */
function tooLargeReason(addresses: readonly string[]): string {
  return (
    `too large to read: the node's UTXO list of ${addresses.join(", ")} is larger than the 100 MiB HardKAS reads in one RPC message ` +
    `(more than about 277,000 UTXOs; RPC_RESPONSE_TOO_LARGE), so it was not checked`
  );
}

/**
 * Waits, bounded by `deadline`, until the node's UTXO view reflects `txId` for the plan the
 * workspace recorded for it. Always takes at least one look. RPC errors count as "not yet".
 * RPC-RESPONSE-TOO-LARGE-1: an address whose UTXO list is too large to read is left out of the check (`tooLargeToRead`):
 * with the sender left out, an output of the tx listed at a readable address it pays shows the view applied it (the
 * index applies its inputs and outputs in one diff, as for `--address`); with nothing readable left, the view is not
 * checked and the state is the chain observations'.
 */
async function waitForUtxoView(args: {
  sdk: any;
  txId: string;
  deadline: number;
  intervalMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** INT9 · C3: `--address` — with no plan here, the view is checked at these addresses (outputs only). */
  addresses?: string[];
  /** TX-WAIT-ADDRESS-SPENT-1: the chain block the observations say accepted the tx (for the `--address` view). */
  acceptingBlockHash?: string;
  /** RPC-RESPONSE-TOO-LARGE-1: addresses this wait already found too large to read (shared by every read of the wait). */
  tooLarge: Set<string>;
}): Promise<TxWaitUtxoView> {
  const { sdk, txId } = args;
  let plan: any;
  try {
    const submission: any = await sdk.artifacts.read({ tx: txId });
    const planId = submission?.fee?.planArtifactId ?? submission?.lineage?.rootArtifactId;
    if (typeof planId !== "string") throw Object.assign(new Error("the recorded submission names no plan"), { code: "PLAN_UNKNOWN" });
    plan = await sdk.artifacts.read({ artifact: planId });
  } catch (e: any) {
    if (args.addresses && args.addresses.length > 0) return waitForExternalUtxoView({ ...args, addresses: args.addresses });
    return {
      checked: false,
      converged: false,
      reason: `no verifiable plan for this transaction in the workspace (${e?.code ?? e?.message ?? String(e)}), so there is nothing to compare the node's UTXO view with`,
      addresses: [],
      missingOutputsFor: [],
      inputsStillListed: [],
      looks: 0
    };
  }
  const paid = [
    ...(Array.isArray(plan?.outputs) ? plan.outputs : []),
    ...(plan?.change ? [plan.change] : [])
  ].filter((o: any) => typeof o?.address === "string" && BigInt(o.amountSompi ?? 0) > 0n);
  const addresses = [...new Set<string>(paid.map((o: any) => o.address))];
  const sender: string | undefined = typeof plan?.from?.address === "string" ? plan.from.address : undefined;
  const spent: string[] = (Array.isArray(plan?.inputs) ? plan.inputs : []).map((i: any) => outpointKey(i.outpoint));

  let looks = 0;
  let missing = addresses;
  let still = spent;
  let lastError: string | undefined;
  const tooLarge = args.tooLarge;
  const involved = [...new Set([...addresses, ...(sender ? [sender] : [])])];
  const notRead = () => involved.filter((a) => tooLarge.has(a));
  for (;;) {
    looks++;
    try {
      const views = await readViews(sdk, involved, tooLarge);
      const skipped = notRead();
      if (skipped.length > 0) {
        // RPC-RESPONSE-TOO-LARGE-1: checked where it can be read; nothing readable left → not checked (chain state only)
        const readable = addresses.filter((a) => !tooLarge.has(a));
        const senderReadable = sender !== undefined && !tooLarge.has(sender);
        if (readable.length === 0 && !senderReadable) {
          return { checked: false, converged: false, reason: tooLargeReason(skipped), addresses, missingOutputsFor: [], inputsStillListed: [], tooLargeToRead: skipped, looks };
        }
        missing = readable.filter((a) => !(views.get(a) ?? []).some((u: any) => u?.outpoint?.transactionId === txId));
        const listed = new Set((senderReadable ? views.get(sender!) ?? [] : []).map((u: any) => outpointKey(u.outpoint)));
        still = senderReadable ? spent.filter((k) => listed.has(k)) : [];
        lastError = undefined;
        const outputListed = missing.length < readable.length;
        // with the sender readable, the rule below; without it, one listed output shows the index applied the tx
        if (senderReadable ? still.length === 0 && (readable.length === 0 || outputListed) : outputListed) {
          return {
            checked: true,
            converged: true,
            reason:
              `${senderReadable ? "the inputs it spent are no longer listed for the sender" : "an output of it is listed at an address it pays; the inputs it spent were not checked"}; ` +
              tooLargeReason(skipped),
            addresses,
            missingOutputsFor: [],
            inputsStillListed: [],
            ...(missing.length > 0 ? { outputsNoLongerListed: missing } : {}),
            tooLargeToRead: skipped,
            looks
          };
        }
      } else {
        missing = addresses.filter((a) => !(views.get(a) ?? []).some((u: any) => u?.outpoint?.transactionId === txId));
        const listed = new Set((sender ? views.get(sender) ?? [] : []).map((u: any) => outpointKey(u.outpoint)));
        still = spent.filter((k) => listed.has(k));
        lastError = undefined;
        // TX-WAIT-CHAINED-SPEND-1: kaspad's UTXO index applies a transaction's spent inputs and its new outputs in one
        // diff, so a view that lists an output of the tx and none of its inputs has applied it, and an output it does not
        // list was spent since (a later payment spending this one's change, a recipient spending what it received). A view
        // that lists no output of the tx proves nothing (lagging, empty or rebuilding): the wait goes on, as it does while
        // an input is still listed.
        if (still.length === 0 && (missing.length === 0 || missing.length < addresses.length)) {
          return {
            checked: true,
            converged: true,
            addresses,
            missingOutputsFor: [],
            inputsStillListed: [],
            ...(missing.length > 0 ? { outputsNoLongerListed: missing } : {}),
            looks
          };
        }
      }
    } catch (e: any) {
      lastError = `${e?.code ? `[${e.code}] ` : ""}${e?.message ?? String(e)}`;
    }
    if (args.now() >= args.deadline) break;
    await args.sleep(args.intervalMs);
  }
  const skipped = notRead();
  const reasons = [lastError ? `the UTXO view could not be read: ${lastError}` : undefined, skipped.length > 0 ? tooLargeReason(skipped) : undefined].filter(Boolean);
  return {
    checked: true,
    converged: false,
    ...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
    addresses,
    missingOutputsFor: missing,
    inputsStillListed: still,
    ...(skipped.length > 0 ? { tooLargeToRead: skipped } : {}),
    looks
  };
}

/**
 * INT9 · C3: the UTXO view of a tx with no plan here, at the `--address` addresses it pays. kaspad's index applies a
 * transaction's outputs in one diff, so an output of it listed at one of them means the view has applied it; the inputs
 * it spent are not known here and are not checked (the row says so). Bounded like waitForUtxoView.
 *
 * TX-WAIT-ADDRESS-SPENT-1: an output spent since is never listed again (the sender's own wait already tolerates that:
 * TX-WAIT-CHAINED-SPEND-1). Here, with no output of the tx listed, the view has still applied it when the index lists,
 * at one of those addresses, an output of another transaction whose accepting chain block's DAA score is at or above
 * this one's: the index applies chain blocks in order, so the missing outputs were spent since. With nothing like that
 * listed (the outputs were spent to elsewhere and nothing else arrived), the view proves nothing and the wait goes on.
 */
async function waitForExternalUtxoView(args: {
  sdk: any;
  txId: string;
  deadline: number;
  intervalMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  addresses: string[];
  acceptingBlockHash?: string;
  /** RPC-RESPONSE-TOO-LARGE-1: see waitForUtxoView. */
  tooLarge: Set<string>;
}): Promise<TxWaitUtxoView> {
  const addresses = [...new Set(args.addresses)];
  const reason = "no plan for this transaction in the workspace: only its outputs at the --address addresses are checked (the inputs it spent are unknown here)";
  // the accepting chain block's DAA score, read once from its header (the node's own answer); unknown → no such proof
  const acceptedDaa = args.acceptingBlockHash ? (await headerDaaOf(args.sdk, args.acceptingBlockHash)).daaScore : undefined;
  let looks = 0;
  let missing = addresses;
  let lastError: string | undefined;
  const tooLarge = args.tooLarge;
  const notRead = () => addresses.filter((a) => tooLarge.has(a));
  for (;;) {
    looks++;
    try {
      const listedAt: string[] = [];
      let past: TxWaitUtxoView["indexPastAcceptance"];
      const views = await readViews(args.sdk, addresses, tooLarge);
      // RPC-RESPONSE-TOO-LARGE-1: every --address too large to read → nothing to check (the state is the chain's alone)
      if (notRead().length === addresses.length) {
        return { checked: false, converged: false, reason: tooLargeReason(notRead()), inputsUnknown: true, addresses, missingOutputsFor: [], inputsStillListed: [], tooLargeToRead: notRead(), looks };
      }
      for (const a of addresses) {
        const rows = views.get(a);
        if (rows === undefined) continue;
        if (rows.some((u: any) => u?.outpoint?.transactionId === args.txId)) listedAt.push(a);
        if (!past && acceptedDaa !== undefined) {
          for (const u of rows) {
            const daa = u?.blockDaaScore ?? u?.utxoEntry?.blockDaaScore;
            if (u?.outpoint?.transactionId === args.txId || daa === undefined || daa === null) continue;
            if (BigInt(daa) >= BigInt(acceptedDaa)) {
              past = { address: a, outpoint: `${u.outpoint.transactionId}:${Number(u.outpoint.index)}`, blockDaaScore: BigInt(daa).toString(), acceptingDaaScore: acceptedDaa };
              break;
            }
          }
        }
      }
      missing = addresses.filter((a) => !listedAt.includes(a) && !tooLarge.has(a));
      lastError = undefined;
      if (listedAt.length > 0 || past) {
        const skipped = notRead();
        return {
          checked: true,
          converged: true,
          reason: skipped.length > 0 ? `${reason}; ${tooLargeReason(skipped)}` : reason,
          inputsUnknown: true,
          addresses,
          missingOutputsFor: [],
          inputsStillListed: [],
          ...(missing.length > 0 ? { outputsNoLongerListed: missing } : {}),
          ...(listedAt.length === 0 && past ? { indexPastAcceptance: past } : {}),
          ...(skipped.length > 0 ? { tooLargeToRead: skipped } : {}),
          looks
        };
      }
    } catch (e: unknown) {
      const err = e as { code?: unknown; message?: unknown } | null | undefined;
      lastError = `${err?.code ? `[${String(err.code)}] ` : ""}${String(err?.message ?? e)}`;
    }
    if (args.now() >= args.deadline) break;
    await args.sleep(args.intervalMs);
  }
  const unproven =
    `no output of it is listed at the --address addresses, and nothing accepted at or after its accepting chain block is listed there either` +
    `${acceptedDaa !== undefined ? ` (DAA score ${acceptedDaa})` : " (its accepting block's DAA score could not be read)"}: ` +
    `the node's index may trail, or its outputs there were spent since by a transaction that pays elsewhere`;
  const skipped = notRead();
  return {
    checked: true,
    converged: false,
    reason:
      (lastError ? `${reason}; the UTXO view could not be read: ${lastError}` : `${reason}; ${unproven}`) +
      (skipped.length > 0 ? `; ${tooLargeReason(skipped)}` : ""),
    inputsUnknown: true,
    addresses,
    missingOutputsFor: missing,
    inputsStillListed: [],
    ...(skipped.length > 0 ? { tooLargeToRead: skipped } : {}),
    looks
  };
}

/**
 * INT9 · C3: whether this workspace already gives the observer a cursor for `txId`: a recorded submission, a stored look,
 * or none. RC1 · D2: a stored look alone is set aside when the caller asks for the walk back explicitly (`--lookback`):
 * a wait that ended with TX_WAIT_ACCEPTED_BEFORE_CURSOR stored its looks, and the remedy it names (a larger --lookback)
 * must start again from the sink, not continue the stored window forward.
 */
async function localCursorOf(sdk: any, txId: string): Promise<"submission" | "looks" | "none"> {
  try {
    if (await sdk.artifacts.read({ tx: txId })) return "submission";
  } catch (e: unknown) {
    if ((e as { code?: unknown } | null | undefined)?.code !== "RECEIPT_NOT_FOUND") return "submission";
  }
  try {
    const { ProjectArtifactStore } = await import("@hardkas/artifacts");
    return new ProjectArtifactStore(sdk.workspace.root).listObservationsByTxId(txId).observations.length > 0 ? "looks" : "none";
  } catch {
    return "none";
  }
}

/** INT9 · C3: the node's sink now, with its header's DAA score (a cursor for a wait that starts before the acceptance). */
async function sinkNow(sdk: any): Promise<TxWaitCursor> {
  const raw: any = await sdk.rpc.call("getBlockDagInfo", {});
  const info: any = raw?.getBlockDagInfoResponse ?? raw;
  const hash = String(info?.sink ?? info?.sinkHash ?? "");
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("the node's getBlockDagInfo named no sink");
  return { hash, origin: "wait-start", ...(await headerDaaOf(sdk, hash)) };
}

async function headerDaaOf(sdk: any, hash: string): Promise<{ daaScore?: string }> {
  try {
    const raw: any = await sdk.rpc.call("getBlock", { hash, includeTransactions: false });
    const header: any = raw?.block?.header ?? raw?.getBlockResponse?.block?.header ?? raw?.header;
    return header?.daaScore !== undefined && header?.daaScore !== null ? { daaScore: BigInt(header.daaScore).toString() } : {};
  } catch {
    return {};
  }
}

/** INT9 · C3: the outputs of `txId` the node lists at `addresses`, with the DAA score each was accepted at. */
async function listedOutputsOf(
  sdk: any,
  txId: string,
  addresses: string[],
  tooLarge: Set<string>
): Promise<Array<{ outpoint: string; address: string; blockDaaScore?: bigint }>> {
  const found: Array<{ outpoint: string; address: string; blockDaaScore?: bigint }> = [];
  // RPC-RESPONSE-TOO-LARGE-1: an address too large to read is read once per wait, never on every look
  const views = await readViews(sdk, addresses, tooLarge);
  for (const [a, rows] of views) {
    for (const u of rows as any[]) {
      if (u?.outpoint?.transactionId !== txId) continue;
      const daa = u?.blockDaaScore ?? u?.utxoEntry?.blockDaaScore;
      found.push({ outpoint: `${txId}:${Number(u.outpoint.index)}`, address: a, ...(daa !== undefined && daa !== null ? { blockDaaScore: BigInt(daa) } : {}) });
    }
  }
  return found;
}

/** The `UTXO View` row of `tx wait`'s human output (a view, not a state). */
export function utxoViewRow(view: TxWaitUtxoView): string {
  if (!view.checked) return `not checked: ${view.reason}`;
  // RPC-RESPONSE-TOO-LARGE-1: what was checked, and which addresses were not (too large to read)
  if (view.converged && view.tooLargeToRead && view.tooLargeToRead.length > 0) {
    return `reflects this transaction where it could be read: ${view.reason} (${view.looks} look(s))`;
  }
  const spentSince = view.outputsNoLongerListed ?? [];
  if (view.inputsUnknown && view.indexPastAcceptance) {
    const p = view.indexPastAcceptance;
    // B8: what this proves is that the node's index is at or past the accepting block (an output accepted at or after its
    // DAA score is listed); no spend of this transaction's outputs is observed, so none is claimed
    return (
      `the node's index is at or past this transaction's accepting block: it lists ${p.outpoint} at ${p.address}, accepted at DAA score ` +
      `${p.blockDaaScore} (this transaction's accepting block: ${p.acceptingDaaScore}); no output of this transaction is listed at the ` +
      `${view.addresses.length} --address address(es), and why (spent since, or never paid there) is not observed ` +
      `(no plan here: the inputs it spent are not known, so they were not checked) (${view.looks} look(s))`
    );
  }
  if (view.inputsUnknown) {
    return (
      `reflects this transaction: an output of it is listed at ${view.addresses.length - spentSince.length} of ${view.addresses.length} --address address(es)` +
      ` (no plan here: the inputs it spent are not known, so they were not checked) (${view.looks} look(s))`
    );
  }
  return spentSince.length === 0
    ? `reflects this transaction: an output of it is listed for ${view.addresses.length} address(es) and the inputs it spent are no longer listed (${view.looks} look(s))`
    : `reflects this transaction: an output of it is listed for ${view.addresses.length - spentSince.length} of ${view.addresses.length} address(es) ` +
        `(the output for ${spentSince.join(", ")} was spent since) and the inputs it spent are no longer listed (${view.looks} look(s))`;
}

export function targetReached(derived: DerivedTxStatus, until: TxWaitTarget): boolean {
  if (until === "accepted") {
    return derived.status === "ACCEPTED" || derived.status === "CONFIRMED" || derived.status === "FINALIZED";
  }
  return isConfirmed(derived);
}

/**
 * D-09: a `tx wait` duration in seconds: a non-negative decimal number, optionally with one unit — `ms`, `s` or `m`
 * (500ms, 60s, 2m); a bare number is seconds. Anything else (abc, -5, 1e3, Infinity, 2h) is undefined: the caller
 * refuses it with TX_WAIT_USAGE.
 */
export function parseWaitSeconds(value: unknown): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?\s*$/.exec(String(value ?? ""));
  if (!m) return undefined;
  const n = Number(m[1]);
  const seconds = m[2] === "ms" ? n / 1000 : m[2] === "m" ? n * 60 : n;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export async function runTxWait(input: TxWaitRunnerInput): Promise<TxWaitRunnerResult> {
  // D-09: a timeout or interval that is not a finite, non-negative number of milliseconds would never end the wait (a
  // comparison with NaN is false) or poll with no pause: refused before anything is opened
  for (const [name, ms] of [["timeout", input.timeoutMs], ["interval", input.intervalMs]] as const) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
      const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
      throw new HardkasCliError("TX_WAIT_USAGE", `The wait's ${name} must be a finite, non-negative duration, got ${String(ms)}. Nothing was observed.`, {
        exitCode: HardkasExitCode.USAGE_ERROR
      });
    }
  }
  const workspaceRoot = input.workspaceRoot ?? process.cwd();
  const opened = input.sdk
    ? { sdk: input.sdk, network: String(input.network ?? input.sdk.network) }
    : // INT9-A (I-3b): waiting needs the current chain state: every look asks a node that says it is synced. A look the
      // node refuses that way (NODE_NOT_SYNCED) records nothing and the wait keeps trying until its timeout, which names it.
      // MAINNET POLICY: a mainnet network (any spelling, alias, the workspace's own or the submission's) is
      // refused here, MAINNET_CONNECTION_DISABLED, before any name is resolved and before the first look — only while
      // MAINNET_CONNECTIONS_ENABLED is off (on in this build: a mainnet wait goes on)
      await openSdkForTx(input.txId, workspaceRoot, input.network, {
        requireSyncedNode: true,
        observe: true,
        ...(input.allowInsecureTransport === true ? { allowInsecureTransport: true } : {})
      });
  const { sdk, network } = opened;
  // TX-WAIT-URL-1: with --url the looks ask that node, through the shared endpoint authority, and only once it says it
  // serves the wait's network and is synced (as the configured client would). The client is this runner's: closed below.
  let urlClient: { close(): Promise<void> } | undefined;
  if (input.url !== undefined && !input.sdk && !SYNTHETIC_TXID.test(input.txId)) {
    try {
      const { resolveNodeEndpoint } = await import("@hardkas/config");
      const { JsonWrpcKaspaClient } = await import("@hardkas/kaspa-rpc");
      const rpcUrl = resolveNodeEndpoint({
        config: sdk.config.config,
        networkId: network,
        explicitUrl: input.url,
        ...(input.allowInsecureTransport === true ? { allowInsecureTransport: true } : {})
      }).url;
      const client = new JsonWrpcKaspaClient({
        rpcUrl,
        expectedNetworkId: network,
        requireSynced: true,
        ...(input.allowInsecureTransport === true ? { allowInsecureTransport: true } : {})
      });
      urlClient = client;
      sdk.rpc = client;
    } catch (e) {
      await sdk.close();
      throw e;
    }
  }
  // RESOURCE-LIFECYCLE-1: an SDK opened here is released here, whatever the wait ends with (RL-I1/RL-I3); an injected
  // one is its caller's (RL-I2).
  try {
    return await waitOn(input, sdk, network);
  } finally {
    if (urlClient) await urlClient.close().catch(() => {});
    if (!input.sdk) await sdk.close();
  }
}

async function waitOn(input: TxWaitRunnerInput, sdk: any, network: string): Promise<TxWaitRunnerResult> {
  const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = input.now ?? (() => Date.now());
  const start = now();

  if (SYNTHETIC_TXID.test(input.txId)) {
    const derived: DerivedTxStatus = await sdk.tx.status(input.txId);
    input.onUpdate?.(`${derived.status} — executed by the HardKAS simulator; there is no network to wait for`, derived);
    return { txId: input.txId, network, outcome: "synthetic", until: input.until, derived, looks: 0, elapsedMs: 0 };
  }

  let looks = 0;
  let last: DerivedTxStatus | undefined;
  let lastHeadline = "";
  let lastError: string | undefined;
  let lastObservationArtifactId: string | undefined;
  // STAGE-B-2 · C3: an explicit cursor applies until one look has been recorded (a transport error before that must not
  // drop it, or the next look would scan from the pruning point); from then on the stored window is the cursor.
  let since = input.since;
  // INT9 · C3 (`--address`): a tx with no local cursor — no submission recorded, no stored look, no --since — is scanned
  // from the node's sink at the wait's first look, instead of from its pruning point. That cursor is right only for a tx
  // accepted after the wait started, so each look that has not found the acceptance yet reads the UTXOs at --address: an
  // output of the tx listed there carries the DAA score of its accepting chain block, and one at or before the cursor's
  // means the acceptance is behind the scan. RC1 · D2: the wait then walks back from its sink cursor along the node's
  // selected chain, at most `lookback` chain blocks, to the first chain block below that DAA score, and scans from
  // there (the acceptance is the node's own virtual-chain answer, sealed in the observation). Past the bound, with
  // --lookback 0, or behind an explicit --since, the wait ends at once (TX_WAIT_ACCEPTED_BEFORE_CURSOR), claiming nothing.
  const addresses = [...new Set(input.addresses ?? [])];
  // RC1 · D2: the bounded walk back from the sink cursor (--lookback), and whether the last look was the one right after it
  const lookback = input.lookback ?? TX_WAIT_DEFAULT_LOOKBACK;
  if (!Number.isInteger(lookback) || lookback < 0 || lookback > TX_WAIT_MAX_LOOKBACK) {
    throw new HardkasCliError("TX_WAIT_USAGE", `--lookback is a whole number of chain blocks from 0 to ${TX_WAIT_MAX_LOOKBACK}, got ${String(input.lookback)}. Nothing was observed.`, {
      exitCode: HardkasExitCode.USAGE_ERROR
    });
  }
  let lookbackLookPending = false;
  let cursor: TxWaitCursor | undefined;
  let needCursor = false;
  // RPC-RESPONSE-TOO-LARGE-1: addresses whose UTXO list this wait found too large to read (each is read once)
  const tooLarge = new Set<string>();
  if (addresses.length > 0) {
    if (since !== undefined) cursor = { hash: since, origin: "since", ...(await headerDaaOf(sdk, since)) };
    else {
      const local = await localCursorOf(sdk, input.txId);
      needCursor = local === "none" || (local === "looks" && input.lookback !== undefined);
    }
  }
  for (;;) {
    try {
      if (needCursor && !cursor) {
        cursor = await sinkNow(sdk);
        since = cursor.hash;
      }
      const r = await sdk.tx.observe(input.txId, since !== undefined ? { since } : {});
      since = undefined;
      looks++;
      last = r.derived as DerivedTxStatus;
      lastObservationArtifactId = r.observation?.contentHash;
      lastError = undefined;
      const headline = stateHeadline(last);
      if (headline !== lastHeadline) {
        lastHeadline = headline;
        input.onUpdate?.(headline, last);
      }
      if (targetReached(last, input.until)) {
        const reached = last;
        const utxoView = await waitForUtxoView({
          sdk,
          txId: input.txId,
          deadline: start + input.timeoutMs,
          intervalMs: input.intervalMs,
          sleep,
          now,
          ...(addresses.length > 0 ? { addresses } : {}),
          ...(reached.acceptingBlockHash ? { acceptingBlockHash: reached.acceptingBlockHash } : {}),
          tooLarge
        });
        if (utxoView.checked && !utxoView.converged) {
          const gaps = [
            utxoView.missingOutputsFor.length > 0 ? `no output of the transaction is listed for ${utxoView.missingOutputsFor.join(", ")}` : undefined,
            utxoView.inputsStillListed.length > 0 ? `${utxoView.inputsStillListed.length} input(s) it spent are still listed for the sender` : undefined,
            utxoView.reason
          ].filter(Boolean);
          throw new HardkasCliError(
            "TX_WAIT_UTXO_VIEW_STALE",
            `${input.txId} is ${stateHeadline(reached)} according to the recorded observations, but after ${Math.round((now() - start) / 1000)}s the node's UTXO view still does not reflect it (${gaps.join("; ")}). ` +
              `Balances read from this node now would be stale; wait again, with a larger --timeout if needed.`,
            { exitCode: HardkasExitCode.RUNTIME_FAILURE }
          );
        }
        return {
          txId: input.txId,
          network,
          outcome: "reached",
          until: input.until,
          derived: reached,
          looks,
          elapsedMs: now() - start,
          ...(lastObservationArtifactId ? { lastObservationArtifactId } : {}),
          utxoView,
          ...(cursor ? { cursor } : {})
        };
      }
      const acceptedNow = ["ACCEPTED", "CONFIRMED", "FINALIZED", "REORGED"].includes(last.status);
      // RC1 · D2: the look right after a walk back scanned from a chain block below the output's DAA score; when even
      // that answer does not name the acceptance, the node's two views disagree (a reorg meanwhile, an index that trails
      // its chain): nothing is claimed and the wait ends, typed, instead of scanning forward to its timeout
      if (lookbackLookPending && !acceptedNow && cursor?.lookback) {
        throw new HardkasCliError(
          "TX_WAIT_ACCEPTED_BEFORE_CURSOR",
          `${input.txId}: the node lists its output ${cursor.lookback.outpoint} at DAA score ${cursor.lookback.outputDaaScore}, and its virtual chain from ` +
            `${cursor.hash} (DAA score ${cursor.daaScore}, reached by walking back ${cursor.lookback.steps} chain blocks from the sink) does not name its acceptance ` +
            `(${stateHeadline(last)}). The node's chain and its UTXO index disagree right now, so no state is claimed; run the wait again, or give --since <a chain block before DAA score ${cursor.lookback.outputDaaScore}>.`,
          { exitCode: HardkasExitCode.RUNTIME_FAILURE }
        );
      }
      lookbackLookPending = false;
      // INT9 · C3: not accepted in the window scanned so far — is its acceptance behind the cursor?
      if (cursor?.daaScore !== undefined && !acceptedNow) {
        const listed = await listedOutputsOf(sdk, input.txId, addresses, tooLarge).catch(() => []);
        const behind = listed.find((o) => o.blockDaaScore !== undefined && o.blockDaaScore <= BigInt(cursor!.daaScore!));
        if (behind) {
          const outputDaa = behind.blockDaaScore!;
          const cursorDaa = BigInt(cursor.daaScore);
          // RC1 · D2: a cursor this wait chose itself (the sink) is moved back, bounded, to a chain block before the
          // acceptance; an explicit --since never is, and --lookback 0 never walks
          let walk: LookbackWalk | undefined;
          if (cursor.origin === "wait-start" && lookback > 0) {
            walk = await walkBackBelow(sdk, cursor.hash, outputDaa, lookback);
            if (walk.kind === "found") {
              cursor = {
                hash: walk.hash,
                origin: "lookback",
                daaScore: walk.daaScore.toString(),
                lookback: { from: cursor.hash, fromDaaScore: cursor.daaScore, steps: walk.steps, limit: lookback, outpoint: behind.outpoint, outputDaaScore: outputDaa.toString() }
              };
              since = walk.hash;
              lookbackLookPending = true;
              input.onUpdate?.(
                `accepted before this wait started (output ${behind.outpoint} at DAA score ${outputDaa}): walked back ${walk.steps} chain block(s) to ${walk.hash} (DAA score ${walk.daaScore}); scanning the node's virtual chain from there`,
                last
              );
              continue;
            }
          }
          const how =
            cursor.origin === "since"
              ? "The wait does not move a --since cursor."
              : lookback === 0
                ? "The wait does not walk back (--lookback 0)."
                : walk?.kind === "exhausted"
                  ? `Along the node's selected chain it walked back ${walk.steps} chain blocks (--lookback ${lookback}) and the last one read, ${walk.lastHash}, is still at DAA score ${walk.lastDaaScore}.`
                  : walk?.kind === "stopped"
                    ? `Walking back stopped after ${walk.steps} chain block(s): ${walk.reason}.`
                    : "";
          const fix =
            cursor.origin === "since"
              ? `Give an earlier --since (a chain block before DAA score ${outputDaa}), or drop --since and let the wait walk back from the sink (--lookback, at most ${TX_WAIT_MAX_LOOKBACK}).`
              : `Give --since <a chain block before DAA score ${outputDaa}>, or a larger --lookback (at most ${TX_WAIT_MAX_LOOKBACK}; with --lookback the wait starts again from the node's sink).`;
          throw new HardkasCliError(
            "TX_WAIT_ACCEPTED_BEFORE_CURSOR",
            `${input.txId} was accepted before the chain block this wait scans from: the node lists its output ${behind.outpoint} at ${behind.address}, accepted at DAA score ${outputDaa}, ` +
              `and the scan starts at ${cursor.hash} (DAA score ${cursor.daaScore}, ${cursor.origin === "wait-start" ? "the node's sink when this wait started" : "--since"}), ${cursorDaa - outputDaa} DAA behind. ` +
              `${how ? `${how} ` : ""}Scanning forward cannot find that acceptance, so no state is claimed. ${fix}`,
            { exitCode: HardkasExitCode.RUNTIME_FAILURE }
          );
        }
      }
      if (last.status === "REJECTED_BY_NODE" || last.status === "CONFLICTING_OBSERVATIONS") {
        throw new HardkasCliError(
          "TX_WAIT_FAILED",
          `The derived state of ${input.txId} is ${last.status}: it cannot reach ${input.until.toUpperCase()} (${last.reasons.join(" · ")}).`,
          { exitCode: HardkasExitCode.RUNTIME_FAILURE }
        );
      }
    } catch (e: any) {
      if (e?.name === "HardkasCliError") throw e;
      // TESTNET-PORT-COLLISION-1: no endpoint chosen for this public network — waiting cannot change that, so the wait
      // ends now with the typed refusal (nothing was contacted) instead of timing out on it
      if (e?.code === "NETWORK_ENDPOINT_REQUIRED") throw e;
      // STAGE-B-2 · C3: the node cannot serve the chain from the explicit --since (unknown or pruned); waiting cannot
      // change that, and the observer recorded nothing — end now with its typed refusal
      if (e?.code === "OBSERVE_SINCE_UNAVAILABLE") throw e;
      // MAINNET / TRANSPORT / IDENTITY DECISIONS (D1, MB-06): never poll a wrong-network or insecure endpoint until timeout
      if (
        /^(MAINNET_(CONNECTION|SIGNING|BROADCAST)_DISABLED|INSECURE_TRANSPORT_FORBIDDEN|NODE_NETWORK_MISMATCH|NODE_NETWORK_UNKNOWN|NETWORK_ENDPOINT_INVALID|PUBLIC_NETWORK_BLOCKED)$/.test(
          String(e?.code ?? "")
        )
      ) {
        throw e;
      }
      lastError = `${e?.code ? `[${e.code}] ` : ""}${e?.message ?? String(e)}`;
    }
    if (now() - start >= input.timeoutMs) break;
    await sleep(input.intervalMs);
  }

  const lastState = last ? stateHeadline(last) : "nothing derived (no observation succeeded)";
  // STAGE-B-2 · C3: only when it is the cause — nothing here says where the tx is (no submission recorded, no --since)
  // and the looks have not found it — say how the scan proceeds and how to start it where the tx is.
  const noCursor =
    input.since === undefined && last !== undefined && !last.evidence.submissionArtifactId && last.status === "INSUFFICIENT_EVIDENCE";
  throw new HardkasCliError(
    "TX_WAIT_TIMEOUT",
    `Timed out after ${Math.round(input.timeoutMs / 1000)}s waiting for ${input.txId} to be ${input.until.toUpperCase()}; last derived state: ${lastState}${lastError ? `; last observer error: ${lastError}` : ""}.` +
      (noCursor
        ? addresses.length > 0
          ? ` No submission of this txId is recorded in this workspace: the looks scanned the node's virtual chain from ${cursor ? `${cursor.hash} (${cursor.origin === "wait-start" ? "its sink when this wait started" : cursor.origin === "lookback" ? "the chain block the wait walked back to" : "--since"})` : "no cursor (the node's sink could not be read)"} and did not find its acceptance, and no output of it is listed at ${addresses.join(", ")}. ` +
            `It may not be accepted yet, or its outputs there were spent: run the wait again to continue, or pass --since <a chain block before its acceptance>.`
          : ` No submission of this txId is recorded in this workspace and no --since was given, so the looks scan the node's virtual chain from its pruning point onward, each one resuming where the previous one stopped. ` +
            `Pass --since <chainBlockHash> (a chain block before the tx's acceptance) to start there, or --address <an address it pays> to start at the node's sink when the wait starts (a tx accepted after that), or run the wait again to continue.`
        : ""),
    { exitCode: HardkasExitCode.RUNTIME_FAILURE }
  );
}
