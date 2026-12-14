import { HardkasError, canonicalSompiOf } from "@hardkas/core";
import { computePskbUnsignedTxId, decodePskbPayload, exportPlanToPskbBundle } from "../pskt/pskb.js";
import { kas, printable, type MainnetReviewOutput } from "./question.js";
import { mainnetRouteWords, reviewOutputsOf } from "./send-checks.js";

/*
 * MAINNET-ONE-DOOR-1 (R-14) · what the wallet route shows on mainnet, before a wallet is asked to sign
 * (`hardkas pskt export`) and after its signatures are imported (`hardkas pskt sign --external-signed`): every output
 * of the transaction itself (amount, destination, payment or change), its inputs and its fee. It is built from data
 * HardKAS read (the transaction and the plan checked by `tx.checkMainnetWalletPlan`), never from a session file's
 * summary or a caller's text. The inputs and the fee are the plan's reading: no node is asked here. The send asks the
 * node for every input (the preflight) before its own question, which shows the fee from the node's values.
 */

/** The wallet route's review of a mainnet transaction. */
export interface MainnetWalletReview {
  readonly networkId: string;
  /** The payer: the address the plan's inputs are spent from. */
  readonly from: string;
  /** The checked plan the transaction is built from (its contentHash). */
  readonly planContentHash: string;
  /** The transaction's id (ids exclude signature scripts: the same before and after signing). */
  readonly txId: string;
  /** Every output, read from the transaction, each placed as one of the plan's payments or its change. */
  readonly outputs: readonly MainnetReviewOutput[];
  /** The transaction's inputs, one for one the plan's, and what the plan says they hold. */
  readonly inputs: { readonly count: number; readonly totalSompi: bigint };
  /** What the inputs hold above the outputs total. */
  readonly feeSompi: bigint;
}

function unreadable(why: string): HardkasError {
  const words = mainnetRouteWords("wallet");
  return new HardkasError("MAINNET_REVIEW_UNREADABLE", `${words.refusing}: the transaction cannot be shown for review (${why}). ${words.nothing}`);
}

/**
 * `txid:index` of a transaction input or a plan input, or undefined when it cannot be read. A PSKB input names
 * `previousOutpoint`, a plan input `outpoint`; kaspa-wasm's `serializeToObject()` puts the outpoint's fields on the input.
 */
function outpointKeyOf(entry: any): string | undefined {
  const o = entry?.previousOutpoint ?? entry?.outpoint ?? (typeof entry?.transactionId === "string" ? entry : undefined);
  const txid = typeof o?.transactionId === "string" ? o.transactionId.toLowerCase() : undefined;
  const index =
    typeof o?.index === "number"
      ? o.index
      : typeof o?.index === "bigint"
        ? o.index >= 0n && o.index <= 0xffffffffn
          ? Number(o.index)
          : undefined
        : typeof o?.index === "string" && /^\d{1,10}$/.test(o.index)
          ? Number(o.index)
          : undefined;
  if (txid === undefined || !/^[0-9a-f]{64}$/.test(txid) || index === undefined || !Number.isSafeInteger(index) || index < 0) return undefined;
  return `${txid}:${index}`;
}

/**
 * The review of a checked mainnet plan's transaction. The transaction is, in this order:
 *  - `transaction` (an unsigned or signed transaction as kaspa-wasm's `serializeToObject()` gives it), `txId` its id;
 *  - else the one PSKB transaction of `payload` (a PSKT session's payload: what `pskt export` hands the wallet), its id
 *    computed here;
 *  - else the PSKT built from the plan, its id computed here.
 * It must be a version 0 transaction; its inputs must be the plan's, one for one, holding what the plan says when the
 * transaction states it; its outputs are read from it, each one of the plan's payments in its place or its change.
 * Anything else, or outputs above what the inputs hold, refuses (MAINNET_REVIEW_UNREADABLE). Pure.
 */
export function reviewMainnetWalletPlan(args: {
  readonly plan: unknown;
  readonly transaction?: unknown;
  readonly txId?: string;
  readonly payload?: unknown;
}): MainnetWalletReview {
  const plan: any = args.plan;
  if (!plan || typeof plan !== "object") throw unreadable("there is no plan to read it with");
  if (args.payload !== undefined && (args.transaction !== undefined || args.txId !== undefined)) {
    throw unreadable("it was given both a transaction and a PSKT to read");
  }
  let transaction: any = args.transaction;
  let txId: string | undefined = args.txId;
  if (transaction === undefined) {
    const fromPayload = args.payload !== undefined;
    try {
      let inner: any;
      if (fromPayload) {
        const bundle = decodePskbPayload(args.payload as any);
        if (!Array.isArray(bundle) || bundle.length !== 1) throw new Error(`it holds ${Array.isArray(bundle) ? bundle.length : 0} transactions, not one`);
        inner = bundle[0];
      } else {
        inner = exportPlanToPskbBundle(plan)[0];
      }
      txId = computePskbUnsignedTxId(inner);
      transaction = inner;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      throw unreadable(fromPayload ? `the PSKT cannot be read: ${why}` : `the plan cannot be turned into the PSKT a wallet signs: ${why}`);
    }
  }
  if (typeof txId !== "string" || !/^[0-9a-f]{64}$/.test(txId)) throw unreadable("its transaction id cannot be computed");
  // a PSKB names the transaction's version in `global.txVersion` (its `global.version` is the PSKB format's); kaspa-wasm in `version`
  const txVersion = transaction?.global !== undefined ? transaction.global?.txVersion : transaction?.version;
  if (txVersion !== undefined && txVersion !== null && Number(txVersion) !== 0) {
    throw unreadable(`it is a version ${printable(txVersion, 12)} transaction; on mainnet a wallet is handed only version 0 payments`);
  }

  const planned = new Map<string, bigint>();
  const planInputs: any[] = Array.isArray(plan.inputs) ? plan.inputs : [];
  planInputs.forEach((input, i) => {
    const key = outpointKeyOf(input);
    const amount = canonicalSompiOf(input?.amountSompi);
    if (key === undefined || amount === undefined || planned.has(key)) throw unreadable(`the plan's input ${i + 1} has no readable, distinct outpoint and amount`);
    planned.set(key, amount);
  });
  const txInputs: any[] = Array.isArray(transaction?.inputs) ? transaction.inputs : [];
  if (txInputs.length === 0 || txInputs.length !== planned.size) {
    throw unreadable(`it spends ${txInputs.length} input(s) and its plan ${planned.size}`);
  }
  const seen = new Set<string>();
  let totalSompi = 0n;
  txInputs.forEach((input, i) => {
    const key = outpointKeyOf(input);
    const amount = key === undefined ? undefined : planned.get(key);
    if (key === undefined || amount === undefined || seen.has(key)) throw unreadable(`its input ${i + 1} is not one of its plan's inputs`);
    // the output an input spends, when the transaction states it (a PSKB's utxoEntry, kaspa-wasm's utxo), holds what the plan says
    const stated = input?.utxoEntry?.amount ?? input?.utxo?.amount;
    if (stated !== undefined && stated !== null && canonicalSompiOf(stated) !== amount) {
      throw unreadable(`its input ${i + 1} states another amount than its plan's`);
    }
    seen.add(key);
    totalSompi += amount;
  });

  const outputs = reviewOutputsOf(transaction, plan, "wallet");
  // each payment is the plan's payment in the same place (amount and address): the transaction is built from the plan
  const plannedOutputs: any[] = Array.isArray(plan.outputs) ? plan.outputs : [];
  outputs.forEach((o, i) => {
    if (o.role !== "payment") return;
    const p = plannedOutputs[i];
    if (canonicalSompiOf(p?.amountSompi) !== o.amountSompi || p?.address !== o.destination) {
      throw unreadable(`output ${i + 1} is not the plan's payment ${i + 1}`);
    }
  });
  const outputsTotal = outputs.reduce((sum, o) => sum + o.amountSompi, 0n);
  if (outputsTotal > totalSompi) throw unreadable(`its outputs pay ${outputsTotal} sompi and its inputs hold ${totalSompi}`);
  return {
    networkId: String(plan.networkId ?? ""),
    from: String(plan.from?.address ?? ""),
    planContentHash: String(plan.contentHash ?? ""),
    txId,
    outputs,
    inputs: { count: txInputs.length, totalSompi },
    feeSompi: totalSompi - outputsTotal
  };
}

/** The review as a person reads it. */
export function mainnetWalletReviewText(review: MainnetWalletReview, heading = "MAINNET - real funds. The transaction the wallet signs:"): string {
  const outputsTotal = review.outputs.reduce((sum, o) => sum + o.amountSompi, 0n);
  return [
    heading,
    `  Network:       ${printable(review.networkId, 60)}`,
    `  Payer:         ${printable(review.from, 120)}`,
    `  Plan:          ${printable(review.planContentHash, 64)} (planned by this user on this computer)`,
    `  Transaction:   ${review.txId}`,
    `  Inputs:        ${review.inputs.count}, holding ${kas(review.inputs.totalSompi)}, as the plan states them (the send checks them at the node)`,
    `  Outputs:       ${review.outputs.length} (read from the transaction itself)`,
    ...review.outputs.map(
      (o, i) => `    ${i + 1}. ${o.role === "change" ? "change " : "payment"} ${kas(o.amountSompi)} -> ${printable(o.destination, 200)}`
    ),
    `  Outputs total: ${kas(outputsTotal)}`,
    `  Fee:           ${kas(review.feeSompi)} = what the inputs hold above the outputs total; it goes to the miners`
  ].join("\n");
}
