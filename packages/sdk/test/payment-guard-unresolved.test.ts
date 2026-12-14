import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asNetworkId, systemRuntimeContext } from "@hardkas/core";
import {
  CURRENT_HASH_VERSION,
  calculateContentHash,
  checkArtifactIdentity,
  createTxObservationArtifact,
  deriveObserverId,
  enumerateWorkspaceArtifactsSync
} from "@hardkas/artifacts";
import { assertNoUnresolvedPaymentConflict } from "../src/index.js";
import { clearBroadcastAttempt, clearSettledBroadcastAttempts, noteBroadcastAttempt, paymentOfPlanAndSigned } from "../src/payment-guard.js";

// MB-02 (review of the mainnet branch, R-2) · the rule that refuses planning a payment again while an earlier
// submission of it has an outcome nobody knows. Each case below is one way the rule used to let the second payment
// through; the records are written by hand into a throwaway workspace store, as HardKAS writes them.

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const hex = (byte: string) => byte.repeat(32);
const FROM = `kaspatest:${"q".repeat(61)}`;
const TO = `kaspatest:${"p".repeat(61)}`;
const OTHER = `kaspatest:${"z".repeat(61)}`;
const MAIN_FROM = `kaspa:${"q".repeat(61)}`;
const MAIN_TO = `kaspa:${"p".repeat(61)}`;
const TX = hex("a1");
const KAS = 100_000_000n;

let ws: string;
let n = 0;
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-payment-guard-"));
  tmpDirs.push(ws);
  n = 0;
});

function seal<T extends Record<string, any>>(artifact: T): T & { contentHash: string } {
  const a: any = artifact;
  a.contentHash = calculateContentHash(a, CURRENT_HASH_VERSION);
  if (a.lineage) a.lineage.artifactId = a.contentHash;
  return a;
}

function store(subDir: string, artifact: unknown): string {
  const dir = path.join(ws, ".hardkas", "artifacts", subDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${String(++n).padStart(3, "0")}.json`);
  fs.writeFileSync(file, JSON.stringify(artifact, null, 2));
  return file;
}

const base = (schema: string, networkId: string) => ({
  schema,
  hardkasVersion: "1.0.2",
  version: "1.0.0-alpha",
  hashVersion: CURRENT_HASH_VERSION,
  networkId,
  mode: "rpc",
  createdAt: "2026-12-05T00:00:00.000Z"
});

function plan(args: { networkId?: string; from?: string; outputs: Array<[string, bigint]> }) {
  const p: any = seal({
    ...base("hardkas.txPlan", args.networkId ?? "testnet-10"),
    from: { address: args.from ?? FROM },
    to: { address: args.outputs[0]![0] },
    amountSompi: args.outputs[0]![1].toString(),
    outputs: args.outputs.map(([address, amount]) => ({ address, amountSompi: amount.toString() }))
  });
  p.planId = `plan-${p.contentHash.slice(0, 16)}`;
  return p;
}

function signed(p: any, options: { namesPlanBy?: "lineage" | "label" } = {}) {
  return seal({
    ...base("hardkas.signedTx", p.networkId),
    from: p.from,
    to: p.to,
    amountSompi: p.amountSompi,
    sourcePlanId: p.planId,
    txId: TX,
    ...(options.namesPlanBy === "label" ? {} : { lineage: { artifactId: "", parentArtifactId: p.contentHash, lineageId: p.contentHash, rootArtifactId: p.contentHash, sequence: 2 } })
  });
}

function submission(args: { networkId?: string; signedId: string; planId?: string; submitResult?: Record<string, unknown>; txId?: string; submittedAt?: string }) {
  return seal({
    ...base("hardkas.txSubmission.v1", args.networkId ?? "testnet-10"),
    ...(args.submittedAt !== undefined ? { submittedAt: args.submittedAt } : {}),
    signedArtifactId: args.signedId,
    txId: args.txId ?? TX,
    submitResult: args.submitResult ?? { accepted: false, error: "RPC request timed out after 30000 ms" },
    ...(args.planId
      ? { fee: { status: "derived", method: "inputs-minus-outputs", inputsSompi: "200000000", outputsSompi: "199990000", feeSompi: "10000", inputCount: 1, outputCount: 2, planArtifactId: args.planId } }
      : {}),
    lineage: { artifactId: "", parentArtifactId: args.signedId, lineageId: args.signedId, rootArtifactId: args.signedId, sequence: 3 }
  });
}

const OBSERVER = deriveObserverId({ kind: "rpc", target: "testnet-10", locator: "ws://node.test:17210" });
function observation(finding: Record<string, unknown>, sinkBlue: bigint, txId = TX) {
  return createTxObservationArtifact(
    {
      networkId: asNetworkId("testnet-10") as any,
      mode: "rpc",
      subject: { txId },
      observer: {
        observerId: OBSERVER,
        kind: "rpc",
        networkId: asNetworkId("testnet-10") as any,
        serverVersion: "2.1.0",
        capabilities: { reorgAware: true },
        description: "observation obtained through the configured RPC observer"
      },
      point: { virtualDaaScore: sinkBlue.toString(), sinkHash: hex("f0"), sinkBlueScore: sinkBlue.toString() },
      finding,
      evidence: [{ method: "test", params: {}, responseDigest: "0".repeat(64) }]
    } as any,
    { ...systemRuntimeContext, clock: { now: () => 1_700_000_000_000 + Number(sinkBlue) } } as any
  );
}
const acceptedBy = (block: string, sinkBlue: bigint, depth: bigint) =>
  observation({ type: "chain_accepted", acceptingBlockHash: block, acceptingBlueScore: (sinkBlue - depth).toString(), confirmationsBlue: depth.toString() }, sinkBlue);

/**
 * What the rule decides for a payment, as { code, reason, … } of its refusal, or "planned". With `sending`, the rule is
 * asked for a transaction about to be sent (as `sdk.tx.send` asks it), and "planned" then reads "nothing refuses it".
 */
function decide(input: {
  networkId?: string;
  from?: string;
  to?: string;
  amount?: bigint;
  config?: unknown;
  allow?: boolean;
  recipients?: Array<[string, bigint]>;
  escapeHint?: string;
  sending?: { txId: string; plannedAt?: unknown };
}) {
  try {
    assertNoUnresolvedPaymentConflict({
      workspaceRoot: ws,
      networkId: input.networkId ?? "testnet-10",
      ...(input.config !== undefined ? { config: input.config } : {}),
      fromAddress: input.from ?? FROM,
      recipients: (input.recipients ?? [[input.to ?? TO, input.amount ?? KAS]]).map(([address, amountSompi]) => ({ address, amountSompi })),
      ...(input.allow ? { allowNewPaymentAfterUnknown: true } : {}),
      ...(input.escapeHint ? { escapeHint: input.escapeHint } : {}),
      ...(input.sending ? { sending: input.sending } : {})
    });
    return "planned";
  } catch (e: any) {
    return { code: e?.code, reason: e?.metadata?.reason, source: e?.metadata?.source, phase: e?.metadata?.phase, message: String(e?.message) };
  }
}
const SAME = { code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment" };
const UNIDENTIFIED = { code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "unidentified-payment" };

/** The usual store after a send whose outcome nobody knows: the plan, the signed artifact, the submission. */
function unknownSend(args: { networkId?: string; from?: string; outputs?: Array<[string, bigint]>; keepSigned?: boolean; feeNamesPlan?: boolean } = {}) {
  const p = plan({ ...(args.networkId ? { networkId: args.networkId } : {}), ...(args.from ? { from: args.from } : {}), outputs: args.outputs ?? [[TO, KAS]] });
  const s = signed(p);
  const sub = submission({ ...(args.networkId ? { networkId: args.networkId } : {}), signedId: s.contentHash, ...(args.feeNamesPlan === false ? {} : { planId: p.contentHash }) });
  store("plans", p);
  const signedFile = args.keepSigned === false ? undefined : store("signed", s);
  const submissionFile = store("receipts", sub);
  return { p, s, sub, signedFile, submissionFile };
}

describe("MB-02 · a payment is not planned again while an earlier submission of it has an unknown outcome", () => {
  it("the rule itself: the same payment is refused; another amount, recipient or sender is planned; the explicit option plans", () => {
    expect(decide({})).toBe("planned"); // an empty workspace
    unknownSend();
    expect(decide({})).toMatchObject(SAME);
    expect(decide({ amount: KAS + 1n })).toBe("planned");
    expect(decide({ to: OTHER })).toBe("planned");
    expect(decide({ from: OTHER })).toBe("planned");
    expect(decide({ allow: true })).toBe("planned");
    const refusal = decide({}) as { message: string };
    expect(refusal.message).toContain(`hardkas tx status ${TX}`);
    expect(refusal.message).toContain("pass allowNewPaymentAfterUnknown: true to tx.plan");
    expect((decide({ escapeHint: "plan it with --the-flag" }) as { message: string }).message).toContain("plan it with --the-flag");
    // a public network's transaction can always be looked for; the note about a reset is for local chains only
    expect(refusal.message).not.toContain("local network was reset");
    expect(refusal.message.endsWith(" Nothing was planned.")).toBe(true);
  });

  it("on a local chain the refusal also says what a reset means: nothing will show the old transaction accepted", () => {
    const SIM_FROM = `kaspasim:${"q".repeat(61)}`;
    const SIM_TO = `kaspasim:${"p".repeat(61)}`;
    unknownSend({ networkId: "simnet", from: SIM_FROM, outputs: [[SIM_TO, KAS]] });
    const refusal = decide({ networkId: "simnet", from: SIM_FROM, to: SIM_TO }) as { code: string; reason: string; message: string };
    expect(refusal).toMatchObject(SAME);
    expect(refusal.message).toContain("If this local network was reset since that submission");
    expect(refusal.message.endsWith(" Nothing was planned.")).toBe(true);
    // an alias the config declares as a local network gets the note too
    const config = { networks: { local: { network: "simnet" } } };
    expect((decide({ networkId: "local", config, from: SIM_FROM, to: SIM_TO }) as { message: string }).message).toContain("If this local network was reset");
    expect(decide({ networkId: "simnet", from: SIM_FROM, to: SIM_TO, allow: true })).toBe("planned");
  });

  it("a submission the node accepted or rejected is not an unknown outcome: the payment is planned", () => {
    const p = plan({ outputs: [[TO, KAS]] });
    const s = signed(p);
    store("plans", p);
    store("signed", s);
    store("receipts", submission({ signedId: s.contentHash, planId: p.contentHash, submitResult: { accepted: true, transactionId: TX } }));
    store("receipts", submission({ signedId: s.contentHash, planId: p.contentHash, txId: hex("a2"), submitResult: { accepted: false, error: `Rejected transaction ${hex("a2")}: fee too low` } }));
    expect(decide({})).toBe("planned");
  });

  it("R-2 · the signed artifact is not in the store (signed by an external wallet, written only where the user said): the plan is found through the submission's fee", () => {
    unknownSend({ keepSigned: false });
    expect(decide({})).toMatchObject(SAME);
    expect(decide({ amount: 2n * KAS })).toBe("planned");
  });

  it("R-2 · neither the signed artifact nor the plan can be found: on mainnet it may be this payment, so it is refused; a record of another network is not", () => {
    const s = signed(plan({ networkId: "mainnet", from: MAIN_FROM, outputs: [[MAIN_TO, KAS]] }));
    store("receipts", submission({ networkId: "mainnet", signedId: s.contentHash }));
    // every mainnet payment of the workspace is in doubt, whoever pays and whatever the amount
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toMatchObject(UNIDENTIFIED);
    expect(decide({ networkId: "mainnet", from: MAIN_TO, to: MAIN_FROM, amount: 7n })).toMatchObject(UNIDENTIFIED);
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO, allow: true })).toBe("planned");
    // a test network's payments are not stopped by a mainnet record
    expect(decide({ networkId: "testnet-10" })).toBe("planned");
  });

  it("on a test network a record that names no payment stops nothing: only a recognised same payment is refused there", () => {
    // e.g. a covenant spend whose submission was recorded with an unknown outcome: no plan, no signed artifact in the store
    const s = signed(plan({ outputs: [[TO, KAS]] }));
    store("receipts", submission({ signedId: s.contentHash }));
    expect(decide({})).toBe("planned");
    expect(decide({ from: OTHER, amount: 7n })).toBe("planned");
    // a mainnet payment planned in the same workspace: that record is another network's
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toBe("planned");
    // a record that names no network at all may be mainnet's
    const unnamed: any = { ...submission({ signedId: hex("c3"), txId: hex("c4") }) };
    delete unnamed.networkId;
    store("receipts", unnamed);
    expect(decide({})).toBe("planned");
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toMatchObject(UNIDENTIFIED);
  });

  it("R-2 · a submission record that no longer verifies is read all the same", () => {
    const { submissionFile } = unknownSend();
    const edited = JSON.parse(fs.readFileSync(submissionFile, "utf8"));
    edited.submitResult.error = "RPC request timed out after 30001 ms"; // changed after it was written: its identity no longer verifies
    fs.writeFileSync(submissionFile, JSON.stringify(edited));
    expect(checkArtifactIdentity(edited).ok).toBe(false);
    expect(decide({})).toMatchObject(SAME);
  });

  it("R-2 · the network is what each name declares, not its spelling", () => {
    unknownSend({ networkId: "kaspa-testnet-10" });
    expect(decide({ networkId: "testnet-10" })).toMatchObject(SAME);
    expect(decide({ networkId: "TESTNET-10" })).toMatchObject(SAME);
    // an alias the config declares as that network, on either side
    const config = { networks: { tn: { network: "testnet-10" }, other: { network: "testnet-12" } } };
    expect(decide({ networkId: "tn", config })).toMatchObject(SAME);
    // two testnets share the address prefix: a record of testnet-10 does not stop the same payment on testnet-12
    expect(decide({ networkId: "testnet-12" })).toBe("planned");
    expect(decide({ networkId: "other", config })).toBe("planned");
  });

  it("R-2 · on mainnet the addresses decide: a record under a name the config no longer declares still stops the payment", () => {
    unknownSend({ networkId: "prod", from: MAIN_FROM, outputs: [[MAIN_TO, KAS]] });
    // "prod" declared mainnet when the record was written; the config handed now does not know the name
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toMatchObject(SAME);
    expect(decide({ networkId: "kaspa-mainnet", from: MAIN_FROM, to: MAIN_TO })).toMatchObject(SAME);
    expect(decide({ networkId: "prod", from: MAIN_FROM, to: MAIN_TO, config: { networks: { prod: { network: "mainnet" } } } })).toMatchObject(SAME);
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO, amount: 3n * KAS })).toBe("planned");
  });

  it("R-2 · a signed artifact that names its plan only by its label still leads to it: every recipient of the plan is compared", () => {
    const p = plan({ outputs: [[TO, KAS], [OTHER, 5n * KAS]] });
    const s = signed(p, { namesPlanBy: "label" });
    store("plans", p);
    store("", p); // the same plan at a second path of the store (the `tx plan` copy): still one plan
    store("signed", s);
    store("receipts", submission({ signedId: s.contentHash }));
    // the second recipient is in the plan only (the signed artifact's header names the first)
    expect(decide({ to: OTHER, amount: 5n * KAS })).toMatchObject(SAME);
    expect(decide({ to: TO, amount: KAS })).toMatchObject(SAME);
    expect(decide({ recipients: [[OTHER, KAS], [OTHER, 5n * KAS]] })).toMatchObject(SAME);
    expect(decide({ to: OTHER, amount: KAS })).toBe("planned");
  });

  it("R-2 · what the workspace has observed since decides, read from its own store: accepted lifts the refusal, the mempool and a reorg do not", () => {
    unknownSend();
    expect(decide({})).toMatchObject(SAME);

    // in the node's mempool: it may still be accepted
    const inMempool = store("observations", observation({ type: "mempool_entry", isOrphan: false, feeSompi: "10000" }, 5000n));
    expect(decide({})).toMatchObject(SAME);
    expect((decide({}) as { message: string }).message).toContain("MEMPOOL_ACCEPTED");
    fs.rmSync(inMempool);

    // accepted by a chain block: the first payment is on the chain, the outcome is known
    const block = hex("b1");
    store("observations", acceptedBy(block, 5010n, 3n));
    expect(decide({})).toBe("planned");

    // the accepting block left the chain: the transaction can be accepted again, so the outcome is open again
    store("observations", observation({ type: "chain_removed", acceptingBlockHash: block }, 5020n));
    const reorged = decide({}) as { code: string; reason: string; message: string };
    expect(reorged).toMatchObject(SAME);
    expect(reorged.message).toContain("REORGED");
  });
});

// Review of the rule (2026-12-05) · a submission is recorded once the submit call has answered or failed. A process that
// ends in between left nothing, so nothing refused the second payment. `sdk.tx.send` now writes a note before the submit
// call and removes it once the submission is recorded; a note that is still there is read as an unknown outcome.
describe("MB-02 · a send that was interrupted before its outcome was recorded (the note of a broadcast in progress)", () => {
  const attemptsDir = () => path.join(ws, ".hardkas", "broadcast-attempts");
  const note = (args: { txId?: string; networkId?: string; from?: string; outputs?: Array<[string, bigint]>; payment?: false; sinkHash?: string } = {}) =>
    noteBroadcastAttempt({
      workspaceRoot: ws,
      txId: args.txId ?? TX,
      networkId: args.networkId ?? "testnet-10",
      signedArtifactId: hex("5a"),
      planArtifactId: hex("5b"),
      ...(args.payment === false
        ? {}
        : { payment: { fromAddress: args.from ?? FROM, outputs: (args.outputs ?? [[TO, KAS]]).map(([address, amountSompi]) => ({ address, amountSompi })) } }),
      ...(args.sinkHash !== undefined ? { sinkHash: args.sinkHash } : {})
    });
  const INTERRUPTED = { ...SAME, source: "interrupted-send", phase: "plan" };

  it("the note is one small file outside the artifact store, on disk when the call returns; a send that ends well leaves nothing behind", () => {
    const written = note({ sinkHash: hex("d1") });
    expect(path.dirname(written.file)).toBe(attemptsDir());
    expect(path.basename(written.file).startsWith(`${TX}.${process.pid}.`)).toBe(true);
    expect(JSON.parse(fs.readFileSync(written.file, "utf8"))).toMatchObject({
      kind: "broadcast-attempt",
      version: 1,
      txId: TX,
      networkId: "testnet-10",
      signedArtifactId: hex("5a"),
      planArtifactId: hex("5b"),
      from: FROM,
      outputs: [{ address: TO, amountSompi: KAS.toString() }],
      sinkHash: hex("d1"),
      pid: process.pid
    });
    // it is a journal entry, not evidence: nothing that reads the store sees it
    expect(enumerateWorkspaceArtifactsSync(ws)).toEqual([]);
    // two sends of one transaction never share a note
    const second = note();
    expect(second.file).not.toBe(written.file);
    clearBroadcastAttempt(written);
    expect(fs.readdirSync(attemptsDir())).toEqual([path.basename(second.file)]);
    clearBroadcastAttempt(second);
    expect(fs.existsSync(attemptsDir())).toBe(false);
    // removing what is gone, or nothing at all, is not an error
    clearBroadcastAttempt(second);
    clearBroadcastAttempt(undefined);
  });

  it("a note that cannot be written is an error of the caller's (who then sends nothing)", () => {
    // the directory's place is taken by a file
    fs.mkdirSync(path.join(ws, ".hardkas"), { recursive: true });
    fs.writeFileSync(attemptsDir(), "not a directory");
    expect(() => note()).toThrow();
  });

  it("a note left behind is an unknown outcome: the same payment is not planned again; another payment is; the explicit option plans", () => {
    expect(decide({})).toBe("planned");
    note({ sinkHash: hex("d1") });
    const refusal = decide({}) as { message: string };
    expect(refusal).toMatchObject(INTERRUPTED);
    expect(refusal.message).toContain(`an earlier send of this same payment (transaction ${TX}) left no record of its outcome`);
    // the look is told what no submission says: the network and where the chain stood
    expect(refusal.message).toContain(`hardkas tx status ${TX} --network testnet-10 --since ${hex("d1")} (from code: sdk.tx.observe)`);
    expect(refusal.message.endsWith(" Nothing was planned.")).toBe(true);
    expect(decide({ amount: KAS + 1n })).toBe("planned");
    expect(decide({ to: OTHER })).toBe("planned");
    expect(decide({ from: OTHER })).toBe("planned");
    expect(decide({ allow: true })).toBe("planned");
    // two testnets share the address prefix: a note of testnet-10 does not stop the same payment on testnet-12
    expect(decide({ networkId: "testnet-12" })).toBe("planned");
  });

  it("a note without the chain block sends the look to the sender's address; on a local chain the refusal says what a reset means", () => {
    note();
    expect((decide({}) as { message: string }).message).toContain(`hardkas tx status ${TX} --network testnet-10 --address ${FROM} (from code: sdk.tx.observe)`);
    const SIM_FROM = `kaspasim:${"q".repeat(61)}`;
    const SIM_TO = `kaspasim:${"p".repeat(61)}`;
    note({ txId: hex("a2"), networkId: "simnet", from: SIM_FROM, outputs: [[SIM_TO, KAS]] });
    expect((decide({ networkId: "simnet", from: SIM_FROM, to: SIM_TO }) as { message: string }).message).toContain("If this local network was reset since that send");
  });

  it("a note that does not say who it paid, or cannot be read: on mainnet it may be this payment and refuses; on a test network it stops nothing", () => {
    note({ payment: false });
    expect(decide({})).toBe("planned");
    fs.rmSync(attemptsDir(), { recursive: true });

    note({ networkId: "mainnet", payment: false });
    const unidentified = decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO }) as { message: string };
    expect(unidentified).toMatchObject({ ...UNIDENTIFIED, source: "interrupted-send" });
    expect(unidentified.message).toContain("its note does not say who it paid, so HardKAS cannot tell whether it is this payment");
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO, allow: true })).toBe("planned");
    expect(decide({ networkId: "testnet-10" })).toBe("planned");
    fs.rmSync(attemptsDir(), { recursive: true });

    // a file cut short by the crash itself: its name still says which transaction was being sent
    fs.mkdirSync(attemptsDir(), { recursive: true });
    fs.writeFileSync(path.join(attemptsDir(), `${TX}.4242.abc.json`), '{"kind":"broadcast-att');
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toMatchObject({ ...UNIDENTIFIED, source: "interrupted-send" });
    expect(decide({})).toBe("planned");
    fs.rmSync(attemptsDir(), { recursive: true });

    // what is not a note of anything is not read as one
    fs.mkdirSync(attemptsDir(), { recursive: true });
    fs.writeFileSync(path.join(attemptsDir(), "README.txt"), "x");
    fs.writeFileSync(path.join(attemptsDir(), "not-a-txid.json"), "{}");
    expect(decide({ networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toBe("planned");
  });

  it("what settles a note: a submission of that transaction recorded as accepted. One the node rejected later does not, and an unknown one speaks in its place", () => {
    note();
    const p = plan({ outputs: [[TO, KAS]] });
    const s = signed(p);
    store("plans", p);
    store("signed", s);
    // the same transaction sent again and refused by the node (its inputs were spent — perhaps by the interrupted send itself)
    const rejected = store("receipts", submission({ signedId: s.contentHash, planId: p.contentHash, submitResult: { accepted: false, error: `Rejected transaction ${TX}: already spent` } }));
    expect(decide({})).toMatchObject(INTERRUPTED);
    fs.rmSync(rejected);
    // sent again, no answer: the record is what is known of it now (and what `hardkas tx status <txId>` follows)
    const unknown = store("receipts", submission({ signedId: s.contentHash, planId: p.contentHash }));
    expect(decide({})).toMatchObject({ ...SAME, source: "submission" });
    fs.rmSync(unknown);
    // sent again and accepted: the payment is made, by that transaction; nothing is open
    store("receipts", submission({ signedId: s.contentHash, planId: p.contentHash, submitResult: { accepted: true, transactionId: TX } }));
    expect(decide({})).toBe("planned");
  });

  it("what the workspace has seen since settles a note too: accepted lifts the refusal, the mempool does not", () => {
    note();
    const inMempool = store("observations", observation({ type: "mempool_entry", isOrphan: false, feeSompi: "10000" }, 5000n));
    expect(decide({})).toMatchObject(INTERRUPTED);
    fs.rmSync(inMempool);
    store("observations", acceptedBy(hex("b1"), 5010n, 3n));
    expect(decide({})).toBe("planned");
  });

  it("clearSettledBroadcastAttempts removes every note of that transaction and no other", () => {
    note();
    note();
    const other = note({ txId: hex("a2"), outputs: [[OTHER, KAS]] });
    clearSettledBroadcastAttempts(ws, TX);
    expect(fs.readdirSync(attemptsDir())).toEqual([path.basename(other.file)]);
    expect(decide({})).toBe("planned");
    expect(decide({ to: OTHER })).toMatchObject(INTERRUPTED);
    clearSettledBroadcastAttempts(ws, hex("a2"));
    expect(fs.existsSync(attemptsDir())).toBe(false);
    // nothing there, or something that is not a txid: no error
    clearSettledBroadcastAttempts(ws, TX);
    clearSettledBroadcastAttempts(ws, "../../etc");
  });

  it("paymentOfPlanAndSigned: every payment output of the plan and the recipient the signed artifact names; nothing when neither says who pays whom", () => {
    const p = plan({ outputs: [[TO, KAS], [OTHER, 5n * KAS]] });
    expect(paymentOfPlanAndSigned(p, signed(p))).toEqual({
      fromAddress: FROM,
      outputs: [
        { address: TO, amountSompi: KAS },
        { address: OTHER, amountSompi: 5n * KAS },
        { address: TO, amountSompi: KAS },
        { address: TO, amountSompi: KAS }
      ]
    });
    // a signed artifact with no plan at hand still says its sender, its recipient and the amount
    expect(paymentOfPlanAndSigned(undefined, signed(p))).toEqual({ fromAddress: FROM, outputs: [{ address: TO, amountSompi: KAS }] });
    expect(paymentOfPlanAndSigned(undefined, { txId: TX })).toBeUndefined();
    expect(paymentOfPlanAndSigned(undefined, undefined)).toBeUndefined();
  });
});

// Review of the rule (2026-12-05) · the rule ran only when a payment was planned. Two plans of one payment made before
// any trouble were both sent: the first got no answer, and nothing stopped the second. `sdk.tx.send` now asks the rule
// for the transaction it is about to send.
describe("MB-02 at the send · a transaction is not sent while another one of the same payment, sent after it was planned, has an unknown outcome", () => {
  const OTHER_TX = hex("a9");
  // the records of unknownSend() carry this time (base().createdAt)
  const RECORDED_AT = "2026-12-05T00:00:00.000Z";
  const BEFORE = "2026-12-04T23:59:59.999Z";
  const AFTER = "2026-12-05T00:00:00.001Z";
  const send = (txId: string, plannedAt?: unknown, extra: Parameters<typeof decide>[0] = {}) => decide({ ...extra, sending: { txId, ...(plannedAt !== undefined ? { plannedAt } : {}) } });
  const AT_SEND = { ...SAME, phase: "send" };

  it("the transaction being sent is never its own conflict (sending it again is the safe retry); another transaction of the same payment is", () => {
    expect(send(OTHER_TX, BEFORE)).toBe("planned"); // an empty workspace
    unknownSend();
    expect(send(TX, BEFORE)).toBe("planned");
    const refusal = send(OTHER_TX, BEFORE) as { message: string };
    expect(refusal).toMatchObject({ ...AT_SEND, source: "submission" });
    expect(refusal.message).toContain(`Refusing to send transaction ${OTHER_TX} (${FROM} -> ${TO}, ${KAS} sompi on testnet-10)`);
    expect(refusal.message).toContain("of this same payment, made after this transaction was planned, has an unresolved unknown outcome");
    expect(refusal.message).toContain("and this one would pay twice");
    expect(refusal.message).toContain(`hardkas tx status ${TX} (from code: sdk.tx.observe)`);
    expect(refusal.message).toContain("plan it again and say so (pass allowNewPaymentAfterUnknown: true to tx.plan)");
    expect(refusal.message.endsWith(" Nothing was sent or recorded.")).toBe(true);
    // another payment is sent
    expect(send(OTHER_TX, BEFORE, { amount: KAS + 1n })).toBe("planned");
    expect(send(OTHER_TX, BEFORE, { to: OTHER })).toBe("planned");
    expect(send(OTHER_TX, BEFORE, { from: OTHER })).toBe("planned");
  });

  it("an unknown outcome that was already there when this transaction was planned is the planner's business, not the send's", () => {
    unknownSend();
    // planned after it: the planner refused, or the caller said a second payment was meant
    expect(send(OTHER_TX, AFTER)).toBe("planned");
    // planned at that very instant, at an unknown time, at a time that cannot be read: not "before", so refused
    expect(send(OTHER_TX, RECORDED_AT)).toMatchObject(AT_SEND);
    const noTime = send(OTHER_TX) as { message: string };
    expect(noTime).toMatchObject(AT_SEND);
    expect(noTime.message).toContain("which may have been made after this transaction was planned");
    expect(send(OTHER_TX, "yesterday")).toMatchObject(AT_SEND);
    expect(send(OTHER_TX, 1765000000000)).toMatchObject(AT_SEND);
  });

  it("the submission's own time decides, and one that has none is not older than anything", () => {
    const p = plan({ outputs: [[TO, KAS]] });
    const s = signed(p);
    store("plans", p);
    store("signed", s);
    // submittedAt is when the broadcast was made (createdAt, earlier here, is not read while it is there)
    const file = store("receipts", submission({ signedId: s.contentHash, planId: p.contentHash, submittedAt: "2026-12-05T10:00:00.000Z" }));
    expect(send(OTHER_TX, "2026-12-05T09:00:00.000Z")).toMatchObject(AT_SEND);
    expect(send(OTHER_TX, "2026-12-05T11:00:00.000Z")).toBe("planned");
    const timeless = JSON.parse(fs.readFileSync(file, "utf8"));
    delete timeless.submittedAt;
    delete timeless.createdAt;
    fs.writeFileSync(file, JSON.stringify(timeless));
    expect(send(OTHER_TX, "2026-12-05T11:00:00.000Z")).toMatchObject(AT_SEND);
  });

  it("nothing at the send lifts it: the option that plans a second payment is said when planning", () => {
    unknownSend();
    expect(send(OTHER_TX, BEFORE, { allow: true })).toMatchObject(AT_SEND);
    // while planning that same payment with the option still plans
    expect(decide({ allow: true })).toBe("planned");
  });

  it("an interrupted send of another transaction of the same payment refuses the send; of this same transaction it does not", () => {
    noteBroadcastAttempt({ workspaceRoot: ws, txId: TX, networkId: "testnet-10", payment: { fromAddress: FROM, outputs: [{ address: TO, amountSompi: KAS }] } });
    expect(send(TX, "2020-01-01T00:00:00.000Z")).toBe("planned");
    const refusal = send(OTHER_TX, "2020-01-01T00:00:00.000Z") as { message: string };
    expect(refusal).toMatchObject({ ...AT_SEND, source: "interrupted-send" });
    expect(refusal.message).toContain(`a send of this same payment (transaction ${TX}), started after this transaction was planned, left no record of its outcome`);
    // a transaction planned after that send started: the planner saw its note
    expect(send(OTHER_TX, new Date(Date.now() + 60_000).toISOString())).toBe("planned");
  });

  it("what the workspace has seen of the other transaction decides here too: accepted, the outcome is known and the send is the caller's decision", () => {
    unknownSend();
    expect(send(OTHER_TX, BEFORE)).toMatchObject(AT_SEND);
    store("observations", acceptedBy(hex("b1"), 5010n, 3n));
    expect(send(OTHER_TX, BEFORE)).toBe("planned");
  });

  it("on mainnet an unknown outcome that names no payment refuses the send as it refuses the plan", () => {
    const s = signed(plan({ networkId: "mainnet", from: MAIN_FROM, outputs: [[MAIN_TO, KAS]] }));
    store("receipts", submission({ networkId: "mainnet", signedId: s.contentHash }));
    const refusal = send(OTHER_TX, BEFORE, { networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO }) as { message: string };
    expect(refusal).toMatchObject({ ...UNIDENTIFIED, phase: "send" });
    expect(refusal.message).toContain(`Refusing to send transaction ${OTHER_TX} from ${MAIN_FROM} on mainnet`);
    expect(send(OTHER_TX, AFTER, { networkId: "mainnet", from: MAIN_FROM, to: MAIN_TO })).toBe("planned");
  });
});
