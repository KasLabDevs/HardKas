import fs from "node:fs";
import path from "node:path";
import { HardkasError, HardkasSchemas, canonicalSompiOf, declaredNetworkIdOf, isMainnetNetworkId, isSimnetNetworkId, networkTypeOf } from "@hardkas/core";
import { ProjectArtifactStore, deriveTxStatus, enumerateWorkspaceArtifactsSync, submitOutcomeOf } from "@hardkas/artifacts";

export interface PaymentGuardRecipient {
  readonly address: string;
  readonly amountSompi: bigint;
}

export interface UnresolvedPaymentCheckInput {
  readonly workspaceRoot: string;
  /** Where a transaction's observations are read from. Default: the workspace's own store. */
  readonly store?: {
    listObservationsByTxId?: (txId: string) => { observations?: readonly any[] };
  } | undefined;
  readonly networkId: string;
  /**
   * The workspace config. With it, a submission recorded under another name of the same network (an alias the config
   * declares, another spelling) is seen as this network's.
   */
  readonly config?: unknown;
  readonly fromAddress: string;
  readonly recipients: readonly PaymentGuardRecipient[];
  readonly allowNewPaymentAfterUnknown?: boolean | undefined;
  /** How this caller's user lifts the refusal, as the message tells it. Default: the SDK option. */
  readonly escapeHint?: string | undefined;
  /**
   * Set by `sdk.tx.send`: the rule is asked for the transaction about to be SENT, not for a plan. A submission (or an
   * interrupted send) of that same transaction is not a conflict — sending it again is the safe retry, and the send's
   * own rule (one submission per txId) handles it. One made before `plannedAt` is not one either: it was there when
   * this transaction was planned, and the plan-time rule dealt with it (refused, or lifted by the caller's explicit
   * statement). What is left is the case the plan-time rule cannot see: a submission of this same payment made AFTER
   * this transaction was planned (another plan of it, sent meanwhile, whose outcome nobody knows). A `plannedAt` that
   * is absent or cannot be read excludes nothing.
   */
  readonly sending?: { readonly txId: string; readonly plannedAt?: unknown } | undefined;
}

const HEX64 = /^[0-9a-f]{64}$/;
const isArtifactId = (v: unknown): v is string => typeof v === "string" && HEX64.test(v);
const sameAddress = (a: unknown, b: unknown): boolean =>
  typeof a === "string" && typeof b === "string" && a.trim() !== "" && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * One spelling per network: what the config entry of that name declares (else the name itself), lower case, without
 * `kaspa-`; every mainnet spelling is `mainnet`. Undefined for a value that names nothing.
 */
function networkKey(config: unknown, name: unknown): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return undefined;
  const declared = declaredNetworkIdOf(config, name) ?? name;
  if (isMainnetNetworkId(declared)) return "mainnet";
  return declared.trim().toLowerCase().replace(/^kaspa-/, "");
}

interface StoreIndex {
  readonly signedById: Map<string, any>;
  readonly planById: Map<string, any>;
  /** label → identity → plan (the store may hold one plan at two paths). */
  readonly plansByLabel: Map<string, Map<string, any>>;
}

/** Who a transaction pays, and how much. */
export interface PaymentIdentity {
  readonly fromAddress: string;
  readonly outputs: ReadonlyArray<{ readonly address: string; readonly amountSompi: bigint }>;
}

/**
 * The payment a plan and its signed transaction make: the sender, every payment output of the plan, and the recipient
 * the signed artifact names. Undefined when neither says who pays whom.
 */
export function paymentOfPlanAndSigned(plan: any, signed: any): PaymentIdentity | undefined {
  const fromAddress = [plan?.from?.address, signed?.from?.address].find((a): a is string => typeof a === "string" && a.trim() !== "");
  const outputs: Array<{ address: string; amountSompi: bigint }> = [];
  const add = (address: unknown, amount: unknown) => {
    const amountSompi = canonicalSompiOf(amount);
    if (typeof address === "string" && address.trim() !== "" && amountSompi !== undefined) outputs.push({ address, amountSompi });
  };
  for (const o of Array.isArray(plan?.outputs) ? plan.outputs : []) add(o?.address, o?.amountSompi);
  add(plan?.to?.address, plan?.amountSompi);
  add(signed?.to?.address, signed?.amountSompi);
  if (fromAddress === undefined || outputs.length === 0) return undefined;
  return { fromAddress, outputs };
}

/**
 * Who a submission paid, and how much (`paymentOfPlanAndSigned`). The plan is found by an identity: the one the signed
 * artifact names (its lineage parent, its authorization), else the one the submission's own derived fee names — so a
 * signed artifact that is not in the store (one signed by an external wallet is written only where the user said) still
 * leads to its plan. A signed artifact that names no identity is matched to the one plan carrying its `sourcePlanId`
 * label. Undefined when nothing in the store says who paid whom.
 */
function recordedPaymentOf(sub: any, index: StoreIndex): PaymentIdentity | undefined {
  const signedId = [sub?.signedArtifactId, sub?.lineage?.parentArtifactId].find(isArtifactId);
  const signed = signedId !== undefined ? index.signedById.get(signedId) : undefined;
  const planIds = [signed?.lineage?.parentArtifactId, signed?.authorization?.planArtifactId, sub?.fee?.planArtifactId].filter(isArtifactId);
  let plan: any = planIds.map((id) => index.planById.get(id)).find((p) => p !== undefined);
  if (plan === undefined && typeof signed?.sourcePlanId === "string") {
    const labelled = index.plansByLabel.get(signed.sourcePlanId);
    if (labelled !== undefined && labelled.size === 1) plan = [...labelled.values()][0];
  }
  return paymentOfPlanAndSigned(plan, signed);
}

// ---------------------------------------------------------------------------------------------------------------------
// The note of a broadcast in progress (review of the double-payment rule, 2026-12-05).
//
// A submission is recorded once the submit call has returned or failed. Until then nothing in the workspace says a
// broadcast was started: a process ended in between (Ctrl+C while the node does not answer, a crash, a power cut), or a
// record that could not be written, left a transaction the node may hold and no trace of it, so the next plan of the
// same payment was not refused. The note closes that window: a small file written (and flushed) right before the submit
// call and removed once the submission is recorded or the request is known not to have left this process.
//
// It is a journal entry, not evidence: it lives outside the artifact store (`.hardkas/broadcast-attempts/`), has no
// content hash, and a normal send leaves none behind. A note that is still there says: a broadcast of this transaction
// was started here and its outcome was never recorded. The rule below reads it as a submission with an unknown outcome.
// ---------------------------------------------------------------------------------------------------------------------

const ATTEMPTS_DIRNAME = "broadcast-attempts";
const attemptsDir = (workspaceRoot: string): string => path.join(path.resolve(workspaceRoot), ".hardkas", ATTEMPTS_DIRNAME);

/** The note of one broadcast in progress (`noteBroadcastAttempt`): where it is, to remove it. */
export interface BroadcastAttemptNote {
  readonly file: string;
}

export interface BroadcastAttemptInput {
  readonly workspaceRoot: string;
  readonly txId: string;
  readonly networkId: string;
  readonly signedArtifactId?: string | undefined;
  readonly planArtifactId?: string | undefined;
  /** Who the transaction pays, when its plan or its signed artifact says it. */
  readonly payment?: PaymentIdentity | undefined;
  /**
   * The node's sink when the send read it, before the broadcast (the submit point a submission records): the chain block
   * a later look scans from, so an acceptance is found without the record the interrupted send never wrote.
   */
  readonly sinkHash?: string | undefined;
}

/**
 * Writes the note of a broadcast about to start, flushed to disk before it returns. Throws when it cannot be written:
 * the caller then sends nothing (a broadcast nothing would remember is the case the note exists for).
 */
export function noteBroadcastAttempt(input: BroadcastAttemptInput): BroadcastAttemptNote {
  const dir = attemptsDir(input.workspaceRoot);
  fs.mkdirSync(dir, { recursive: true });
  const named = HEX64.test(input.txId) ? input.txId : "tx";
  const file = path.join(dir, `${named}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.json`);
  const note = {
    kind: "broadcast-attempt",
    version: 1,
    txId: input.txId,
    networkId: input.networkId,
    ...(input.signedArtifactId !== undefined ? { signedArtifactId: input.signedArtifactId } : {}),
    ...(input.planArtifactId !== undefined ? { planArtifactId: input.planArtifactId } : {}),
    ...(input.payment !== undefined
      ? { from: input.payment.fromAddress, outputs: input.payment.outputs.map((o) => ({ address: o.address, amountSompi: o.amountSompi.toString() })) }
      : {}),
    ...(typeof input.sinkHash === "string" && HEX64.test(input.sinkHash) ? { sinkHash: input.sinkHash } : {}),
    startedAt: new Date().toISOString(),
    pid: process.pid
  };
  const fd = fs.openSync(file, "wx");
  let written = false;
  try {
    fs.writeFileSync(fd, `${JSON.stringify(note)}\n`, "utf8");
    fs.fsyncSync(fd);
    written = true;
  } finally {
    fs.closeSync(fd);
    // a note that could not be completed is the note of no broadcast (the caller sends nothing): it does not stay
    if (!written) {
      try {
        fs.unlinkSync(file);
      } catch {
        // nothing more can be done about it here
      }
    }
  }
  // The file's own data is flushed above. Its directory entry is flushed too where the system lets a directory be
  // opened (POSIX); on Windows it cannot be, and the file system's own journal is what keeps the entry.
  try {
    const dirFd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // best effort: the note is written either way
  }
  return { file };
}

function removeAttemptsDirIfEmpty(dir: string): void {
  try {
    fs.rmdirSync(dir); // only an empty directory goes: a normal send leaves nothing behind
  } catch {
    // other notes are there (another send in progress, or an interrupted one): they stay
  }
}

/** Removes a note: its broadcast was recorded, or its request is known not to have left this process. Never throws. */
export function clearBroadcastAttempt(note: BroadcastAttemptNote | undefined): void {
  if (note === undefined) return;
  try {
    fs.unlinkSync(note.file);
  } catch {
    // already gone
  }
  removeAttemptsDirIfEmpty(path.dirname(note.file));
}

/**
 * Removes every note of `txId`: called once a submission of it was recorded as ACCEPTED, which settles what any earlier
 * interrupted send of that same transaction left open. Never throws.
 */
export function clearSettledBroadcastAttempts(workspaceRoot: string, txId: string): void {
  if (!HEX64.test(txId)) return;
  const dir = attemptsDir(workspaceRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(`${txId}.`) || !name.endsWith(".json")) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      // gone meanwhile
    }
  }
  removeAttemptsDirIfEmpty(dir);
}

interface LeftoverAttempt {
  readonly txId: string;
  readonly file: string;
  readonly networkId: unknown;
  readonly startedAt: unknown;
  readonly payment: PaymentIdentity | undefined;
  readonly sinkHash: string | undefined;
}

/**
 * Every note still in the workspace. One that cannot be read still says a broadcast was started: its transaction is the
 * one its file name carries, and who it paid is not known.
 */
function leftoverAttempts(workspaceRoot: string): LeftoverAttempt[] {
  const dir = attemptsDir(workspaceRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
  const found: LeftoverAttempt[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    let note: any;
    try {
      note = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      note = undefined;
    }
    const txId = typeof note?.txId === "string" && HEX64.test(note.txId) ? note.txId : /^([0-9a-f]{64})\./.exec(name)?.[1];
    if (txId === undefined) continue;
    const outputs: Array<{ address: string; amountSompi: bigint }> = [];
    for (const o of Array.isArray(note?.outputs) ? note.outputs : []) {
      const amountSompi = canonicalSompiOf(o?.amountSompi);
      if (typeof o?.address === "string" && o.address.trim() !== "" && amountSompi !== undefined) outputs.push({ address: o.address, amountSompi });
    }
    const payment = typeof note?.from === "string" && note.from.trim() !== "" && outputs.length > 0 ? { fromAddress: note.from as string, outputs } : undefined;
    const sinkHash = typeof note?.sinkHash === "string" && HEX64.test(note.sinkHash) ? (note.sinkHash as string) : undefined;
    found.push({ txId, file, networkId: note?.networkId, startedAt: note?.startedAt, payment, sinkHash });
  }
  return found;
}

/**
 * The statuses that say what became of a transaction: it is on the chain, or the node refused it. REORGED is not one of
 * them: a transaction whose accepting block left the chain can be accepted again by another block.
 */
const RESOLVED_STATUSES = new Set(["ACCEPTED", "CONFIRMED", "FINALIZED", "REJECTED_BY_NODE"]);
/** For an interrupted send there is no recorded answer of the node: only having seen the transaction accepted resolves it. */
const SEEN_ACCEPTED_STATUSES = new Set(["ACCEPTED", "CONFIRMED", "FINALIZED"]);

/** What the rule looks at: a recorded submission whose outcome is unknown, or an interrupted send. */
interface OpenBroadcast {
  readonly source: "submission" | "interrupted-send";
  readonly txId: string;
  /** The names it gives its network. */
  readonly networks: readonly unknown[];
  /** When it was made (a submission's `submittedAt`, a note's `startedAt`). */
  readonly when: unknown;
  readonly payment: PaymentIdentity | undefined;
  /** The record, for a submission. */
  readonly submission?: any;
  /** The note's file, for an interrupted send. */
  readonly file?: string;
  /** The chain block a look for an interrupted send's transaction scans from, when its note has it. */
  readonly sinkHash?: string | undefined;
}

const timeOf = (v: unknown): number | undefined => {
  if (typeof v !== "string" || v.trim() === "") return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : undefined;
};

/**
 * MB-02 · Refuses planning a payment `(network, fromAddress, to, amountSompi)` while an earlier submission of that same
 * payment, made from this workspace, has an outcome nobody knows (a submit call that timed out, a lost connection, a
 * send that was interrupted before its outcome was recorded): the node may hold that transaction, and a second one built
 * on other inputs would pay twice. Lifted only by `allowNewPaymentAfterUnknown: true` (a separate second payment is
 * intended) or by what the workspace has since observed of that transaction (ACCEPTED, CONFIRMED, FINALIZED).
 *
 * With `sending`, the same question is asked for a transaction about to be sent (`sdk.tx.send`): see the option.
 *
 * It fails closed (review of the mainnet branch, R-2):
 *  - a submission record that no longer verifies is read all the same: what it says may still be true;
 *  - a submission whose signed artifact is not in the store is followed to its plan through the plan identity its fee
 *    names; when nothing says which payment it was, it may be this one: on mainnet that refuses too (on a test network
 *    it does not, or one such record would stop every later plan of the workspace);
 *  - a send that left its note and no record (`noteBroadcastAttempt`) counts as a submission with an unknown outcome,
 *    until a submission of that transaction is recorded as accepted or the workspace has seen it accepted;
 *  - the network is compared by what each name declares, not by its spelling, and on mainnet the addresses decide;
 *  - observations are read from the workspace's own store when the caller hands none;
 *  - REORGED does not lift it.
 */
export function assertNoUnresolvedPaymentConflict(input: UnresolvedPaymentCheckInput): void {
  const sending = input.sending;
  if (sending === undefined && input.allowNewPaymentAfterUnknown === true) return;
  const index: StoreIndex = { signedById: new Map(), planById: new Map(), plansByLabel: new Map() };
  const unknownSubmissions: any[] = [];
  /** Transactions a submission of which is recorded as accepted: what an interrupted send of them left open is settled. */
  const acceptedTxIds = new Set<string>();
  /** Transactions with a recorded unknown submission: the record speaks for them, their notes add nothing. */
  const unknownTxIds = new Set<string>();

  for (const entry of enumerateWorkspaceArtifactsSync(input.workspaceRoot)) {
    const a: any = entry.artifact;
    if (!a || typeof a !== "object") continue;
    const schema = a.schema;
    if (schema === HardkasSchemas.TxPlan || schema === HardkasSchemas.TxPlanV1) {
      if (typeof a.contentHash !== "string") continue;
      index.planById.set(a.contentHash, a);
      if (typeof a.planId === "string") {
        const labelled = index.plansByLabel.get(a.planId) ?? new Map<string, any>();
        labelled.set(a.contentHash, a);
        index.plansByLabel.set(a.planId, labelled);
      }
    } else if (schema === HardkasSchemas.SignedTx || schema === HardkasSchemas.SignedTxV1) {
      if (typeof a.contentHash === "string") index.signedById.set(a.contentHash, a);
    } else if (schema === HardkasSchemas.TxSubmissionV1) {
      // every submission whose outcome is not known, whether or not its record still verifies and whatever name it
      // gives its network (both are decided below, where the payment it made is known)
      const outcome = submitOutcomeOf(a.submitResult);
      if (outcome === "unknown") {
        unknownSubmissions.push(a);
        if (typeof a.txId === "string") unknownTxIds.add(a.txId);
      } else if (outcome === "accepted" && typeof a.txId === "string") {
        acceptedTxIds.add(a.txId);
      }
    }
  }

  const open: OpenBroadcast[] = unknownSubmissions.map((sub) => ({
    source: "submission" as const,
    txId: typeof sub.txId === "string" ? sub.txId : "",
    networks: [sub.networkId, sub.execution?.network],
    when: sub.submittedAt ?? sub.createdAt,
    payment: recordedPaymentOf(sub, index),
    submission: sub
  }));
  for (const attempt of leftoverAttempts(input.workspaceRoot)) {
    if (acceptedTxIds.has(attempt.txId) || unknownTxIds.has(attempt.txId)) continue;
    open.push({
      source: "interrupted-send",
      txId: attempt.txId,
      networks: [attempt.networkId],
      when: attempt.startedAt,
      payment: attempt.payment,
      file: attempt.file,
      sinkHash: attempt.sinkHash
    });
  }
  if (open.length === 0) return;

  const plannedKey = networkKey(input.config, input.networkId);
  // mainnet addresses name their network by themselves (`kaspa:`; the simulator's `kaspa:sim_` identities are not planned here)
  const plannedOnMainnet = plannedKey === "mainnet" || /^kaspa:(?!sim_)/i.test(input.fromAddress.trim());
  const observationsOf = (txId: string): unknown[] => {
    try {
      const store =
        input.store && typeof input.store.listObservationsByTxId === "function" ? input.store : new ProjectArtifactStore(input.workspaceRoot);
      return [...(store.listObservationsByTxId!(txId).observations ?? [])];
    } catch {
      return []; // what cannot be read resolves nothing
    }
  };
  const escape = input.escapeHint ?? "pass allowNewPaymentAfterUnknown: true to tx.plan";
  // A local chain can be thrown away while the workspace keeps its records (`hardkas localnet reset`): then nothing will
  // ever show the old transaction accepted, and only the explicit statement lifts the refusal. The message says so.
  const plannedDeclared = declaredNetworkIdOf(input.config, input.networkId) ?? input.networkId;
  const localChain = isSimnetNetworkId(plannedDeclared) || networkTypeOf(plannedDeclared) === "devnet";
  const plannedAt = sending !== undefined ? timeOf(sending.plannedAt) : undefined;

  for (const one of open) {
    if (sending !== undefined) {
      // the transaction being sent: sending it again is the safe retry (one submission per txId handles it)
      if (one.txId !== "" && one.txId === sending.txId) continue;
      // made before this transaction was planned: the plan-time rule dealt with it. A time that cannot be read is not
      // "before": it is kept.
      const when = timeOf(one.when);
      if (plannedAt !== undefined && when !== undefined && when < plannedAt) continue;
    }

    const recordedKeys = one.networks.map((n) => networkKey(input.config, n)).filter((k): k is string => k !== undefined);
    // a record that names its network, and names another one (a record that names none may be this network's)
    const recordedElsewhere = recordedKeys.length > 0 && (plannedKey === undefined || !recordedKeys.includes(plannedKey));

    const payment = one.payment;
    let matching: PaymentGuardRecipient | undefined;
    if (payment !== undefined) {
      if (!sameAddress(payment.fromAddress, input.fromAddress)) continue;
      matching = input.recipients.find((r) => payment.outputs.some((o) => sameAddress(o.address, r.address) && o.amountSompi === r.amountSompi));
      if (matching === undefined) continue;
      // The same sender paying the same recipient the same amount. On mainnet that settles it; elsewhere two networks
      // can share an address prefix (testnet-10, testnet-12), so a record that names another network is that network's.
      if (recordedElsewhere && !plannedOnMainnet) continue;
    } else if (recordedElsewhere || !plannedOnMainnet) {
      // Nothing in the store says which payment this submission made. On mainnet it may be this one, and that refuses
      // (below). On a test network it does not: a send of any kind (a covenant spend, a contract call) whose record
      // names no plan would otherwise stop every later plan of the workspace, for funds that are not money.
      continue;
    }

    const derived = deriveTxStatus({
      txId: one.txId,
      submission: one.source === "submission" ? one.submission : undefined,
      observations: one.txId !== "" ? observationsOf(one.txId) : []
    });
    if ((one.source === "submission" ? RESOLVED_STATUSES : SEEN_ACCEPTED_STATUSES).has(derived.status)) continue;

    const named = one.txId !== "" ? one.txId : "(no transaction id)";
    const isSend = sending !== undefined;
    const fromSubmission = one.source === "submission";
    // What the other broadcast is and what is not known of it, in one sentence whichever kind it is.
    const ofThisPayment = matching !== undefined ? " of this same payment" : "";
    let what: string;
    if (fromSubmission) {
      const submissionId = typeof one.submission?.contentHash === "string" && one.submission.contentHash !== "" ? one.submission.contentHash : "(no identity)";
      const after = !isSend ? "" : plannedAt !== undefined ? ", made after this transaction was planned," : ", which may have been made after this transaction was planned,";
      what = `${isSend ? "submission" : "earlier submission"} ${submissionId} (txId ${named})${ofThisPayment}${after} has an unresolved unknown outcome (${derived.status})`;
    } else {
      const after = !isSend ? "" : plannedAt !== undefined ? ", started after this transaction was planned," : ", which may have started after this transaction was planned,";
      what =
        `${isSend ? "a send" : "an earlier send"}${ofThisPayment} (transaction ${named})${after} left no record of its outcome: ` +
        "it was interrupted once the broadcast may have started, or it is still running";
    }
    // An interrupted send left no submission: nothing names its network nor where the node's chain stood, so the look is
    // told both — the chain block its note kept, else the sender's address (whose recent history the look reads first).
    const lookCommand = fromSubmission
      ? `hardkas tx status ${named}`
      : `hardkas tx status ${named} --network ${input.networkId} ` + (one.sinkHash !== undefined ? `--since ${one.sinkHash}` : `--address ${input.fromAddress}`);
    const look =
      `Look first: ${lookCommand} (from code: sdk.tx.observe). ` +
      (isSend
        ? `If it shows that transaction accepted, the payment is made, and sending this one would pay a second time. If a separate second payment is what you want, plan it again and say so (${escape}).`
        : `Once this workspace has seen that transaction accepted, the payment is made and this refusal ends by itself: planning it again then pays a second time. If a separate second payment is what you want now, ${escape}.`) +
      (localChain
        ? ` (If this local network was reset since that ${fromSubmission ? "submission" : "send"}, its chain is gone and nothing will show the transaction accepted: only that statement lifts the refusal.)`
        : "") +
      (isSend ? " Nothing was sent or recorded." : " Nothing was planned.");
    const metadata = {
      phase: isSend ? "send" : "plan",
      source: one.source,
      txId: one.txId !== "" ? one.txId : one.submission?.txId,
      ...(fromSubmission ? { submissionArtifactId: one.submission?.contentHash } : { attemptNote: one.file }),
      status: derived.status,
      from: input.fromAddress
    };
    if (matching !== undefined) {
      const subject = isSend
        ? `Refusing to send transaction ${sending.txId} (${input.fromAddress} -> ${matching.address}, ${matching.amountSompi} sompi on ${input.networkId})`
        : `Refusing to plan a new payment (${input.fromAddress} -> ${matching.address}, ${matching.amountSompi} sompi on ${input.networkId})`;
      throw new HardkasError(
        "PAYMENT_OUTCOME_UNRESOLVED",
        `${subject}: ${what}. The node may hold that transaction, and ${isSend ? "this one" : "a second one"} would pay twice. ${look}`,
        { metadata: { reason: "same-payment", ...metadata, to: matching.address, amountSompi: matching.amountSompi.toString() } }
      );
    }
    const subject = isSend
      ? `Refusing to send transaction ${sending.txId} from ${input.fromAddress} on ${input.networkId}`
      : `Refusing to plan a payment from ${input.fromAddress} on ${input.networkId}`;
    throw new HardkasError(
      "PAYMENT_OUTCOME_UNRESOLVED",
      `${subject}: ${what}, and ` +
        (fromSubmission ? "neither its signed transaction nor its plan is in this workspace's store" : "its note does not say who it paid") +
        `, so HardKAS cannot tell whether it is this payment. ${look}`,
      { metadata: { reason: "unidentified-payment", ...metadata } }
    );
  }
}
