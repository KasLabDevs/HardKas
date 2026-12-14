import { assertMainnetInteractiveConfirmation, declaredNetworkIdOf, isMainnetNetworkId } from "@hardkas/core";
import { HardkasCliError, HardkasExitCode } from "./cli-errors.js";
import { getOutput } from "./output.js";
import { errorCodeOf } from "./ui.js";

/*
 * Wave 2(e) · AUX-11 — the confirmation every CLI broadcast needs, `tx send`'s rule shared by every command that sends a
 * transaction (BETA-FIX W2: `tx batch`, `wallet hd send`, `escrow fund | release | rescue-v1 broadcast`, `kcc20 deploy |
 * transfer`, the Silver on-chain commands, `accounts consolidate --execute`): without `--yes` on a network other than the
 * simulator or a local simnet nothing is planned, signed, broadcast or written, and the result is an explicit refusal
 * (exit 3 = POLICY_DENIED, code TX_SEND_CONFIRMATION_REQUIRED, `outcome: "not_executed"` in JSON) — never a dry run that
 * reads as success. On mainnet --yes never suffices: a command's own permanent guard refuses mainnet (MAINNET_*:
 * SilverScript, covenants, KCC-20, escrow, HardKAS keys), else requireBroadcastConfirmation does
 * (MAINNET_CONFIRMATION_REQUIRED). `tx send <signed.json>` is the one command that sends to mainnet: it does not ask
 * itself, sdk.tx.send asks at this computer's console after its checks (MAINNET-ONE-DOOR-1).
 */

/** The code of a broadcast refused for want of `--yes` (every command's, `tx send`'s since AUX-11). */
export const TX_SEND_CONFIRMATION_REQUIRED = "TX_SEND_CONFIRMATION_REQUIRED";

/** The networks a broadcast needs no `--yes` on: the simulator and a local simnet (`tx send`'s rule). */
export function broadcastConfirmationExempt(network: string | undefined): boolean {
  return network === "simulated" || network === "simnet";
}

/**
 * FINDINGS-CHECK 2026-12-02 · `tx send`'s exemption, decided as every other broadcasting command's is
 * (requireBroadcastConfirmation): by what each name DECLARES in the config, never by the name alone, and over every
 * network the invocation names (a --target's network included). Exempt only when at least one is named and each one
 * declares the simulator or a local simnet. A config entry called "simnet" that declares testnet-10 is testnet-10: `tx
 * send` used to exempt it from --yes by its name.
 */
export function sendConfirmationExempt(config: Record<string, any> | undefined, names: ReadonlyArray<unknown>): boolean {
  const given = names.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  return given.length > 0 && given.every((n) => broadcastConfirmationExempt(declaredNetworkIdOf(config as any, n) ?? n));
}

/** The network a name declares in the config (the name itself when it declares none): what a refusal shows. */
export function declaredNetworkName(config: Record<string, any> | undefined, name: string): string {
  return declaredNetworkIdOf(config as any, name) ?? name;
}

/** The `--yes` help of a broadcasting command: what is refused without it. */
export function broadcastYesHelp(what: string): string {
  return `Confirm the broadcast. Required unless the network is simulated or simnet: without it ${what} is refused (NOT EXECUTED, exit 3, TX_SEND_CONFIRMATION_REQUIRED) and nothing is sent or written`;
}

/** The invocation as typed, with `--yes` added: the command that confirms it. */
export function retryWithYes(argv: readonly string[] = process.argv.slice(2)): string {
  const quoted = argv.map((a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : JSON.stringify(a)));
  return ["hardkas", ...quoted, "--yes"].join(" ");
}

export interface BroadcastConfirmationRefusal {
  /** The command as the user names it ("tx send", "escrow fund", …). */
  readonly command: string;
  /** The network the broadcast would go to (as the command resolved it). */
  readonly network: string;
  readonly json?: boolean | undefined;
  /** The command that confirms it (default: this invocation with --yes). */
  readonly retry?: string | undefined;
  /** What was not done (default: "Nothing was planned, signed, broadcast or written."). */
  readonly nothingDone?: string | undefined;
}

/** The AUX-11 refusal: one JSON envelope in JSON mode, then TX_SEND_CONFIRMATION_REQUIRED (exit 3). */
export function declineUnconfirmedBroadcast(args: BroadcastConfirmationRefusal): never {
  const retry = args.retry ?? retryWithYes();
  const message =
    `NOT EXECUTED: '${args.command}' on ${args.network} requires explicit confirmation. ` +
    `${args.nothingDone ?? "Nothing was planned, signed, broadcast or written."} To execute, re-run with --yes.`;
  if (args.json) {
    getOutput().writeJson({
      ok: false,
      command: args.command,
      mode: "cli",
      outcome: "not_executed",
      code: TX_SEND_CONFIRMATION_REQUIRED,
      network: args.network,
      message,
      nextSteps: [retry]
    });
  }
  throw new HardkasCliError(TX_SEND_CONFIRMATION_REQUIRED, message, {
    exitCode: HardkasExitCode.POLICY_DENIED,
    suggestion: retry,
    context: { network: args.network }
  });
}

/**
 * MAINNET-ONE-DOOR-1 · `tx send` on mainnet in JSON mode: refused before anything is read from the node
 * (MAINNET_CONFIRMATION_REQUIRED, exit 3). A mainnet send waits for the person at this computer's console, which a
 * program reading JSON is not.
 */
export function refuseMainnetSendInJsonMode(args: { readonly command: string; readonly json?: boolean | undefined }): void {
  if (!args.json) return;
  throw new HardkasCliError(
    "MAINNET_CONFIRMATION_REQUIRED",
    `NOT EXECUTED: '${args.command}' on mainnet requires the person at this computer's console to confirm that transaction, which JSON mode does not allow. Nothing was sent or written.`,
    { exitCode: HardkasExitCode.POLICY_DENIED, context: { network: "mainnet" } }
  );
}

/**
 * MAINNET-ONE-DOOR-1 · a refusal of sdk.tx.send on mainnet (every MAINNET_* code: the question was not confirmed, the
 * plan is foreign, an input spends from a HardKAS key, the preflight cannot be turned off, a route that is not the door…)
 * said as the CLI's own: the same code and message, exit 3 (POLICY_DENIED). Nothing was sent. Any other error is returned
 * as it is.
 */
export function mainnetSendRefusalForCli(e: unknown, command: string): unknown {
  if (e instanceof HardkasCliError) return e;
  const code = errorCodeOf(e);
  if (!/^MAINNET_/.test(code)) return e;
  const message = e instanceof Error ? e.message : String(e);
  return new HardkasCliError(code, `NOT EXECUTED ('${command}'): ${message.replace(/^[A-Z][A-Z0-9_]+: /, "")}`, {
    exitCode: HardkasExitCode.POLICY_DENIED,
    context: { network: "mainnet" },
    cause: e
  });
}

/**
 * Refuses the broadcast (declineUnconfirmedBroadcast) unless `yes` is given or the network is exempt. With `config`, a
 * network name that is a config entry counts as the network it declares (an alias of simnet is simnet).
 *
 * On mainnet it always refuses: the commands that call it (`tx batch`, `wallet hd send`, the escrow, KCC-20 and Silver
 * commands) have no mainnet send. The one command that sends to mainnet, `tx send <signed.json>`, goes through
 * sdk.tx.send's question at the console (MAINNET-ONE-DOOR-1). No argument lifts this.
 */
export function requireBroadcastConfirmation(
  args: BroadcastConfirmationRefusal & { readonly yes: boolean | undefined; readonly config?: Record<string, any> | undefined }
): void {
  const network = args.config !== undefined ? (declaredNetworkIdOf(args.config as any, args.network) ?? args.network) : args.network;
  if (isMainnetNetworkId(network) || isMainnetNetworkId(args.network)) {
    assertMainnetInteractiveConfirmation([network, args.network], { ...(args.yes !== undefined ? { yes: args.yes } : {}), isTTY: Boolean(process.stdin.isTTY) && !args.json }, args.command);
    throw new HardkasCliError(
      "MAINNET_CONFIRMATION_REQUIRED",
      `NOT EXECUTED: '${args.command}' on ${network} requires interactive confirmation after reviewing the transaction summary. Nothing was broadcast or written.`,
      { exitCode: HardkasExitCode.POLICY_DENIED, context: { network } }
    );
  }
  if (args.yes === true || broadcastConfirmationExempt(network)) return;
  declineUnconfirmedBroadcast({ ...args, network });
}
