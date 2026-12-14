import crypto from "node:crypto";
import { HardkasError, MAINNET_CONFIRMATION_REQUIRED, formatSompiToKas } from "@hardkas/core";
import { openConsoleDevice } from "./console-device.js";
import { MAINNET_QUESTION_TIMEOUT_MS } from "./limits.js";

/*
 * MAINNET-ONE-DOOR-1 · the question of a mainnet send and the approval it issues. Internal to the SDK (not exported from
 * the package): `tx.send` builds the review from data it verified (the transaction read once from its frozen copy, the
 * plan from the store, the node's own UTXO entries), asks at the console device (console-device.ts), and redeems the
 * approval right before its own submit. Nothing the caller words is printed.
 */

/** One output as the review shows it: read from the transaction itself, its role from the plan it was checked against. */
export interface MainnetReviewOutput {
  readonly amountSompi: bigint;
  /** The output's address on mainnet, or `script <hex>` when its script is not a standard address. */
  readonly destination: string;
  readonly role: "payment" | "change";
}

/** What the person reads before answering. Every value is HardKAS's own reading, never the caller's text. */
export interface MainnetSendReview {
  readonly txId: string;
  /** The network the node named on the connection the send will use (its getServerInfo and getBlockDagInfo agree). */
  readonly networkId: string;
  /** The node's endpoint, without credentials. */
  readonly endpoint: string;
  /** The plan the transaction was checked against (its contentHash), authored by this user on this computer. */
  readonly planContentHash: string;
  readonly outputs: readonly MainnetReviewOutput[];
  /** The inputs and what they hold, as the node lists them now (the preflight's reading). */
  readonly inputs: { readonly count: number; readonly totalSompi: bigint };
}

/** What an approval is bound to; the submit compares every field with what it is about to send. */
export interface MainnetSendBinding {
  readonly txId: string;
  /** sha256 of the transaction exactly as it will be sent (signature scripts included): payloadDigestOf. */
  readonly payloadDigest: string;
  readonly planContentHash: string;
  readonly networkId: string;
  readonly endpoint: string;
}

/** An approval this module issued after the person typed the code; good for one submit of exactly its binding. */
export interface MainnetSendApproval extends MainnetSendBinding {
  readonly kind: "mainnetSendApproval";
  readonly approvedAt: string;
}

/** Every approval this module issued, by identity, and whether it was used. Module-private. */
const issued = new WeakMap<object, { used: boolean }>();

/** Values in a stable form: object keys sorted, bigints as decimal text marked as such. */
function canonical(value: unknown): unknown {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) out[key] = canonical((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** sha256 of the transaction's plain data (every field, signature scripts included), in a stable form. */
export function payloadDigestOf(plainTransaction: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(canonical(plainTransaction))).digest("hex");
}

/** An amount as a review shows it: KAS and sompi. */
export function kas(sompi: bigint): string {
  return `${formatSompiToKas(sompi)} KAS (${sompi} sompi)`;
}

/** A text as one run of printable ASCII, cut to `max`: it cannot redraw, reorder or hide what HardKAS printed. */
export function printable(text: unknown, max: number): string {
  const s = String(text).replace(/\s+/g, " ").replace(/[^\x20-\x7e]/g, "?").trim();
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

/** The review a person reads (exported for tests: what the console shows). */
export function mainnetReviewText(review: MainnetSendReview, columns = 80): string {
  const width = Math.max(40, columns);
  const outputsTotal = review.outputs.reduce((sum, o) => sum + o.amountSompi, 0n);
  const fee = review.inputs.totalSompi - outputsTotal;
  const lines = [
    "",
    "MAINNET SEND - real funds. Review before you confirm.",
    `  Network:       ${printable(review.networkId, width - 17)} (as the node says, on the connection this send uses)`,
    `  Node:          ${printable(review.endpoint, width - 17)}`,
    `  Plan:          ${review.planContentHash} (planned by this user on this computer)`,
    `  Transaction:   ${review.txId}`,
    `  Inputs:        ${review.inputs.count}, holding ${kas(review.inputs.totalSompi)}, as the node lists them now`,
    `  Outputs:       ${review.outputs.length} (read from the signed transaction itself)`,
    ...review.outputs.map(
      (o, i) => `    ${i + 1}. ${o.role === "change" ? "change " : "payment"} ${kas(o.amountSompi)} -> ${printable(o.destination, 200)}`
    ),
    `  Outputs total: ${kas(outputsTotal)}`,
    `  Fee:           ${kas(fee)} = what the inputs hold above the outputs total; it goes to the miners`,
    "  A transaction that was sent cannot be recalled.",
    ""
  ];
  return lines.join("\n");
}

function refusal(why: string, metadata: Record<string, unknown>): HardkasError {
  return new HardkasError(MAINNET_CONFIRMATION_REQUIRED, `${why} Nothing was sent or recorded.`, { metadata });
}

/** One question at a time on the one console (a dev server may be asked for two sends at once). */
let queue: Promise<unknown> = Promise.resolve();
/** The code of the last question: the next one never repeats it, so a late answer to it confirms nothing. */
let lastCode: string | undefined;

/**
 * Asks at this computer's console device whether `review`'s transaction may be sent to mainnet. Only the six-digit code
 * the question shows (drawn for it) confirms; anything else, a closed console or the time limit refuses
 * (MAINNET_CONFIRMATION_REQUIRED), and the console is told so. Returns the approval for `binding`, once.
 */
export async function askMainnetSendAtConsole(review: MainnetSendReview, binding: MainnetSendBinding): Promise<MainnetSendApproval> {
  if (review.txId !== binding.txId || review.planContentHash !== binding.planContentHash || review.networkId !== binding.networkId) {
    throw refusal(`the review of transaction ${binding.txId} does not describe what it would approve.`, { txId: binding.txId, reason: "inconsistent_review" });
  }
  const outputsTotal = review.outputs.reduce((sum, o) => sum + o.amountSompi, 0n);
  if (review.inputs.totalSompi < outputsTotal) {
    throw refusal(
      `transaction ${binding.txId}: the node lists inputs holding ${review.inputs.totalSompi} sompi, less than the ${outputsTotal} sompi its outputs pay.`,
      { txId: binding.txId, reason: "inputs_below_outputs" }
    );
  }
  const run = queue.then(
    () => ask(review, binding),
    () => ask(review, binding)
  );
  queue = run.catch(() => undefined);
  return run;
}

async function ask(review: MainnetSendReview, binding: MainnetSendBinding): Promise<MainnetSendApproval> {
  let device: Awaited<ReturnType<typeof openConsoleDevice>>;
  try {
    device = await openConsoleDevice();
  } catch (e) {
    throw refusal(
      `sending transaction ${binding.txId} to mainnet needs a person at this computer's console, and it could not be reached (${e instanceof Error ? e.message : String(e)}). ` +
        "Send it from a terminal with `hardkas tx send <signed.json>`.",
      { txId: binding.txId, reason: "no_console" }
    );
  }
  let code: string;
  do {
    code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  } while (code === lastCode);
  lastCode = code;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`no answer within ${Math.round(MAINNET_QUESTION_TIMEOUT_MS / 1000)} s`)),
    MAINNET_QUESTION_TIMEOUT_MS
  );
  // the device is released however the question ends (an answer, the time limit, a console that went away): a question
  // that lapsed must not keep the console open in a process that goes on (the dev server)
  try {
    let answer: string;
    try {
      device.write(mainnetReviewText(review, device.columns));
      device.write(`Type ${code} to send this transaction to MAINNET (anything else cancels): `);
      answer = await device.readLine(controller.signal);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      device.write(`\nNOT CONFIRMED: ${why}. Nothing was sent; this question is closed, and what is typed now answers nothing.\n`);
      throw refusal(`transaction ${binding.txId} was not confirmed for mainnet: ${why}.`, { txId: binding.txId, reason: "not_answered" });
    } finally {
      clearTimeout(timer);
    }
    if (answer.trim() !== code) {
      device.write(`NOT CONFIRMED: the answer was not ${code}. Nothing was sent.\n`);
      throw refusal(`transaction ${binding.txId} was not confirmed for mainnet: the answer was not the code the question showed.`, {
        txId: binding.txId,
        reason: "declined"
      });
    }
    device.write("Confirmed. HardKAS checks the node once more, then sends it.\n");
  } finally {
    device.close();
  }
  const approval: MainnetSendApproval = Object.freeze({
    kind: "mainnetSendApproval" as const,
    ...binding,
    approvedAt: new Date().toISOString()
  });
  issued.set(approval, { used: false });
  return approval;
}

/**
 * Uses up `approval` for a submit of exactly `actual`: issued by this module, not used yet, and bound to the same
 * transaction (id and every byte of it), plan, network and endpoint. Throws MAINNET_CONFIRMATION_REQUIRED otherwise
 * (nothing sent). It can only take a permission away.
 */
export function redeemMainnetSendApproval(approval: unknown, actual: MainnetSendBinding): void {
  const state = approval !== null && typeof approval === "object" ? issued.get(approval) : undefined;
  const txId = actual.txId;
  if (state === undefined) throw refusal(`transaction ${txId} has no approval this process issued for it.`, { txId, reason: "not_issued" });
  if (state.used) throw refusal(`the approval for transaction ${txId} was already used for one submit.`, { txId, reason: "used" });
  const bound = approval as MainnetSendApproval;
  const differs = (["txId", "payloadDigest", "planContentHash", "networkId", "endpoint"] as const).filter((k) => bound[k] !== actual[k]);
  if (differs.length > 0) {
    state.used = true;
    throw refusal(`what is about to be sent is not what was approved (${differs.join(", ")} changed).`, { txId, reason: "binding_mismatch", differs });
  }
  state.used = true;
}
