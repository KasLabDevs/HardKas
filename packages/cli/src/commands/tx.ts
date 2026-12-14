import { getOutput } from "../output.js";
import { Command } from "commander";
import { errorCodeOf, handleError, UI } from "../ui.js";
import { bigIntReplacer } from "@hardkas/artifacts";
import { nodeRpcUrl } from "@hardkas/core";
import { DEFAULT_HARDKAS_CONFIG } from "@hardkas/config";
import { HardkasCliError, HardkasExitCode } from "../cli-errors.js";
import { runTxProfile } from "../runners/tx-profile-runner.js";
import { runTxPlan } from "../runners/tx-plan-runner.js";
import { runTxSign } from "../runners/tx-sign-runner.js";
import { runTxSend } from "../runners/tx-send-runner.js";
import { runTxFlow } from "../runners/tx-flow.js";
import { runTxReceipt } from "../runners/tx-receipt-runner.js";
import { HardkasSchemas } from "@hardkas/artifacts";
import { invocationWorkspace, invocationWorkspaceRoot } from "../workspace-root.js";
import {
  TX_SEND_CONFIRMATION_REQUIRED,
  broadcastYesHelp,
  declaredNetworkName,
  declineUnconfirmedBroadcast,
  mainnetSendRefusalForCli,
  refuseMainnetSendInJsonMode,
  sendConfirmationExempt
} from "../broadcast-confirmation.js";

/**
 * Wave 2(e) · AUX-11 — `tx send` ends in exactly one of three unambiguous outcomes:
 * `submitted` (exit 0), `not_executed` (this refusal, exit 3 = POLICY_DENIED) or a failure
 * (exit ≠ 0). Without `--yes` on a non-simulated network nothing is planned, signed,
 * broadcast or written, and the result is an explicit refusal — never a dry-run that
 * reads as success to a human or to automation.
 */
export { TX_SEND_CONFIRMATION_REQUIRED };

/** CLTV · the lock-time options of `tx plan` and `tx send` (shortcut mode). */
export const LOCK_TIME_DAA_HELP =
  "Absolute lock time as a DAA score (below 500000000000): the transaction is valid only once the node's virtual DAA score is above it; `tx send` refuses to broadcast it earlier (LOCK_TIME_NOT_REACHED, nothing sent). Not with --lock-time-ms; not on the simulator";
export const LOCK_TIME_MS_HELP =
  "Absolute lock time as milliseconds since the epoch (at or above 500000000000): valid only once the node's past median time is above it; `tx send` refuses to broadcast it earlier. Not with --lock-time-daa; not on the simulator";
export const CONFIRM_DISTANT_LOCK_HELP =
  "Plan a lock time more than about a day past the node's position (864000 DAA, or 86400000 ms); refused without it (LOCK_TIME_DISTANT_UNCONFIRMED)";

/**
 * `tx plan --url`: the local defaults the endpoint resolver applies when the network declares no rpcUrl — the canonical
 * localnet for simnet, and devnet's own default (DEFAULT_HARDKAS_CONFIG.networks.devnet.rpcUrl, the one definition the
 * resolver reads), never a copy of either.
 */
const DEVNET_DEFAULT_RPC_URL = (DEFAULT_HARDKAS_CONFIG.networks as Record<string, { rpcUrl?: unknown }> | undefined)?.devnet?.rpcUrl;
export const TX_PLAN_URL_HELP =
  `Node wRPC URL (default: the network's rpcUrl in hardkas.config.ts; without one, ${nodeRpcUrl()} for simnet` +
  (typeof DEVNET_DEFAULT_RPC_URL === "string" ? ` and ${DEVNET_DEFAULT_RPC_URL} for devnet)` : ")");

/** R4-T · `tx batch --one-transaction`. */
export const TX_BATCH_ONE_TRANSACTION_HELP =
  "Pay every payment of the file in ONE transaction: one payer, one output per payment (in the file's order), one change output, one fee, one submission. Refused before anything is planned, signed or sent when the file has payments from more than one payer (TX_BATCH_MULTIPLE_PAYERS), a payment without from, to or amount (TX_BATCH_PAYMENT_INVALID), or more recipients than fit in one standard transaction (TOO_MANY_OUTPUTS, which says how many fit). Without it, each payment is its own transaction";

/** R4-T · `tx plan --to`: one recipient, or several in one transaction as repeated <recipient>=<kas>. */
export const TX_PLAN_TO_HELP =
  "Recipient address or account name (default: bob). Repeat it as --to <recipient>=<kas> (no --amount) to pay several recipients in one transaction: one output each, in the order given, one change output and one fee";

/**
 * R4-T · the recipients `tx plan --to` names: one recipient (`--to <r>`, with `--amount` or its default), or several in
 * one transaction (`--to <r>=<kas>` repeated, without `--amount`). Every mixed or ambiguous form is TX_PLAN_USAGE, decided
 * before anything is planned: plain `--to` given twice (it used to keep the last one silently), pairs mixed with plain
 * values, pairs with `--amount` or a positional recipient, a pair that is not exactly one `<recipient>=<kas>`, and a
 * value that is also the name of an account of the workspace's config (account names of `accounts real` and Kaspa
 * addresses cannot contain `=`; a config account's name could).
 */
export function txPlanRecipientsOf(args: {
  to: readonly string[] | undefined;
  amount: string | undefined;
  positionalTo: string | undefined;
  configAccounts: Record<string, unknown> | undefined;
}): { kind: "one"; to: string | undefined } | { kind: "several"; outputs: Array<{ to: string; amount: string }> } {
  const values = args.to ?? [];
  const usage = (why: string): never => {
    throw new HardkasCliError("TX_PLAN_USAGE", `${why} Nothing was planned.`, { exitCode: HardkasExitCode.USAGE_ERROR });
  };
  const pairs = values.filter((v) => v.includes("="));
  if (pairs.length === 0) {
    if (values.length > 1) {
      usage(`--to was given ${values.length} times without amounts: give each recipient as --to <recipient>=<kas> (several recipients in one transaction, no --amount), or one --to with --amount.`);
    }
    return { kind: "one", to: values[0] };
  }
  if (pairs.length !== values.length) usage("every --to takes the form <recipient>=<kas> when one of them does (several recipients in one transaction).");
  if (args.amount !== undefined) usage("--amount cannot be combined with --to <recipient>=<kas>: each recipient carries its own amount.");
  if (args.positionalTo !== undefined) usage("a positional recipient cannot be combined with --to <recipient>=<kas>: name every recipient with --to.");
  const outputs = pairs.map((value) => {
    const parts = value.split("=");
    if (parts.length !== 2 || parts[0]!.trim() === "" || parts[1]!.trim() === "") {
      usage(`--to ${JSON.stringify(value)} is not <recipient>=<kas> (one recipient, one '=', one amount in KAS).`);
    }
    if (args.configAccounts && Object.prototype.hasOwnProperty.call(args.configAccounts, value)) {
      usage(`--to ${JSON.stringify(value)} is both an account of hardkas.config.ts and a <recipient>=<kas> pair: rename the account to pay it.`);
    }
    return { to: parts[0]!.trim(), amount: parts[1]!.trim() };
  });
  return { kind: "several", outputs };
}

async function declineUnconfirmedSend(args: {
  json: boolean;
  network: string;
  retry: string;
}): Promise<never> {
  // BETA-FIX W2: the one AUX-11 refusal, shared with every other broadcasting command (same code, envelope and exit)
  return declineUnconfirmedBroadcast({ command: "tx send", network: args.network, json: args.json, retry: args.retry });
}

/**
 * JSON-PAPERCUTS #19 / DEPLOYMENT-PATH-CONTAINMENT-1 — a `--track` label that cannot be recorded
 * (not a plain name, or already recorded on this network) is refused BEFORE anything is broadcast,
 * so a bad label never costs a transaction. Nothing is planned, signed, broadcast or written.
 */
async function refuseUnrecordableTrackLabel(args: {
  label: string;
  network: string;
  json: boolean;
}): Promise<void> {
  const { loadDeployment } = await import("@hardkas/artifacts");
  const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
  let existing: unknown = null;
  let invalid: { code: string; message: string } | null = null;
  try {
    existing = await loadDeployment(process.cwd(), args.network, args.label);
  } catch (e: unknown) {
    invalid = { code: errorCodeOf(e), message: e instanceof Error ? e.message : String(e) };
  }
  if (!invalid && !existing) return;
  const code = invalid ? invalid.code : "DEPLOYMENT_EXISTS";
  const message = invalid
    ? `NOT EXECUTED: '--track ${args.label}' cannot be recorded (${invalid.message}). Nothing was broadcast or written.`
    : `NOT EXECUTED: deployment '${args.label}' already exists on network '${args.network}'. Nothing was broadcast or written: choose another label, or inspect the record with 'hardkas deploy inspect ${args.label} --network ${args.network}'.`;
  if (args.json) {
    UI.writeJson({
      ok: false,
      command: "tx send",
      mode: "cli",
      outcome: "not_executed",
      code,
      message,
      network: args.network,
      label: args.label
    });
  }
  throw new HardkasCliError(code, message, {
    exitCode: invalid ? HardkasExitCode.USAGE_ERROR : HardkasExitCode.RUNTIME_FAILURE,
    context: { network: args.network, label: args.label }
  });
}

/**
 * EVENT-LEDGER-2 final closeout (A1) · a ledger failure that stops `tx send` keeps its typed code; in JSON mode the one
 * envelope also carries the AUX-11 outcome of what the send had done (`metadata.effect`), so automation never reads
 * "not sent" after a broadcast or an execution. The error is rethrown either way.
 */
async function rethrowSendLedgerFailure(e: unknown, json: boolean | undefined, network: string): Promise<never> {
  const { isEventLedgerAppendFailure } = await import("@hardkas/core");
  if (json && isEventLedgerAppendFailure(e)) {
    const { outcomeOfEffect } = await import("../runners/next-steps.js");
    const effect = e.metadata?.effect;
    UI.writeJson({
      ok: false,
      command: "tx send",
      mode: "cli",
      outcome: outcomeOfEffect(effect),
      code: e.code,
      message: e.message,
      network,
      ...(effect ? { effect } : {})
    });
  }
  throw e;
}

/**
 * Demo-cut step 2 · T-A14b — what a network send may say about the transaction:
 * the state DERIVED from the evidence just recorded (the submission, plus any
 * observation already in the workspace), through `sdk.tx.status`. Right after a send
 * that is SUBMITTED (submitTransaction succeeded at that instant on the responding
 * node), REJECTED_BY_NODE, or — for a submit call that failed without an answer —
 * INSUFFICIENT_EVIDENCE; never a claim of consensus validation.
 */
async function networkSendState(txId: string | undefined, network: string): Promise<string> {
  if (!txId || !/^[0-9a-f]{64}$/.test(txId)) return "not derivable: the node returned no txId";
  try {
    const { runTxStatus, stateHeadline } = await import("../runners/tx-status-runner.js");
    const r = await runTxStatus({ txId, observe: false, network, workspaceRoot: invocationWorkspaceRoot() });
    return `${stateHeadline(r.derived)} — ${r.derived.reasons.join(" · ")}`;
  } catch (e: any) {
    return `not derivable here (${e?.message ?? String(e)}); run \`hardkas tx status ${txId}\``;
  }
}

/** TX-SEND-WAIT-1 · what `tx send --wait` waited for: the summary in the send's output, or why it ended without it. */
type SendWait =
  | { ok: true; until: "confirmed"; state: string; confirmations?: unknown; looks: number; elapsedMs: number; utxoView?: unknown; headline: string; utxoRow?: string }
  | { ok: false; code: string; message: string }
  | { ok: true; skipped: string };

/**
 * TX-SEND-WAIT-1 · `tx send --wait`: after the node accepted the send, the same wait as `hardkas tx wait <txId> --until
 * confirmed` (the state derived from the node's observations, then the node's UTXO view), on the node the send used
 * (--url, else the network's configured one). A wait that ends without CONFIRMED is returned, not thrown: the send's
 * output still says the transaction was submitted, and the command then fails with TX_SEND_WAIT_FAILED.
 */
async function waitAfterSend(args: { txId: string | undefined; network: string; simulated: boolean; url?: string; timeout?: string; json: boolean }): Promise<SendWait> {
  if (args.simulated) return { ok: true, skipped: "a simulator send is applied at once: there is no network to wait for" };
  if (!args.txId || !/^[0-9a-f]{64}$/.test(args.txId)) return { ok: false, code: "TX_SEND_WAIT_NO_TXID", message: "the node returned no txId to wait for" };
  const { parseWaitSeconds, runTxWait, utxoViewRow } = await import("../runners/tx-wait-runner.js");
  const { stateHeadline } = await import("../runners/tx-status-runner.js");
  try {
    const r = await runTxWait({
      txId: args.txId,
      until: "confirmed",
      timeoutMs: (parseWaitSeconds(args.timeout ?? "60") ?? 60) * 1000,
      intervalMs: 2000,
      network: args.network,
      ...(args.url ? { url: args.url } : {}),
      workspaceRoot: invocationWorkspaceRoot(),
      onUpdate: (line) => {
        if (!args.json) UI.logHuman(`  • ${line}`);
      }
    });
    return {
      ok: true,
      until: "confirmed",
      state: String(r.derived.status),
      ...(r.derived.confirmations ? { confirmations: r.derived.confirmations } : {}),
      looks: r.looks,
      elapsedMs: r.elapsedMs,
      ...(r.utxoView ? { utxoView: r.utxoView, utxoRow: utxoViewRow(r.utxoView) } : {}),
      headline: stateHeadline(r.derived)
    };
  } catch (e: unknown) {
    return { ok: false, code: errorCodeOf(e) ?? "TX_WAIT_FAILED", message: e instanceof Error ? e.message : String(e) };
  }
}

/** TX-SEND-WAIT-1 · the wait in the JSON envelope (the human rows carry the same). */
function sendWaitJson(w: SendWait | undefined): Record<string, unknown> {
  if (!w) return {};
  if ("skipped" in w) return { wait: { skipped: w.skipped } };
  if (!w.ok) return { wait: { ok: false, code: w.code, message: w.message } };
  return { wait: { ok: true, until: w.until, state: w.state, ...(w.confirmations ? { confirmations: w.confirmations } : {}), looks: w.looks, elapsedMs: w.elapsedMs, ...(w.utxoView ? { utxoView: w.utxoView } : {}) } };
}

/** TX-SEND-WAIT-1 · the wait's rows in the human output. */
function sendWaitRows(w: SendWait | undefined): Record<string, string> {
  if (!w) return {};
  if ("skipped" in w) return { Wait: `not needed: ${w.skipped}` };
  if (!w.ok) return { Wait: `did not reach CONFIRMED (${w.code}: ${w.message})` };
  return { Wait: `Reached CONFIRMED: ${w.headline}`, ...(w.utxoRow ? { "UTXO View": w.utxoRow } : {}) };
}

/** TX-SEND-WAIT-1 · a send whose wait ended without CONFIRMED fails after its output: the tx was still submitted. */
function throwIfSendWaitFailed(w: SendWait | undefined, txId: string | undefined): void {
  if (!w || "skipped" in w || w.ok) return;
  throw new HardkasCliError(
    "TX_SEND_WAIT_FAILED",
    `The transaction ${txId ?? "(no txId)"} was submitted, but --wait did not reach CONFIRMED (${w.code}: ${w.message}). ` +
      `Check it with: hardkas tx wait ${txId ?? "<txId>"} --until confirmed`,
    { exitCode: HardkasExitCode.RUNTIME_FAILURE }
  );
}

/**
 * PAYMENT-PREFLIGHT-1 · what a submission says its send checked before the broadcast (a row of the human output): a
 * payment's opt-in preflight verified the signatures too; a v1 send's check (F1.6) leaves them to the node.
 */
async function preflightRow(receipt: unknown): Promise<Record<string, string>> {
  const p: any = (receipt as any)?.preflight;
  if (!p || typeof p.inputs !== "number") return {};
  const { PAYMENT_PREFLIGHT_GUARANTEE, PAYMENT_PREFLIGHT_GUARANTEE_ECDSA } = await import("@hardkas/sdk");
  const at = p.observedAtDaaScore ? ` (DAA ${p.observedAtDaaScore})` : "";
  return {
    Preflight:
      p.guarantee === PAYMENT_PREFLIGHT_GUARANTEE || p.guarantee === PAYMENT_PREFLIGHT_GUARANTEE_ECDSA
        ? `${p.inputs} input(s) checked at the node${at} and their signatures verified against its UTXOs; one node's view, not a consensus validation`
        : `${p.inputs} input(s) checked at the node${at}; the signatures are verified by the node only`
  };
}

/** INT9 · I-2: the one-line summary of the evidence that the node already has a transaction (human output). */
function nodeEvidenceLine(e: Record<string, any>): string {
  if (e?.kind === "mempool-entry") return `in the node's mempool${e.isOrphan ? " (as an orphan)" : ""}`;
  if (e?.kind === "virtual-chain") {
    return `accepted by chain block ${e.acceptingBlockHash}${e.confirmations?.blue ? ` (${e.confirmations.blue} blue-score confirmations)` : ""}, from this workspace's looks`;
  }
  if (e?.kind === "utxo-index" && Array.isArray(e.outputs)) {
    return (
      `output(s) ${e.outputs.map((o: any) => `${o.outpoint} (${o.amountSompi} sompi to ${o.address}${o.blockDaaScore ? `, accepted at DAA ${o.blockDaaScore}` : ""})`).join(", ")} listed unspent at the node` +
      (e.virtualDaaScore ? `; virtual DAA ${e.virtualDaaScore}` : "")
    );
  }
  return JSON.stringify(e);
}

export function registerTxCommands(program: Command) {
  const tx = program.command("tx").description("L1 Transaction commands");

  tx.command("profile <path>")
    .description(
      `Show detailed mass and fee breakdown for a transaction plan ${UI.maturity("stable")}`
    )
    .option("--json", "Output as JSON", false)
    .action(async (path: string, options: { json: boolean }) => {
      try {
        await runTxProfile({ path, ...options, workspaceRoot: invocationWorkspaceRoot() });
      } catch (e) {
        throw e;
      }
    });

  tx.command("batch")
    .description(`Process a batch of payments: one transaction per payment, sent in order, or all of them in one transaction (--one-transaction) ${UI.maturity("stable")}`)
    .requiredOption("--file <path>", "Path to JSON file containing batch payments")
    .option("--network <name>", "Network name")
    .option(
      "--one-transaction",
      TX_BATCH_ONE_TRANSACTION_HELP,
      false
    )
    .option("--workspace <path>", "Override workspace root directory")
    .option("--password-env <env>", "Read the keystore password of the batch's encrypted payers from this environment variable (read once, before the first payment)")
    .option("--password-stdin", "Read the keystore password of the batch's encrypted payers from stdin (read once, before the first payment)", false)
    .option("--yes", broadcastYesHelp("the batch (every payment of it)"), false)
    .option("--json", "Output as JSON", false)
    .action(async (options: any) => {
      try {
        const { runTxBatch } = await import("../runners/tx-batch-runner.js");
        if (options.json) UI.setJsonMode(true);
        // --workspace is resolved once (WORKSPACE-AUTHORITY-1); without it this command keeps its default directory
        const ws = invocationWorkspace();
        await runTxBatch({ ...options, ...(ws.explicit !== undefined ? { workspace: ws.root } : {}) });
      } catch (e) {
        throw e;
      }
    });

  tx.command("plan [from] [to]")
    .description(`Build a transaction plan artifact ${UI.maturity("stable")}`)
    .option("--target <name>", "Named execution target from hardkas.config.ts")
    .option("--from <accountOrAddress>", "Sender account name or address (default: alice)")
    // R4-T: repeatable (each value collected, in order); txPlanRecipientsOf decides the form
    .option("--to <address>", TX_PLAN_TO_HELP, (value: string, previous: string[] | undefined) => [...(previous ?? []), value])
    .option("--amount <kas>", "Amount in KAS, up to 8 decimals (default: 1)")
    .option("--network <name>", "simulated, simnet, devnet, testnet-10, testnet-12 or mainnet (default: the config's default target)")
    .option("--fee-rate <sompiPerMass>", "Whole sompi per gram of mass, at least 1 (default: 1 in the simulator, live node getFeeEstimate on real networks bounded by maxFeeRate)")
    .option("--max-fee <sompi>", "Total fee limit in sompi: the plan is refused (FEE_EXCEEDS_MAX) above it, and the limit is recorded in the plan and enforced again at sign and send. The workspace's networks[<net>].maxFeeSompi also applies; the lower one wins. No limit by default")
    .option("--change <accountOrAddress>", "Change destination (account name or address); default: the sender")
    .option("--lock-time-daa <n>", LOCK_TIME_DAA_HELP)
    .option("--lock-time-ms <t>", LOCK_TIME_MS_HELP)
    .option("--confirm-distant-lock-time", CONFIRM_DISTANT_LOCK_HELP, false)
    .option(
      "--allow-new-payment-after-unknown",
      "Plan this payment although an earlier submission of the same payment (same sender, recipient and amount) recorded in this workspace has an unknown outcome: you state that a separate second payment is intended. Without it such a plan is refused (PAYMENT_OUTCOME_UNRESOLVED), because the node may hold the first transaction: check `hardkas tx status <txId>` first. Node networks only",
      false
    )
    .option("--provider <type>", "Provider mode (auto, rpc, simulated)", "auto")
    .option("--url <url>", TX_PLAN_URL_HELP)
    .option("--out <path>", "Save plan as artifact JSON")
    .option("--save <path>", "Alias for --out (Save plan as artifact JSON)")
    .option("--workflow-id <id>", "Optional deterministic workflow ID override")
    .option("--assumption-level <level>", "Optional assumption level override")
    .option("--wait-lock", "No effect, kept for compatibility: the command takes no lock of its own, and each store write waits for the store (up to 30 s)", false)
    .option("--lock-timeout <ms>", "No effect, kept for compatibility (see --wait-lock)", "30000")
    .option("--json", "Output as JSON", false)
    .action(
      async (
        fromArg?: string,
        toArg?: string,
        rawOptions?: any
      ) => {
        let positionalFrom: string | undefined = undefined;
        let positionalTo: string | undefined = undefined;
        let options = rawOptions;

        if (typeof fromArg === "object" && fromArg !== null) {
          options = fromArg;
        } else {
          positionalFrom = fromArg;
          positionalTo = toArg;
        }

        options = options || {};

        try {
          if (options.json) UI.setJsonMode(true);
          // CLI-CONTRACT-2A: a value that was given but is empty (or blank) is refused before anything is planned; only an
          // omitted option takes its documented default (alice, bob, 1 KAS). `||` used to turn "" into that default silently.
          // R4-T: --to is collected as a list (repeatable); a blank one is empty like any other
          const toValues: string[] | undefined = Array.isArray(options.to) ? options.to : typeof options.to === "string" ? [options.to] : undefined;
          const given: Array<[string, unknown]> = [
            ["--from", options.from ?? positionalFrom],
            ["--to", toValues?.find((v) => v.trim() === "") ?? toValues?.[0] ?? positionalTo],
            ["--amount", options.amount]
          ];
          const empty = given.filter(([, v]) => typeof v === "string" && v.trim() === "").map(([flag]) => flag);
          if (empty.length > 0) {
            const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
            throw new HardkasCliError(
              "TX_PLAN_USAGE",
              `${empty.join(", ")} ${empty.length > 1 ? "were" : "was"} given but empty. Pass a value, or omit the option for its default. Nothing was planned.`,
              { exitCode: HardkasExitCode.USAGE_ERROR }
            );
          }
          // ARTIFACT-MUTATION-UNITS (phase 2B): no command-level hold of the store; each store write takes it through the
          // gate. The command used to hold it across planner RPC calls, password prompts and the broadcast.
          const { loadHardkasConfig } = await import("@hardkas/config");
          const { writeArtifact, formatTxPlanArtifact } =
            await import("@hardkas/artifacts");

          // WORKSPACE-AUTHORITY-1 (WA-I0): the config, the simulator state and the store are the invocation's one root's
          const workspaceRoot = invocationWorkspaceRoot();
          const loaded = await loadHardkasConfig({ workspaceRoot });
          // R4-T: one recipient (as before), or several in one transaction (--to <recipient>=<kas>, repeated)
          const recipients = txPlanRecipientsOf({
            to: toValues,
            amount: options.amount,
            positionalTo,
            configAccounts: (loaded.config as { accounts?: Record<string, unknown> }).accounts
          });
          const artifact = await runTxPlan({
            ...(options.target ? { targetName: options.target } : {}),
            from: options.from ?? positionalFrom ?? "alice",
            ...(recipients.kind === "several"
              ? { outputs: recipients.outputs }
              : { to: recipients.to ?? positionalTo ?? "bob", amount: options.amount ?? "1" }),
            ...(options.network ? { networkId: options.network } : {}),
            provider: options.provider || "auto",
            // TX-FEE-GUARD-1: a given value is always validated (an empty one too), never dropped
            ...(options.feeRate !== undefined ? { feeRate: options.feeRate } : {}),
            ...(options.maxFee !== undefined ? { maxFee: options.maxFee } : {}),
            ...(options.change ? { changeAddress: options.change } : {}),
            // CLTV · a given value is always validated (LOCK_TIME_INVALID), never dropped
            ...(options.lockTimeDaa !== undefined ? { lockTimeDaa: options.lockTimeDaa } : {}),
            ...(options.lockTimeMs !== undefined ? { lockTimeMs: options.lockTimeMs } : {}),
            ...(options.confirmDistantLockTime ? { confirmDistantLockTime: true } : {}),
            // MB-02: the explicit statement that a separate second payment is intended (PAYMENT_OUTCOME_UNRESOLVED without it)
            ...(options.allowNewPaymentAfterUnknown === true ? { allowNewPaymentAfterUnknown: true } : {}),
            config: loaded.config,
            ...(options.workflowId ? { workflowId: options.workflowId } : {}),
            ...(options.assumptionLevel
              ? { assumptionLevel: options.assumptionLevel }
              : {}),
            ...(options.url ? { url: options.url } : {}),
            workspaceRoot
          });

          // EVENT-LEDGER-2 (D4): a plan this command writes is announced in the ledger like every artifact HardKAS
          // writes (its identity is the content hash, its correlation the plan's own workflowId), or the write fails.
          const { emitArtifactWritten } = await import("@hardkas/core");
          const announcePlan = (absolutePath: string) =>
            emitArtifactWritten({
              artifactId: (artifact as any).contentHash || "unknown",
              absolutePath,
              sourceSubsystem: "cli:tx-plan",
              workflowId: typeof (artifact as any).workflowId === "string" ? (artifact as any).workflowId : undefined,
              networkId: artifact.networkId
            });
          const outPath = options.out || options.save;
          if (outPath) announcePlan(await writeArtifact(outPath, artifact));

          // Always persist to .hardkas/artifacts/ for lattice indexing
          const artifactsDir = (await import("node:path")).join(
            workspaceRoot,
            ".hardkas",
            "artifacts"
          );
          const fsNode = await import("node:fs");
          let persistedPlanPath: string | undefined;
          if (
            fsNode.existsSync(
              (await import("node:path")).join(workspaceRoot, ".hardkas")
            )
          ) {
            // the store directory is created by the store's gate when the lattice copy is written (ARTIFACT-MUTATION-1)
            const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
            const planId = artifact.planId || "unknown";
            const latticeFile = (await import("node:path")).join(
              artifactsDir,
              `${timestamp}-${planId}.plan.json`
            );
            announcePlan(await writeArtifact(latticeFile, artifact));
            persistedPlanPath = latticeFile;
          }

          if (options.json) {
            UI.writeJson(artifact);
          } else {
            getOutput().writeLine(formatTxPlanArtifact(artifact));
            // R4-T: a plan paying several recipients lists every one (To and Amount above name the first)
            if (recipients.kind === "several" && artifact.outputs.length > 1) {
              const { formatSompiToKas } = await import("@hardkas/core");
              getOutput().writeLine(`\nRecipients (${artifact.outputs.length}, one transaction; To and Amount above are the first):`);
              artifact.outputs.forEach((o: any, i: number) =>
                getOutput().writeLine(`  ${i + 1}. ${o.address}  ${formatSompiToKas(BigInt(o.amountSompi))} KAS`)
              );
            }
            if (outPath) getOutput().writeLine(`\nArtifact saved to: ${outPath}`);
            // Demo-ready · E21: say where the plan was persisted (the path actually written),
            // so `tx sign` can be given it without searching .hardkas/artifacts/.
            if (persistedPlanPath) {
              const shown = (await import("node:path")).relative(process.cwd(), persistedPlanPath);
              getOutput().writeLine(`${outPath ? "" : "\n"}Plan saved to: ${shown}`);
              const signer = options.from || positionalFrom;
              if (!outPath && signer && !String(signer).includes(":")) {
                getOutput().writeLine(`Next: hardkas tx sign ${shown} --account ${signer}`);
              }
            } else if (!outPath) {
              getOutput().writeLine(`\nPlan not saved (no .hardkas workspace here); use --out <file> to keep it.`);
            }
          }
        } catch (e) {
          throw e;
        }
      }
    );

  tx.command("sign <planPath>")
    .description(`Sign a transaction plan artifact ${UI.maturity("stable")}`)
    .option("--account <name>", "Account name to sign with")
    .option("--out <path>", "Save signed artifact JSON")
    .option("--fixture", "Sign with the built-in fixture test key (any network except mainnet)", false)
    .option("--threshold <number>", "Synthetic multisig threshold for tests (no Kaspa multisig script is produced)")
    .option("--required-signers <list>", "Comma-separated signers, no spaces (with --threshold above 1)")
    .option("--append", "Append signature to a partially signed transaction", false)
    .option("--target <name>", "Named execution target from hardkas.config.ts")
    .option("--password-env <env>", "Read the encrypted account's keystore password from this environment variable")
    .option("--password-stdin", "Read the encrypted account's keystore password from stdin", false)
    .option("--foreign-plan", "Sign a node-network plan not made by this user here (another machine or person, or edited after planning); read the outputs the refusal lists first", false)
    .option("--wait-lock", "No effect, kept for compatibility: the command takes no lock of its own, and each store write waits for the store (up to 30 s)", false)
    .option("--lock-timeout <ms>", "No effect, kept for compatibility (see --wait-lock)", "30000")
    .option("--json", "Output as JSON", false)
    .action(
      async (
        planPath: string,
        options: {
          account?: string;
          out?: string;
          fixture: boolean;
          threshold?: string;
          requiredSigners?: string;
          append: boolean;
          target?: string;
          passwordEnv?: string;
          passwordStdin: boolean;
          foreignPlan: boolean;
          waitLock: boolean;
          lockTimeout: string;
          json: boolean;
        }
      ) => {
        try {
          if (options.json) UI.setJsonMode(true);
          // ARTIFACT-MUTATION-UNITS (phase 2B): no command-level hold of the store; each store write takes it through the
          // gate. The command used to hold it across planner RPC calls, password prompts and the broadcast.
          const {
            readArtifact,
            readTxPlanArtifact,
            readSignedTxArtifact,
            writeArtifact,
            formatSignedTxArtifact
          } = await import("@hardkas/artifacts");
          const { loadHardkasConfig } = await import("@hardkas/config");

          const raw = (await readArtifact(planPath)) as any;
          let planArtifact;
          if (raw && raw.schema === HardkasSchemas.SignedTx) {
            planArtifact = await readSignedTxArtifact(planPath);
          } else {
            planArtifact = await readTxPlanArtifact(planPath);
          }
          // WORKSPACE-AUTHORITY-1 (WA-I0): the config, the simulator state and the store are the invocation's one root's
          const workspaceRoot = invocationWorkspaceRoot();
          const loaded = await loadHardkasConfig({ workspaceRoot });

          let signer;
          if (options.fixture) {
            const { HardkasFixtureSigner } = await import("@hardkas/testing");
            const networkId = (planArtifact as any).networkId || "simnet";
            signer = new HardkasFixtureSigner(networkId);
          }

          const signedArtifact = await runTxSign({
            planArtifact: planArtifact as any,
            ...(options.account ? { accountName: options.account } : {}),
            config: loaded.config,
            ...(options.target ? { targetName: options.target } : {}),
            ...(signer ? { signer } : {}),
            append: options.append,
            ...(options.threshold !== undefined
              ? { threshold: parseInt(options.threshold) }
              : {}),
            ...(options.requiredSigners !== undefined
              ? { requiredSigners: options.requiredSigners.split(",") }
              : {}),
            ...(options.passwordEnv ? { passwordEnv: options.passwordEnv } : {}),
            passwordStdin: options.passwordStdin,
            ...(options.foreignPlan === true ? { allowForeignPlan: true } : {}),
            json: options.json,
            workspaceRoot
          });

          if (options.out) {
            // EVENT-LEDGER-2 (D4): the exported copy is announced like the store's copy (sdk.tx.sign announced that one)
            const { emitArtifactWritten } = await import("@hardkas/core");
            emitArtifactWritten({
              artifactId: (signedArtifact as any).contentHash || "unknown",
              absolutePath: await writeArtifact(options.out, signedArtifact),
              sourceSubsystem: "cli:tx-sign",
              workflowId: typeof (signedArtifact as any).workflowId === "string" ? (signedArtifact as any).workflowId : undefined,
              networkId: (signedArtifact as any).networkId
            });
          }
          if (options.json) {
            UI.writeJson(signedArtifact);
          } else {
            getOutput().writeLine(formatSignedTxArtifact(signedArtifact));
            // FORENSIC 2026-11-27 · TX-01: what was signed, output by output (From/To/Amount above are the plan's header,
            // which names the first payment only): every output, the change and the fee the transaction pays.
            const signedPlan: any = planArtifact;
            if (Array.isArray(signedPlan?.outputs)) {
              const { formatSompiToKas } = await import("@hardkas/core");
              const sompi = (v: unknown): bigint => (typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : 0n);
              const sum = (xs: any[]) => xs.reduce((acc: bigint, x: any) => acc + sompi(x?.amountSompi), 0n);
              const changeSompi = signedPlan.change ? sompi(signedPlan.change.amountSompi) : 0n;
              getOutput().writeLine(`\nSigned outputs (${signedPlan.outputs.length}):`);
              signedPlan.outputs.forEach((o: any, i: number) =>
                getOutput().writeLine(`  ${i + 1}. ${o.address}  ${formatSompiToKas(sompi(o.amountSompi))} KAS`)
              );
              if (changeSompi > 0n)
                getOutput().writeLine(`Change:       ${signedPlan.change.address}  ${formatSompiToKas(changeSompi)} KAS`);
              if (Array.isArray(signedPlan.inputs)) {
                const paid = sum(signedPlan.inputs) - sum(signedPlan.outputs) - changeSompi;
                getOutput().writeLine(`Fee paid:     ${formatSompiToKas(paid)} KAS`);
              }
            }
            if (options.out)
              getOutput().writeLine(`\nSigned artifact saved to: ${options.out}`);
          }
        } catch (e) {
          throw e;
        }
      }
    );

  tx.command("status <txIdOrPath>")
    .description(
      "Show the derived state of a txId (SUBMITTED, MEMPOOL_ACCEPTED, ACCEPTED, CONFIRMED, FINALIZED, REORGED, …) from the workspace evidence plus one new observation, or the signature coverage of a plan/signed artifact path"
    )
    .option("--no-observe", "Derive from the evidence already in the workspace; take no new observation")
    .option("-n, --network <network>", "Network whose configured node observes (default: the network of the recorded submission)")
    .option(
      "--since <chainBlockHash>",
      "Scan the node's virtual chain from this chain block (64 hex; it must precede the tx's acceptance) — for a tx sent outside this workspace"
    )
    .option(
      "--address <address>",
      "Locate the transaction first through the history of an address it pays or spends from (a bounded window of the node's selected chain: from --since, else the last --lookback chain blocks); found, the new look scans from the chain block before its acceptance (also when its outputs were spent since)"
    )
    .option("--lookback <chainBlocks>", "With --address and no --since: the history's window, in chain blocks back from the node's sink (default 1000, at most 100000)")
    .option("--insecure-transport", "Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE)", false)
    .option("--json", "Output as JSON", false)
    .action(async (artifactPath: string, options: { json: boolean; observe: boolean; network?: string; since?: string; address?: string; lookback?: string; insecureTransport?: boolean }) => {
      try {
        if (options.json) UI.setJsonMode(true);
        // Demo-cut step 2 · T-A14b: a txId shows the Q4 derived state (the same
        // `sdk.tx.status` the SDK exposes); a path keeps the signature-coverage view.
        const fsMod = await import("node:fs");
        const { isTxIdentifier, runTxStatus, renderTxStatusRows, txStatusJson, stateHeadline, NETWORK_TXID } = await import("../runners/tx-status-runner.js");
        // TN10-CONFIRMATION-FIX-1: --since is the observer's cursor for ONE new look at a network txId; anything else is
        // a usage error, refused before any connection
        if (options.since !== undefined) {
          const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
          const refuse = (why: string) => {
            throw new HardkasCliError("TX_STATUS_USAGE", `${why} Nothing was observed.`, { exitCode: HardkasExitCode.USAGE_ERROR });
          };
          if (!/^[0-9a-f]{64}$/.test(options.since)) refuse(`--since must be a 64-hex chain block hash, got '${options.since.slice(0, 80)}'.`);
          if (options.observe === false) refuse("--since sets where the new observation scans from; it cannot be combined with --no-observe.");
          if (!NETWORK_TXID.test(artifactPath) || fsMod.existsSync(artifactPath)) refuse("--since applies to a network txId (64 hex), not to a simulator txId or an artifact path.");
        }
        // R3-D: --address locates the tx through the address's bounded history first; same usage rules as --since
        if (options.address !== undefined || options.lookback !== undefined) {
          const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
          const refuse = (why: string) => {
            throw new HardkasCliError("TX_STATUS_USAGE", `${why} Nothing was observed.`, { exitCode: HardkasExitCode.USAGE_ERROR });
          };
          if (options.address === undefined) refuse("--lookback sets the window of --address; give --address too.");
          if (options.observe === false) refuse("--address locates the transaction for the new observation; it cannot be combined with --no-observe.");
          if (!NETWORK_TXID.test(artifactPath) || fsMod.existsSync(artifactPath)) refuse("--address applies to a network txId (64 hex), not to a simulator txId or an artifact path.");
          if (options.lookback !== undefined && (!/^\d{1,6}$/.test(options.lookback) || Number(options.lookback) < 1 || Number(options.lookback) > 100000)) {
            refuse(`--lookback must be a number of chain blocks from 1 to 100000, got '${String(options.lookback).slice(0, 40)}'.`);
          }
        }
        if (isTxIdentifier(artifactPath) && !fsMod.existsSync(artifactPath)) {
          const r = await runTxStatus({
            txId: artifactPath,
            observe: options.observe !== false,
            ...(options.network ? { network: options.network } : {}),
            ...(options.since !== undefined ? { since: options.since } : {}),
            ...(options.address !== undefined ? { address: options.address } : {}),
            ...(options.lookback !== undefined ? { lookback: Number(options.lookback) } : {}),
            ...(options.insecureTransport === true ? { allowInsecureTransport: true } : {}),
            workspaceRoot: invocationWorkspaceRoot()
          });
          if (options.json) {
            UI.writeJson(txStatusJson(r));
          } else {
            UI.causality(`Transaction state: ${stateHeadline(r.derived)}`, renderTxStatusRows(r), [
              `hardkas tx wait ${r.txId} --until confirmed`
            ], "info");
          }
          return;
        }
        const { readArtifact } = await import("@hardkas/artifacts");
        const raw = (await readArtifact(artifactPath)) as any;
        if (
          !raw ||
          (raw.schema !== HardkasSchemas.SignedTx && raw.schema !== HardkasSchemas.TxPlan)
        ) {
          throw new Error("Artifact is not a transaction plan or signed transaction.");
        }

        if (options.json) {
          UI.writeJson({
            schema: raw.schema,
            status: raw.status || "planned",
            multisig: raw.multisig || null
          });
          return;
        }

        getOutput().writeLine(`\nHardKAS Transaction Status`);
        getOutput().writeLine(`==========================`);
        getOutput().writeLine(`File:         ${artifactPath}`);
        getOutput().writeLine(`Schema:       ${raw.schema}`);

        if (raw.schema === HardkasSchemas.TxPlan) {
          getOutput().writeLine(`Status:       PLANNED`);
          getOutput().writeLine(`Plan ID:      ${raw.planId}`);
          getOutput().writeLine(`From:         ${raw.from.address}`);
          getOutput().writeLine(`To:           ${raw.to.address}`);
          getOutput().writeLine(`Amount:       ${raw.amountSompi} sompi`);
          // R4-T: a plan paying several recipients (To and Amount name the first)
          if (Array.isArray(raw.outputs) && raw.outputs.length > 1) {
            getOutput().writeLine(`Recipients:   ${raw.outputs.length} in one transaction`);
            raw.outputs.forEach((o: any, i: number) => getOutput().writeLine(`  ${i + 1}. ${o.address}  ${o.amountSompi} sompi`));
          }
        } else {
          getOutput().writeLine(`Status:       ${raw.status.toUpperCase()}`);
          getOutput().writeLine(`Signed ID:    ${raw.signedId}`);
          getOutput().writeLine(`Plan ID:      ${raw.sourcePlanId}`);
          getOutput().writeLine(`From:         ${raw.from.address}`);
          getOutput().writeLine(`To:           ${raw.to.address}`);
          getOutput().writeLine(`Amount:       ${raw.amountSompi} sompi`);

          if (raw.multisig) {
            getOutput().writeLine(
              `Threshold:    ${raw.multisig.signatures.length} of ${raw.multisig.threshold} Required Signers`
            );
            getOutput().writeLine(`\nSignatures Collected:`);
            const signatures = raw.multisig.signatures || [];
            const required = raw.multisig.requiredSigners || [];
            required.forEach((addr: string) => {
              const hasSigned = signatures.some((s: any) => s.signer === addr);
              getOutput().writeLine(`  [${hasSigned ? "✓" : " "}] ${addr}`);
            });
          } else {
            getOutput().writeLine(`Signers:      Single-signature transaction`);
          }
        }
        getOutput().writeLine("");
      } catch (e) {
        getOutput().error(e instanceof Error ? ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) : String(e));
        throw e;
      }
    });

  tx.command("send [signedPath]")
    .description(
      `Broadcast a signed transaction or send directly ${UI.maturity("stable")}`
    )
    .option("--target <name>", "Named execution target from hardkas.config.ts (signed-artifact mode: it must match the artifact and never redirects the send)")
    .option("--from <accountOrAddress>", "Sender (shortcut mode)")
    .option("--to <address>", "Recipient (shortcut mode)")
    .option("--amount <kas>", "Amount in KAS (shortcut mode)")
    .option("--network <name>", "Network name")
    .option("--fee-rate <sompiPerMass>", "Fee rate in sompi per mass (shortcut mode)")
    .option("--lock-time-daa <n>", `Shortcut mode: ${LOCK_TIME_DAA_HELP}`)
    .option("--lock-time-ms <t>", `Shortcut mode: ${LOCK_TIME_MS_HELP}`)
    .option("--confirm-distant-lock-time", `Shortcut mode: ${CONFIRM_DISTANT_LOCK_HELP}`, false)
    .option("--password-env <env>", "Shortcut mode: read the sender's keystore password (an encrypted account) from this environment variable")
    .option("--password-stdin", "Shortcut mode: read the sender's keystore password (an encrypted account) from stdin", false)
    .option("--provider <type>", "Provider mode (auto, rpc, simulated; signed-artifact mode only)", "auto")
    .option("--url <url>", "RPC URL (optional override)")
    .option(
      "--wait",
      "After the node accepts the send, wait until the transaction is CONFIRMED, as `hardkas tx wait <txId>`, on the same node (--url, else the network's configured one). Not reaching it in time is TX_SEND_WAIT_FAILED (exit 1): the transaction was still submitted",
      false
    )
    .option("--wait-timeout <seconds>", "With --wait: how long to wait, in seconds or with a unit (500ms, 60s, 2m) (default: 60)")
    .option(
      "--yes",
      "Confirm broadcast. Required unless the network is simulated or simnet (in shortcut mode, unless --network simulated or simnet is given): without it the send is refused (NOT EXECUTED, exit 3, TX_SEND_CONFIRMATION_REQUIRED) and nothing is written",
      false
    )
    .option("--wait-lock", "No effect, kept for compatibility: the command takes no lock of its own, and each store write waits for the store (up to 30 s)", false)
    .option("--lock-timeout <ms>", "No effect, kept for compatibility (see --wait-lock)", "30000")
    .option("--json", "Output as JSON", false)
    .option("--track <label>", "Signed-artifact mode: after an accepted broadcast, record a deployment with this label")
    .option(
      "--preflight",
      "Payments: right before the broadcast, check every input at the node (unspent, as planned, no covenant id, not pending in its mempool) and verify each input's signature against the node's UTXO; anything it cannot verify refuses the send. One node's view, not a consensus validation",
      false
    )
    .option(
      "--allow-unplanned",
      "Signed-artifact mode: send a signed transaction that names no plan of this workspace (signed elsewhere). HardKAS then cannot check that it is a planned transaction nor its fee limit: you take both on yourself. Without it such a send is refused (SEND_PLAN_UNRESOLVED). Never on mainnet (MAINNET_UNPLANNED_SEND_REFUSED)",
      false
    )
    .action(
      async (
        signedPath: string | undefined,
        options: {
          target?: string;
          from?: string;
          to?: string;
          amount?: string;
          network?: string;
          feeRate?: string;
          lockTimeDaa?: string;
          lockTimeMs?: string;
          confirmDistantLockTime?: boolean;
          passwordEnv?: string;
          passwordStdin: boolean;
          provider: string;
          url?: string;
          wait: boolean;
          waitTimeout?: string;
          yes: boolean;
          waitLock: boolean;
          lockTimeout: string;
          json: boolean;
          track?: string;
          preflight: boolean;
          allowUnplanned: boolean;
        }
      ) => {
        try {
          if (options.json) UI.setJsonMode(true);
          // TX-SEND-WAIT-1: the wait's options are checked before anything is planned, signed or sent (never ignored)
          if (options.waitTimeout !== undefined) {
            const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
            const { parseWaitSeconds } = await import("../runners/tx-wait-runner.js");
            if (!options.wait) {
              throw new HardkasCliError("TX_SEND_USAGE", "--wait-timeout applies with --wait. Nothing was sent or recorded.", { exitCode: HardkasExitCode.USAGE_ERROR });
            }
            if (parseWaitSeconds(options.waitTimeout) === undefined) {
              throw new HardkasCliError(
                "TX_SEND_USAGE",
                `--wait-timeout is a non-negative number of seconds, optionally with a unit (500ms, 60s, 2m), got '${String(options.waitTimeout).slice(0, 40)}'. Nothing was sent or recorded.`,
                { exitCode: HardkasExitCode.USAGE_ERROR }
              );
            }
          }
          // ARTIFACT-MUTATION-UNITS (phase 2B): no command-level hold of the store; each store write takes it through the
          // gate. The command used to hold it across planner RPC calls, password prompts and the broadcast.
          const { loadHardkasConfig } = await import("@hardkas/config");
          // WORKSPACE-AUTHORITY-1 (WA-I0): the config, the simulator state and the store are the invocation's one root's
          const workspaceRoot = invocationWorkspaceRoot();
          // --track still records the deployment under the current directory's workspace (deployments are outside this
          // wave): with an explicit --workspace one send would span two roots, so it is refused before anything is done
          if (options.track && invocationWorkspace().explicit !== undefined) {
            const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
            throw new HardkasCliError(
              "WORKSPACE_OPTION_UNSUPPORTED",
              "'hardkas tx send --track' records the deployment in the workspace of the current directory and does not take --workspace. Nothing was read, broadcast or written.",
              { exitCode: HardkasExitCode.USAGE_ERROR, suggestion: `Run it from the workspace's directory (${workspaceRoot}) without --workspace.` }
            );
          }
          const loaded = await loadHardkasConfig({ workspaceRoot });

          // MAINNET POLICY (lockdown oracle D2a/D2b, O5): while MAINNET_BROADCAST_ENABLED is off, a send on mainnet is
          // MAINNET_BROADCAST_DISABLED, decided FIRST — before the artifact is validated, the confirmation asked, a name
          // resolved (EXECUTION_NETWORK_MISMATCH) or the public-network gate reached (PUBLIC_NETWORK_BLOCKED), and in the
          // shortcut mode before its plan step (it was TX_SEND_FAILED wrapping the plan's refusal). Any spelling, an alias
          // that declares one, a --target on it, the artifact's own network, or (shortcut, nothing named) the workspace's own
          // network. The switch is off in this release, so a mainnet send ends here; with it on (the internal validation profile) a signed one goes on to the terminal
          // confirmation below; the shortcut mode is refused further down by refuseMainnetOwnKeys (no HardKAS key on mainnet).
          {
            const { refuseMainnetBroadcast, targetNetworkOf } = await import("../mainnet-guard.js");
            let claimed: { networkId?: unknown; execution?: { network?: unknown } } | undefined;
            if (signedPath) {
              try {
                claimed = JSON.parse((await import("node:fs")).readFileSync(signedPath, "utf8"));
              } catch {
                claimed = undefined; // the artifact's own validation below says why it cannot be read
              }
            }
            refuseMainnetBroadcast(
              loaded.config,
              [options.network, targetNetworkOf(loaded.config, options.target), claimed?.networkId, claimed?.execution?.network],
              "tx send",
              !signedPath && !options.target
            );
          }
          if (signedPath) {
            // CLTV · a signed transaction already carries its lock time (bound to its plan): the lock-time options plan one
            // and apply to the shortcut mode only; never silently ignored
            if (options.lockTimeDaa !== undefined || options.lockTimeMs !== undefined || options.confirmDistantLockTime) {
              const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
              throw new HardkasCliError(
                "LOCK_TIME_OPTION_SHORTCUT_ONLY",
                "--lock-time-daa, --lock-time-ms and --confirm-distant-lock-time plan a lock time (shortcut mode, or `hardkas tx plan`); a signed transaction carries the lock time of its plan. Nothing was sent or recorded.",
                { exitCode: HardkasExitCode.USAGE_ERROR }
              );
            }
            const { readSignedTxArtifact } = await import("@hardkas/artifacts");
            const signedArtifact = await readSignedTxArtifact(signedPath);
            const { assertMainnetTransactionsDisabled, assertMainnetInteractiveConfirmation, isMainnetNetworkId, declaredNetworkIdOf } = await import("@hardkas/core");
            const sendNetNames = [signedArtifact.networkId, options.network, declaredNetworkIdOf(loaded.config as any, options.network), declaredNetworkIdOf(loaded.config as any, signedArtifact.networkId)];
            assertMainnetTransactionsDisabled("broadcast", sendNetNames, "tx send");
            try {
              assertMainnetInteractiveConfirmation(
                sendNetNames,
                { yes: options.yes, isTTY: Boolean(process.stdin.isTTY) },
                "tx send"
              );
            } catch (e) {
              // MAINNET-ONE-DOOR-1: the command's own guard answers as the door does (the same code, exit 3): nothing was sent
              throw mainnetSendRefusalForCli(e, "tx send");
            }
            const isMainnetSend = sendNetNames.some(isMainnetNetworkId);
            // MAINNET-ONE-DOOR-1: the CLI does not ask the mainnet question itself. It sends in sdk.tx.send's terminal
            // mode, which checks the plan, its authorship, the inputs at the node and their keys first, then asks the
            // person at this computer's console for that exact transaction (every output and its role, the inputs and
            // the fee as the node lists them) and sends it through the one door. JSON mode is refused first (exit 3).
            if (isMainnetSend) {
              refuseMainnetSendInJsonMode({ command: "tx send", json: options.json });
            } else if (!options.yes && !sendConfirmationExempt(loaded.config, [signedArtifact.networkId, options.network])) {
              // FINDINGS-CHECK 2026-12-02: exempt from --yes by what the artifact's network (and a --network given) DECLARES
              // in the config, as every other broadcasting command decides it; it was the artifact's name alone
              await declineUnconfirmedSend({
                json: options.json,
                network: String(signedArtifact.networkId),
                retry: `hardkas tx send ${signedPath} --yes`
              });
            }

            if (options.track) {
              await refuseUnrecordableTrackLabel({
                label: options.track,
                network: options.network ?? String(signedArtifact.networkId),
                json: options.json
              });
            }

            // TX-SEND-IDEMPOTENT-2 (L1-CORE-1 B2): the node already holds a transaction this workspace has no record of
            // (another workspace sent it, or the record was lost): nothing was sent or recorded, and the state stands
            // INT9 · I-2 (TX-SEND-IDEMPOTENT-3): with its POSITIVE evidence (mempool entry, accepting chain block, or an output
            // of this txId listed) and the reads the check made
            let nodeAlreadyHolds: { txId?: string; state?: string; message: string; evidence?: Record<string, any>; checks?: unknown[] } | undefined;
            const result = await runTxSend({
              ...(options.target ? { targetName: options.target } : {}),
              signedArtifact: signedArtifact as any,
              ...(options.network ? { network: options.network } : {}),
              provider: options.provider,
              config: loaded.config,
              ...(options.url ? { url: options.url } : {}),
              ...(options.preflight ? { preflight: true } : {}),
              ...(options.allowUnplanned ? { allowUnplanned: true } : {}),
              ...(isMainnetSend ? { confirm: "terminal" as const } : {}),
              workspaceRoot
            }).catch((e: unknown) => {
              if (errorCodeOf(e) === "ALREADY_SUBMITTED") {
                nodeAlreadyHolds = { ...((e as { metadata?: Record<string, any> })?.metadata ?? {}), message: e instanceof Error ? e.message : String(e) };
                return undefined;
              }
              // MAINNET-ONE-DOOR-1: a mainnet refusal of sdk.tx.send (MAINNET_*, nothing sent) keeps its code, exit 3
              return rethrowSendLedgerFailure(isMainnetSend ? mainnetSendRefusalForCli(e, "tx send") : e, options.json, String(signedArtifact.networkId));
            });
            if (!result) {
              const held = nodeAlreadyHolds ?? { message: "the node already holds this transaction" };
              const heldTxId = held.txId ?? String(signedArtifact.txId);
              if (options.json) {
                UI.writeJson({
                  ok: true,
                  outcome: "already-submitted",
                  code: "ALREADY_SUBMITTED",
                  txId: heldTxId,
                  ...(held.state ? { state: held.state } : {}),
                  recorded: false,
                  ...(held.evidence ? { evidence: held.evidence } : {}),
                  ...(held.checks ? { nodeCheck: { state: held.state, checks: held.checks, ...(held.evidence ? { evidence: held.evidence } : {}) } } : {}),
                  message: held.message,
                  meta: { network: String(signedArtifact.networkId), workspace: workspaceRoot, mode: "developer" }
                });
              } else {
                UI.causality(
                  "Transaction already on the node: not sent again",
                  {
                    "Tx ID": heldTxId,
                    State: held.state ?? "unknown",
                    ...(held.evidence ? { Evidence: nodeEvidenceLine(held.evidence) } : {}),
                    "Artifact Written": "none (nothing was sent or recorded)"
                  },
                  [`hardkas tx status ${heldTxId}`],
                  "ok"
                );
              }
              return;
            }

            // Wave 1.2 · CLI-NEXTSTEPS-1 / IC-5′.11: artifactId is the receipt's
            // canonical identity; the txId is labelled as a txId.
            // Wave 1.3 · R-iii: the verdict comes from the authenticated outcome.
            const { nextStepsAfterSend, receiptArtifactId, sendExplanation, sendOutcome, sendOutcomeLabel, notAcceptedFailure } =
              await import("../runners/next-steps.js");
            const outcome = sendOutcome(result.receipt);

            // JSON-PAPERCUTS #19: the deployment record (`--track`) is written BEFORE anything is
            // printed, so the one JSON envelope (or the human block) states whether it was recorded.
            // A record that could not be written never turns the broadcast into a failure exit
            // (AUX-11: submitted = exit 0; a non-zero exit reads as "not sent" and invites a
            // re-send): it is reported as `tracking.recorded: false` with the typed code, a warning
            // and the exact `deploy track` command to re-run.
            type TrackingOutcome =
              | { requested: true; label: string; recorded: true; record: unknown }
              | { requested: true; label: string; recorded: false; code: string; message: string; retry: string };
            let tracking: TrackingOutcome | undefined;
            if (options.track && result.accepted) {
              const label = options.track;
              // Only an authenticated `confirmed` status counts; a submission is "sent".
              const trackStatus =
                outcome.kind === "receipt" && outcome.decided && outcome.status === "confirmed" ? "confirmed" : "sent";
              const retry =
                `hardkas deploy track ${label} --network ${result.networkName}` +
                (result.txId ? ` --tx-id ${result.txId}` : "") +
                (signedArtifact.sourcePlanId ? ` --plan ${signedArtifact.sourcePlanId}` : "") +
                ` --status ${trackStatus}`;
              try {
                const { trackDeploymentInternal } = await import("../runners/deployment-runners.js");
                // the record goes under the deployments' own lock, as `deploy track` does; already broadcast, it waits for
                // that lock instead of failing on it
                const { withLock } = await import("@hardkas/core");
                const record = await withLock(
                  { rootDir: process.cwd(), name: "deployments", command: "hardkas tx send --track", wait: true },
                  () =>
                    trackDeploymentInternal(process.cwd(), {
                      label,
                      network: result.networkName,
                      txId: result.txId,
                      plan: signedArtifact.sourcePlanId,
                      status: trackStatus,
                      silent: true
                    })
                );
                tracking = { requested: true, label, recorded: true, record };
              } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                tracking = { requested: true, label, recorded: false, code: errorCodeOf(e), message, retry };
              }
            }
            const trackingWarning =
              tracking && !tracking.recorded
                ? `DEPLOYMENT_TRACK_FAILED: the transaction was broadcast, but the deployment record '${tracking.label}' was not written (${tracking.code}: ${tracking.message}). Re-run: ${tracking.retry}`
                : null;
            // TX-SEND-WAIT-1: --wait, once the node accepted the send, on the node it was sent to
            const sendWait =
              options.wait && result.accepted
                ? await waitAfterSend({
                    txId: result.txId,
                    network: String(result.networkName),
                    simulated: result.networkName === "simulated" || result.rpcUrl === "simulated://local",
                    ...(options.url ? { url: options.url } : {}),
                    ...(options.waitTimeout !== undefined ? { timeout: options.waitTimeout } : {}),
                    json: options.json
                  })
                : undefined;
            const sendWaitFailed = sendWait !== undefined && !("skipped" in sendWait) && !sendWait.ok;

            if (options.json) {
              UI.writeJson({
                ok: result.accepted && !sendWaitFailed,
                ...sendWaitJson(sendWait),
                // AUX-11: one of three unambiguous outcomes (submitted | rejected | not_executed); EVENT-LEDGER-2 final
                // closeout: `unknown` for a submit call that failed without an answer (never reported as rejected).
                // TX-SEND-IDEMPOTENT-1/-2: already submitted from this workspace and held by the node — not broadcast
                // again: a typed outcome of its own (it was reported as "submitted", which it was not, this time)
                outcome: result.alreadySubmitted ? "already-submitted" : sendOutcomeLabel(result.receipt, result.accepted),
                ...(result.alreadySubmitted
                  ? { code: "ALREADY_SUBMITTED", alreadySubmitted: true, recorded: true, ...(result.state ? { state: result.state } : {}) }
                  : {}),
                // TX-SEND-WAIT-1: the command's failure code, as the other failures of `tx send` carry theirs
                ...(sendWaitFailed ? { code: "TX_SEND_WAIT_FAILED" } : {}),
                // INT9 · I-2: the pre-broadcast node check that let this broadcast go ahead (NOT_OBSERVED / UNKNOWN)
                ...(result.nodeCheck ? { nodeCheck: result.nodeCheck } : {}),
                data: {
                  plan: undefined,
                  signed: signedArtifact,
                  receipt: result.receipt,
                  artifacts: [signedArtifact, result.receipt],
                  warnings: trackingWarning ? [trackingWarning] : [],
                  explanation: sendExplanation({ receipt: result.receipt, txId: result.txId })
                },
                ...(tracking ? { tracking } : {}),
                meta: {
                  network: result.networkName,
                  workspace: workspaceRoot,
                  mode: "developer"
                }
              });
            } else {
              const { UI } = await import("../ui.js");
              const isSimulated =
                result.networkName === "simulated" || result.rpcUrl === "simulated://local";

              // Wave 1.5 · AUD-14 (simulator part): only computed outcomes are printed.
              // The title is the authenticated outcome; no replay ran here, so no
              // replay id or replay verdict is printed.
              // Demo-cut · T-A14b (network part): a network send states the DERIVED state
              // (SUBMITTED / REJECTED_BY_NODE), never "Consensus Validated: YES".
              const txIdShown = result.txId && /^[0-9a-f]{64}$/.test(result.txId) ? result.txId : (signedArtifact as any).txId;
              const networkRows: Record<string, string | undefined> = isSimulated
                ? {
                    "Replay Status": "not run (hardkas replay verify <artifactId>)",
                    "Consensus Validated": "NO"
                  }
                : {
                    State: await networkSendState(txIdShown, String(result.networkName)),
                    "Replay Status": "not supported for network submissions",
                    ...(await preflightRow(result.receipt))
                  };
              UI.causality(
                isSimulated
                  ? result.alreadySubmitted
                    ? "Transaction already applied by the simulator: not executed again"
                    : "Transaction simulated successfully"
                  : result.alreadySubmitted
                    ? "Transaction already submitted from this workspace: not sent again"
                    : result.accepted
                      ? "Transaction submitted to the node"
                      : notAcceptedFailure(result.receipt, result.txId).title,
                {
                  "Execution ID": result.executionId,
                  "Artifact ID": receiptArtifactId(result.receipt) ?? "unknown",
                  [txIdShown === result.txId ? "Tx ID" : "Tx ID (as signed)"]: txIdShown ?? "unknown",
                  Network: result.networkName,
                  "Execution Scope": isSimulated
                    ? "local simulated execution"
                    : "network submission",
                  "Artifact Written": result.alreadySubmitted
                    ? "none: the recorded submission (Artifact ID) stands"
                    : result.receiptPath || ".hardkas/artifacts/...",
                  Projection: "SQLite query-store (indexed while the dev-server runs)",
                  ...networkRows,
                  ...sendWaitRows(sendWait)
                },
                [
                  ...nextStepsAfterSend({ receipt: result.receipt, txId: result.txId }),
                  ...(!isSimulated && txIdShown ? [`hardkas tx status ${txIdShown}`] : [])
                ],
                (!isSimulated && !result.accepted) || sendWaitFailed ? "fail" : "ok"
              );
              if (tracking?.recorded) {
                UI.success(`Tracked deployment: ${tracking.label} (${result.networkName})`);
              } else if (trackingWarning) {
                UI.warning(trackingWarning);
              }
            }

            if (!result.accepted) {
              const { HardkasCliError } = await import("../cli-errors.js");
              const failure = notAcceptedFailure(result.receipt, result.txId);
              throw new HardkasCliError(failure.code, failure.message, { exitCode: 1 });
            }
            throwIfSendWaitFailed(sendWait, result.txId);
          } else if (options.from && options.to && options.amount) {
            // AUX-11: the confirmation policy of `tx send` — required unless the network is
            // the simulator or a local simnet. Once it is satisfied the flow is told so
            // (`yes`); otherwise the flow's own guard blocks its send step and this command
            // would have nothing to report as a broadcast.
            // FINDINGS-CHECK 2026-12-02: the networks this send names are resolved as the flow resolves them — --network,
            // the network of --target, else the workspace's own — and each as its config entry DECLARES it (an alias is the
            // network it declares). The mainnet checks and the confirmation used to look at --network (else
            // defaultNetwork) by name only: `--network simnet` skipped --yes even when the config's "simnet" entry declares
            // testnet-10, or when --target names a public network. Exempt still needs --network (shortcut mode, as before).
            const { namedNetworks, refuseMainnetOwnKeys, targetNetworkOf, workspaceNetworkOf } = await import("../mainnet-guard.js");
            const targetNet = targetNetworkOf(loaded.config, options.target);
            const identities = namedNetworks(loaded.config, [options.network, targetNet], true);
            const confirmationExempt = options.network !== undefined && sendConfirmationExempt(loaded.config, [options.network, targetNet]);
            const { assertMainnetTransactionsDisabled, assertMainnetInteractiveConfirmation } = await import("@hardkas/core");
            refuseMainnetOwnKeys(loaded.config, [options.network, targetNet], "tx send --from --to --amount", true);
            assertMainnetTransactionsDisabled("broadcast", identities, "tx send");
            assertMainnetInteractiveConfirmation(
              identities,
              { yes: options.yes, isTTY: Boolean(process.stdin.isTTY) },
              "tx send"
            );
            if (!options.yes && !confirmationExempt) {
              const shown = options.network ?? targetNet ?? workspaceNetworkOf(loaded.config);
              await declineUnconfirmedSend({
                json: options.json,
                network: shown !== undefined ? declaredNetworkName(loaded.config, shown) : "unknown",
                retry:
                  `hardkas tx send --from ${options.from} --to ${options.to} --amount ${options.amount}` +
                  `${options.network ? ` --network ${options.network}` : ""}${options.target ? ` --target ${options.target}` : ""} --yes`
              });
            }

            // a ledger failure that stops the flow itself (before its first step) is reported with its outcome too
            const result = await runTxFlow({
              // D-06: --target decides where the flow plans, signs and sends (it used to reach only the mainnet guard)
              ...(options.target ? { targetName: options.target } : {}),
              amount: options.amount!,
              from: options.from!,
              to: options.to!,
              send: true,
              yes: options.yes || confirmationExempt,
              provider: options.provider,
              config: loaded.config,
              ...(options.network ? { network: options.network } : {}),
              ...(options.feeRate ? { feeRate: options.feeRate } : {}),
              ...(options.lockTimeDaa !== undefined ? { lockTimeDaa: options.lockTimeDaa } : {}),
              ...(options.lockTimeMs !== undefined ? { lockTimeMs: options.lockTimeMs } : {}),
              ...(options.confirmDistantLockTime ? { confirmDistantLockTime: true } : {}),
              ...(options.url ? { url: options.url } : {}),
              // TX-SEND-PASSWORD-1: an encrypted sender's keystore password, read by the sign step (never prompted with --json)
              ...(options.passwordEnv ? { passwordEnv: options.passwordEnv } : {}),
              ...(options.passwordStdin ? { passwordStdin: true } : {}),
              ...(options.preflight ? { preflight: true } : {}),
              json: options.json,
              workspaceRoot
            }).catch((e: unknown) => rethrowSendLedgerFailure(e, options.json, String(options.network ?? loaded.config.defaultNetwork ?? "simulated")));

            const { nextStepsAfterSend, receiptArtifactId, sendExplanation, sendOutcomeLabel, notAcceptedFailure, outcomeOfEffect, effectSummary } =
              await import("../runners/next-steps.js");
            // R-iii: when the flow broadcast, the verdict is the runner's authenticated outcome.
            // AUX-11: only a send step that ran ("ok") can be submitted or rejected. A step the
            // flow blocked or skipped is NOT executed; a step (or an earlier step) that errored
            // is a failure. Neither may exit 0 or print anything that reads as a broadcast.
            const flowSend = result.steps.send;
            if (flowSend.status !== "ok") {
              const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
              const stepStatuses = {
                plan: result.steps.plan.status,
                sign: result.steps.sign.status,
                send: flowSend.status
              };
              const erroredStep = (["plan", "sign", "send"] as const).find(
                (k) => result.steps[k].status === "error"
              );
              // EVENT-LEDGER-2 final closeout (A1): a ledger failure keeps its typed code, and what the send step had
              // already done decides the outcome — a broadcast or an execution that took place never reads as "did not
              // broadcast", and the partial results stay in the output
              const errored = erroredStep ? result.steps[erroredStep] : undefined;
              const effect = errored?.effect;
              const ledgerFailure = errored?.code === "EVENT_LEDGER_APPEND_FAILED";
              if (ledgerFailure || (effect !== undefined && effect.outcome !== "not-performed")) {
                const code = ledgerFailure ? "EVENT_LEDGER_APPEND_FAILED" : "TX_SEND_FAILED";
                const message = ledgerFailure
                  ? (errored?.error ?? "the event ledger could not record the flow")
                  : `FAILED after the send step ran (${effectSummary(effect!)}): ${erroredStep} step failed: ${errored?.error ?? "no error message"}`;
                if (options.json) {
                  UI.writeJson({
                    ok: false,
                    command: "tx send",
                    mode: "cli",
                    outcome: outcomeOfEffect(effect),
                    code,
                    message,
                    network: result.networkId,
                    steps: stepStatuses,
                    ...(effect ? { effect } : {}),
                    data: {
                      plan: result.steps.plan.artifact,
                      signed: result.steps.sign.artifact,
                      receipt: flowSend.artifact?.receipt
                    }
                  });
                }
                throw new HardkasCliError(code, message, {
                  exitCode: HardkasExitCode.RUNTIME_FAILURE,
                  context: { network: result.networkId, ...stepStatuses }
                });
              }
              const notExecuted = erroredStep === undefined;
              const reason = erroredStep
                ? `${erroredStep} step failed: ${result.steps[erroredStep].error ?? "no error message"}`
                : flowSend.reason ?? "the send step did not run";
              const code = notExecuted ? "TX_SEND_NOT_EXECUTED" : "TX_SEND_FAILED";
              const message = `${notExecuted ? "NOT EXECUTED" : "FAILED"}: 'tx send' did not broadcast (${reason}).`;
              if (options.json) {
                UI.writeJson({
                  ok: false,
                  command: "tx send",
                  mode: "cli",
                  outcome: notExecuted ? "not_executed" : "failed",
                  code,
                  message,
                  network: result.networkId,
                  steps: stepStatuses
                });
              }
              throw new HardkasCliError(code, message, {
                exitCode: notExecuted ? HardkasExitCode.POLICY_DENIED : HardkasExitCode.RUNTIME_FAILURE,
                context: { network: result.networkId, ...stepStatuses }
              });
            }
            const flowAccepted = flowSend.artifact?.accepted !== false;
            // TX-SEND-WAIT-1: --wait, once the node accepted the send, on the node the flow used
            const flowWaitTxId = flowSend.artifact?.txId;
            const sendWait =
              options.wait && flowAccepted
                ? await waitAfterSend({
                    txId: flowWaitTxId,
                    network: String(result.networkId),
                    simulated: flowSend.artifact?.rpcUrl === "simulated://local" || String(result.networkId) === "simulated",
                    ...(options.url ? { url: options.url } : {}),
                    ...(options.waitTimeout !== undefined ? { timeout: options.waitTimeout } : {}),
                    json: options.json
                  })
                : undefined;
            const sendWaitFailed = sendWait !== undefined && !("skipped" in sendWait) && !sendWait.ok;
            if (options.json) {
              const sendResult = result.steps.send;
              UI.writeJson({
                ok: flowAccepted && !sendWaitFailed,
                // TX-SEND-WAIT-1: the command's failure code, as the other failures of `tx send` carry theirs
                ...(sendWaitFailed ? { code: "TX_SEND_WAIT_FAILED" } : {}),
                ...sendWaitJson(sendWait),
                // AUX-11: one of three unambiguous outcomes (submitted | rejected | not_executed); EVENT-LEDGER-2 final
                // closeout: `unknown` for a submit call that failed without an answer (never reported as rejected).
                outcome: sendOutcomeLabel(sendResult?.artifact?.receipt, flowAccepted),
                data: {
                  plan: result.steps.plan.artifact,
                  signed: result.steps.sign.artifact,
                  receipt: sendResult?.artifact?.receipt,
                  artifacts: [
                    result.steps.plan.artifact,
                    result.steps.sign.artifact,
                    sendResult?.artifact?.receipt
                  ].filter(Boolean),
                  warnings: [],
                  explanation: sendExplanation({
                    receipt: sendResult?.artifact?.receipt,
                    txId: sendResult?.artifact?.txId
                  })
                },
                meta: {
                  // D-06: the network the flow really ran on (it said "simulated" whenever --network was omitted)
                  network: String(result.networkId),
                  workspace: workspaceRoot,
                  mode: "developer"
                }
              });
            } else {
              const { UI } = await import("../ui.js");
              const sendResult = result.steps.send;
              const isSimulated =
                sendResult?.artifact?.rpcUrl === "simulated://local" ||
                String(result.networkId) === "simulated";
              // Demo-cut · T-A14b: the network state is derived, never asserted.
              const flowTxId = sendResult?.artifact?.txId;
              const txIdShown = flowTxId && /^[0-9a-f]{64}$/.test(flowTxId) ? flowTxId : (result.steps.sign.artifact as any)?.txId;
              const networkRows: Record<string, string | undefined> = isSimulated
                ? {
                    "Replay Status": "not run (hardkas replay verify <artifactId>)",
                    "Consensus Validated": "NO"
                  }
                : {
                    State: await networkSendState(txIdShown, String(result.networkId)),
                    "Replay Status": "not supported for network submissions",
                    ...(await preflightRow(sendResult?.artifact?.receipt))
                  };

              UI.causality(
                isSimulated
                  ? "Transaction simulated successfully"
                  : flowAccepted
                    ? "Transaction submitted to the node"
                    : notAcceptedFailure(sendResult?.artifact?.receipt, sendResult?.artifact?.txId).title,
                {
                  // Wave 1.5 · AUD-14 (simulator part): no replay ran here, so no
                  // replay id or replay verdict is printed.
                  "Execution ID": `exec_${Date.now().toString(36)}`,
                  "Artifact ID": receiptArtifactId(sendResult?.artifact?.receipt) ?? "unknown",
                  [txIdShown === flowTxId ? "Tx ID" : "Tx ID (as signed)"]: txIdShown ?? "unknown",
                  Network: String(result.networkId),
                  "Execution Scope": isSimulated
                    ? "local simulated execution"
                    : "network submission",
                  "Artifact Written":
                    sendResult?.artifact?.receiptPath || ".hardkas/artifacts/...",
                  Projection: "SQLite query-store (indexed while the dev-server runs)",
                  ...networkRows,
                  ...sendWaitRows(sendWait)
                },
                [
                  ...nextStepsAfterSend({ receipt: sendResult?.artifact?.receipt, txId: sendResult?.artifact?.txId }),
                  ...(!isSimulated && txIdShown ? [`hardkas tx status ${txIdShown}`] : []),
                  "hardkas dev last --replay",
                  "hardkas status"
                ],
                (!isSimulated && !flowAccepted) || sendWaitFailed ? "fail" : "ok"
              );
            }
            if (!flowAccepted) {
              const { HardkasCliError } = await import("../cli-errors.js");
              const failure = notAcceptedFailure(flowSend?.artifact?.receipt, flowSend?.artifact?.txId);
              throw new HardkasCliError(failure.code, failure.message, { exitCode: 1 });
            }
            throwIfSendWaitFailed(sendWait, flowWaitTxId);
          } else {
            // CLI-RUNTIME-CONTRACT-1: a usage error with its code and exit code (was an untyped "Command failed").
            const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
            throw new HardkasCliError(
              "TX_SEND_USAGE",
              "Provide a path to a signed artifact or use --from, --to, --amount.",
              { exitCode: HardkasExitCode.USAGE_ERROR }
            );
          }
        } catch (e) {
          throw e;
        }
      }
    );

  tx.command("receipt <txId>")
    .description(`Show transaction receipt ${UI.maturity("stable")}`)
    .option("--json", "Output as JSON", false)
    .action(async (txId, options) => {
      try {
        const result = await runTxReceipt({ txId });
        if (options.json) {
          getOutput().writeJson({ ok: true, command: "tx receipt", mode: "cli", result: result.receipt });
        } else {
          getOutput().writeLine(result.formatted);
        }
      } catch (e) {
        throw e;
      }
    });

  tx.command("wait <txId>")
    .description(
      `Wait until the derived state of a txId reaches ACCEPTED or CONFIRMED (blue-score depth ≥ the HardKAS policy), observing the configured node, then until that node's UTXO view reflects it ${UI.maturity("stable")}`
    )
    .option("--until <target>", "accepted or confirmed", "confirmed")
    .option("--timeout <seconds>", "Timeout in seconds", "60")
    .option("--interval <seconds>", "Seconds between observations", "2")
    .option("-n, --network <network>", "Network whose configured node observes (default: the network of the recorded submission)")
    .option("--url <url>", "Node wRPC URL that observes, instead of the network's configured one (as tx send --url)")
    .option(
      "--since <chainBlockHash>",
      "Scan the node's virtual chain from this chain block (64 hex; it must precede the tx's acceptance) on the first look — for a tx sent outside this workspace"
    )
    .option(
      "--address <address>",
      "An address the tx pays (repeatable), for a tx sent outside this workspace with no --since: the scan starts at the node's sink when the wait starts; an output of the tx listed there before that point makes the wait walk back along the node's selected chain (--lookback) and scan from there, else it ends (TX_WAIT_ACCEPTED_BEFORE_CURSOR); the UTXO view is checked there",
      (value: string, previous: string[] = []) => [...previous, value]
    )
    .option(
      "--lookback <chainBlocks>",
      "With --address: chain blocks the wait may walk back from the node's sink (getBlock, selected parent) to find a tx accepted before it started (default 1000, at most 10000, 0 = never); the acceptance is the node's own virtual-chain answer from there. Given explicitly, the wait starts at the sink even when this workspace stored looks at the txId"
    )
    .option("--insecure-transport", "Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE)", false)
    .option("--json", "Output as JSON", false)
    .action(async (txId: string, options: { until: string; timeout: string; interval: string; network?: string; url?: string; since?: string; address?: string[]; lookback?: string; insecureTransport?: boolean; json: boolean }) => {
      if (options.json) UI.setJsonMode(true);
      const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
      if (options.until !== "accepted" && options.until !== "confirmed") {
        throw new HardkasCliError("TX_WAIT_TARGET_INVALID", `--until must be "accepted" or "confirmed" (got "${options.until}")`, {
          exitCode: HardkasExitCode.USAGE_ERROR
        });
      }
      // TX-WAIT-TXID-VALIDATION: what is not a txId is a usage error at once, before any connection; it used to wait the
      // whole timeout and end in TX_WAIT_TIMEOUT
      const { isTxIdentifier } = await import("../runners/tx-status-runner.js");
      if (!isTxIdentifier(txId)) {
        throw new HardkasCliError(
          "TX_WAIT_USAGE",
          `'${txId.slice(0, 80)}' is not a txId: a network txId is 64 lowercase hex, a simulator txId is synthetic-<64 hex>. Nothing was observed.`,
          { exitCode: HardkasExitCode.USAGE_ERROR }
        );
      }
      // STAGE-B-2 · C3: the same --since contract as `tx status` (the cursor of the first look at a network txId); a
      // misuse is refused before any connection and nothing is observed
      if (options.since !== undefined) {
        const { NETWORK_TXID } = await import("../runners/tx-status-runner.js");
        const refuse = (why: string) => {
          throw new HardkasCliError("TX_WAIT_USAGE", `${why} Nothing was observed.`, { exitCode: HardkasExitCode.USAGE_ERROR });
        };
        if (!/^[0-9a-f]{64}$/.test(options.since)) refuse(`--since must be a 64-hex chain block hash, got '${options.since.slice(0, 80)}'.`);
        if (!NETWORK_TXID.test(txId)) refuse("--since applies to a network txId (64 hex), not to a simulator txId.");
      }
      // INT9 · C3: --address names Kaspa addresses the tx pays; a misuse is refused before any connection
      if (options.address !== undefined) {
        const { NETWORK_TXID } = await import("../runners/tx-status-runner.js");
        const { decodeKaspaAddress } = await import("@hardkas/artifacts");
        const refuse = (why: string) => {
          throw new HardkasCliError("TX_WAIT_USAGE", `${why} Nothing was observed.`, { exitCode: HardkasExitCode.USAGE_ERROR });
        };
        if (!NETWORK_TXID.test(txId)) refuse("--address applies to a network txId (64 hex), not to a simulator txId.");
        for (const a of options.address) {
          if (!decodeKaspaAddress(a)) refuse(`--address must be a Kaspa address, got '${String(a).slice(0, 80)}'.`);
        }
      }
      // RC1 · D2: --lookback bounds the walk back of a wait with --address; a misuse is refused before any connection
      let lookback: number | undefined;
      if (options.lookback !== undefined) {
        const { TX_WAIT_MAX_LOOKBACK } = await import("../runners/tx-wait-runner.js");
        const refuse = (why: string) => {
          throw new HardkasCliError("TX_WAIT_USAGE", `${why} Nothing was observed.`, { exitCode: HardkasExitCode.USAGE_ERROR });
        };
        if (options.address === undefined) refuse("--lookback applies with --address (the walk back starts at the sink cursor a wait with --address chooses).");
        if (!/^\d+$/.test(options.lookback) || Number(options.lookback) > TX_WAIT_MAX_LOOKBACK) {
          refuse(`--lookback is a whole number of chain blocks from 0 to ${TX_WAIT_MAX_LOOKBACK}, got '${String(options.lookback).slice(0, 40)}'.`);
        }
        lookback = Number(options.lookback);
      }
      // D-09: --timeout / --interval are durations: a non-negative number of seconds, or with a unit (500ms, 60s, 2m).
      // Anything else (abc, -5, Infinity) is a usage error before any connection; it used to become NaN, so the wait never
      // timed out and the node was polled with no pause.
      const { parseWaitSeconds } = await import("../runners/tx-wait-runner.js");
      const durationOf = (name: "--timeout" | "--interval", value: string): number => {
        const seconds = parseWaitSeconds(value);
        if (seconds === undefined) {
          throw new HardkasCliError(
            "TX_WAIT_USAGE",
            `${name} is a non-negative number of seconds, optionally with a unit (500ms, 60s, 2m), got '${String(value).slice(0, 40)}'. Nothing was observed.`,
            { exitCode: HardkasExitCode.USAGE_ERROR }
          );
        }
        return seconds;
      };
      const timeoutSeconds = durationOf("--timeout", options.timeout);
      const intervalSeconds = durationOf("--interval", options.interval);
      // Demo-cut step 2 · T-A14b: the wait follows the Q4 derived state; it never
      // assumes confirmation and never prints "Settlement Proof".
      const { runTxWait, utxoViewRow } = await import("../runners/tx-wait-runner.js");
      const { renderTxStatusRows, stateHeadline } = await import("../runners/tx-status-runner.js");
      const r = await runTxWait({
        txId,
        until: options.until,
        timeoutMs: timeoutSeconds * 1000,
        intervalMs: Math.max(0.2, intervalSeconds) * 1000,
        ...(options.network ? { network: options.network } : {}),
        ...(options.url ? { url: options.url } : {}),
        ...(options.since !== undefined ? { since: options.since } : {}),
        ...(options.address !== undefined ? { addresses: options.address } : {}),
        ...(lookback !== undefined ? { lookback } : {}),
        ...(options.insecureTransport === true ? { allowInsecureTransport: true } : {}),
        workspaceRoot: invocationWorkspaceRoot(),
        onUpdate: (line) => {
          if (!options.json) UI.logHuman(`  • ${line}`);
        }
      });
      if (options.json) {
        UI.writeJson({
          ok: true,
          command: "tx wait",
          mode: "cli",
          txId: r.txId,
          network: r.network,
          outcome: r.outcome,
          until: r.until,
          state: r.derived.status,
          ...(r.derived.confirmations ? { confirmations: r.derived.confirmations } : {}),
          looks: r.looks,
          ...(r.utxoView ? { utxoView: r.utxoView } : {}),
          ...(r.cursor ? { cursor: r.cursor } : {}),
          derived: r.derived
        });
        return;
      }
      const rows: Record<string, string | undefined> = renderTxStatusRows({
        txId: r.txId,
        network: r.network,
        derived: r.derived,
        look: r.lastObservationArtifactId
          ? { taken: true, artifactId: r.lastObservationArtifactId }
          : { taken: false, reason: "a simulator txId: there is no network to observe" }
      });
      // Demo-ready: the node's UTXO view after the target was reached (a view, not a state).
      if (r.utxoView) {
        rows["UTXO View"] = utxoViewRow(r.utxoView);
      }
      // RC1 · D2: a tx accepted before the wait started, found by the bounded walk back (how the scan start was chosen)
      if (r.cursor?.origin === "lookback" && r.cursor.lookback) {
        rows["Scan Start"] =
          `${r.cursor.hash} (DAA score ${r.cursor.daaScore}): accepted before this wait started, found by walking back ` +
          `${r.cursor.lookback.steps} chain block(s) from the sink (--lookback ${r.cursor.lookback.limit})`;
      }
      UI.causality(
        r.outcome === "synthetic"
          ? `${r.derived.status}: executed by the HardKAS simulator; there is no network to wait for`
          : `Reached ${r.until.toUpperCase()}: ${stateHeadline(r.derived)}`,
        rows,
        undefined,
        r.outcome === "synthetic" ? "info" : "ok"
      );
    });

  tx.command("verify <path>")
    .description(
      `Perform deep semantic verification of a transaction plan ${UI.maturity("preview")}`
    )
    .option("--json", "Output as JSON", false)
    .action(async (path, options) => {
      try {
        const { runTxVerify } = await import("../runners/tx-verify-runner.js");
        await runTxVerify({ path, json: options.json, workspaceRoot: invocationWorkspaceRoot() });
      } catch (e) {
        throw e;
      }
    });

  // SURFACE-TRUTH-1B (ST-H): disabled in this build, so it is hidden and refuses (it used to be listed by `tx --help`
  // with a description of what it would do, and refused every call).
  tx.command("trace <txId>", { hidden: true })
    .description("Disabled in this build: refuses with TX_TRACE_DISABLED")
    .action(async (txId: string) => {
      const { HardkasCliError } = await import("../cli-errors.js");
      throw new HardkasCliError("TX_TRACE_DISABLED", "Tracing is temporarily disabled while the query API stabilizes.");
    });

  tx.command("compare <simulatedPath> <realPath>")
    .description(
      `Compare simulated vs real receipts for fidelity ${UI.maturity("stable")}`
    )
    .action(async (simulatedPath, realPath) => {
      try {
        const { runTxCompare } = await import("../runners/tx-compare-runner.js");
        await runTxCompare({ simulatedPath, realPath });
      } catch (e) {
        throw e;
      }
    });
}
