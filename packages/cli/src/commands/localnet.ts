import { Command } from "commander";
import { UI } from "../ui.js";
import {
  runLocalnetFork,
  runLocalnetFund,
  runLocalnetStart,
  runLocalnetStatus,
  runLocalnetStop
} from "../runners/localnet-runners.js";
import { runLocalnetSeed } from "../runners/localnet-treasury.js";
import { parseKasToSompi } from "@hardkas/core";
import { invocationWorkspaceRoot } from "../workspace-root.js";
import { HardkasCliError, HardkasExitCode } from "../cli-errors.js";

/**
 * B4 (audit 2026-11-13): `--timeout` is a positive whole number of milliseconds, refused (exit 2) before anything is contacted.
 * It was `parseInt`, so "abc" became NaN: the treasury transaction went out and the wait "timed out" at once.
 */
export function parseLocalnetTimeoutMs(raw: unknown): number {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new HardkasCliError(
      "LOCALNET_TIMEOUT_INVALID",
      `--timeout must be a positive whole number of milliseconds, got '${String(raw)}'. Nothing was done.`,
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }
  return Number(text);
}

/** B4: a KAS amount that must be above zero (a seed amount, a treasury transfer); anything else is a usage error (exit 2). */
export function parsePositiveKasOption(raw: unknown, flag: string, code: string): bigint {
  let sompi: bigint | undefined;
  let why = "it is not above zero";
  try {
    sompi = parseKasToSompi(String(raw ?? ""));
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  if (sompi === undefined || sompi <= 0n) {
    throw new HardkasCliError(code, `${flag} must be a positive KAS amount, got '${String(raw)}' (${why}). Nothing was done.`, {
      exitCode: HardkasExitCode.USAGE_ERROR
    });
  }
  return sompi;
}

export function registerLocalnetCommands(program: Command): void {
  const localnet = program
    .command("localnet")
    .description("Manage localnet state and snapshots");

  localnet
    .command("start")
    .description(`Start (or adopt) the Docker rusty-kaspad node for the toccata-v2 profile and create dev accounts alice…erin; needs Docker ${UI.maturity("stable")}`)
    .option("--profile <name>", "Localnet profile: toccata-v2 (the only one, required; or use --toccata)")
    .option("--toccata", "Shortcut for --profile toccata-v2", false)
    .option("--seed", "Distribute an initial exact balance (default 100 KAS) to empty dev accounts from the localnet Treasury after start (its key is public by design, the same on every HardKAS localnet, and used on simnet only)", false)
    .option("--seed-amount <kas>", "KAS per account when --seed is set", "100")
    .option("--stop-miner", "With --seed: leave the chain stopped after seeding", false)
    .option("--detached", "No effect: the node always runs as a detached Docker container", false)
    .option("--json", "Output as JSON", false)
    .action(async (opts) => {
      await runLocalnetStart({
        profile: opts.toccata ? "toccata-v2" : opts.profile,
        seed: !!opts.seed,
        ...(opts.seed ? { seedAmountSompi: parsePositiveKasOption(opts.seedAmount, "--seed-amount", "LOCALNET_SEED_INVALID_AMOUNT") } : {}),
        stopMiner: !!opts.stopMiner,
        json: opts.json,
        workspaceRoot: process.cwd()
      });
    });

  localnet
    .command("stop")
    .description(`Stop the Docker rusty-kaspad node of the toccata-v2 profile and its miner; needs Docker ${UI.maturity("stable")}`)
    .option("--profile <name>", "Localnet profile: toccata-v2 (the only one)", "toccata-v2")
    .option("--toccata", "Shortcut for --profile toccata-v2", false)
    .option("--json", "Output as JSON", false)
    .action(async (opts) => {
      await runLocalnetStop({
        profile: opts.toccata ? "toccata-v2" : opts.profile,
        json: opts.json,
        workspaceRoot: process.cwd()
      });
    });

  localnet
    .command("reset")
    .description(
      `Start the localnet over from an empty chain: stop the Docker toccata-v2 node and its miner and remove this workspace's chain data (.hardkas/kaspad); a running node whose chain is another workspace's is refused; dev accounts, keys and records are kept; needs Docker ${UI.maturity("stable")}`
    )
    .option("--yes", "Confirm the removal of this workspace's chain data (required with --json)", false)
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output as JSON", false)
    .action(async (opts) => {
      // the reset acts on the workspace whose hardkas.config.* it runs under (its .hardkas/kaspad and its lock), never on
      // a bare current directory
      const { loadHardkasConfig } = await import("@hardkas/config");
      const workspace = await loadHardkasConfig();
      if (!workspace.path) {
        throw new HardkasCliError(
          "WORKSPACE_NOT_FOUND",
          `No HardKAS workspace (hardkas.config.*) at or above ${process.cwd()}; 'localnet reset' removes a workspace's chain data and runs only inside one. Nothing was reset.`,
          { exitCode: HardkasExitCode.USAGE_ERROR }
        );
      }
      if (opts.json && !opts.yes) {
        throw new HardkasCliError(
          "INTERACTIVE_PROMPT_IN_JSON_MODE",
          "'localnet reset --json' cannot ask for confirmation. Pass --yes to confirm. Nothing was reset.",
          { exitCode: HardkasExitCode.USAGE_ERROR }
        );
      }
      const lockTimeoutMs = Number.parseInt(String(opts.lockTimeout), 10);
      const { withLock } = await import("@hardkas/core");
      const { runLocalnetReset } = await import("../runners/localnet-reset-runner.js");
      try {
        await withLock(
          {
            rootDir: workspace.cwd,
            name: "node",
            command: "hardkas localnet reset",
            wait: !!opts.waitLock,
            timeoutMs: Number.isFinite(lockTimeoutMs) && lockTimeoutMs > 0 ? lockTimeoutMs : 30000
          },
          async () => {
            if (!opts.yes) {
              const confirmed = await UI.confirm(`This stops the localnet and deletes this workspace's chain data (${workspace.cwd}${"/"}.hardkas/kaspad). Continue?`);
              if (!confirmed) {
                console.log("  Aborted. Nothing was reset.");
                return;
              }
            }
            await runLocalnetReset({ workspaceRoot: workspace.cwd, json: !!opts.json });
          }
        );
      } catch (e: any) {
        // a held lock is rendered as every node command renders it; anything else is the command's own error
        if (["LOCK_HELD", "LOCK_TIMEOUT", "STALE_LOCK"].includes(String(e?.code ?? ""))) {
          const { handleLockError } = await import("../ui.js");
          handleLockError(e);
          return;
        }
        throw e;
      }
    });

  localnet
    .command("status")
    .description(`Show localnet status ${UI.maturity("stable")}`)
    .option("--json", "Output as JSON", false)
    .action(async (opts) => {
      await runLocalnetStatus({
        json: opts.json,
        workspaceRoot: process.cwd()
      });
    });

  localnet
    .command("fund <identifier>")
    .description(`Fund a local Toccata/simnet account ${UI.maturity("stable")}`)
    .option("--profile <name>", "Funding profile", "toccata-v2")
    .option(
      "--amount <kas>",
      "KAS to fund: without --treasury, mine to the account until its mature balance grows by this amount; with --treasury, transfer exactly this amount from the localnet Treasury",
      "1000"
    )
    .option(
      "--treasury",
      "Transfer exactly --amount KAS from the localnet Treasury instead of mining to the account (an amount too large for one transaction is sent in several). The Treasury key is public by design, the same on every HardKAS localnet, and used on simnet only",
      false
    )
    .option("--timeout <ms>", "Funding/maturity wait timeout in ms", "300000")
    .option("--keep-miner", "Keep mining to the funded account after funding (its balance keeps growing)", false)
    .option("--stop-miner", "Leave the chain stopped after funding: no new blocks until you mine again", false)
    .option("--json", "Output as JSON", false)
    .action(async (identifier, opts) => {
      const timeoutMs = parseLocalnetTimeoutMs(opts.timeout);
      await runLocalnetFund({
        identifier,
        amountSompi: opts.treasury
          ? parsePositiveKasOption(opts.amount, "--amount", "LOCALNET_FUND_INVALID_AMOUNT")
          : parseKasToSompi(opts.amount),
        profile: opts.profile,
        timeoutMs,
        treasury: !!opts.treasury,
        keepMiner: opts.keepMiner,
        stopMiner: opts.stopMiner,
        json: opts.json,
        workspaceRoot: process.cwd()
      });
    });

  localnet
    .command("seed")
    .description(
      `Distribute an exact initial KAS balance to dev accounts from the localnet Treasury (1 -> N; the Treasury key is public by design, the same on every HardKAS localnet, and used on simnet only) ${UI.maturity("stable")}`
    )
    .option("--profile <name>", "Funding profile", "toccata-v2")
    .option("--amount <kas>", "KAS per dev account", "100")
    .option("--only-empty", "Only fund accounts whose balance is currently 0", false)
    .option("--accounts <names>", "Comma-separated account names or simnet addresses to seed")
    .option("--timeout <ms>", "Funding/confirmation timeout in ms", "300000")
    .option("--stop-miner", "Leave the chain stopped after seeding: no new blocks until you mine again", false)
    .option("--json", "Output as JSON", false)
    .action(async (opts) => {
      const accounts =
        typeof opts.accounts === "string" && opts.accounts.trim()
          ? opts.accounts.split(",").map((s: string) => s.trim()).filter(Boolean)
          : undefined;
      const amountSompi = parsePositiveKasOption(opts.amount, "--amount", "LOCALNET_SEED_INVALID_AMOUNT");
      const timeoutMs = parseLocalnetTimeoutMs(opts.timeout);
      await runLocalnetSeed({
        amountSompi,
        onlyEmpty: !!opts.onlyEmpty,
        ...(accounts ? { accounts } : {}),
        profile: opts.profile,
        timeoutMs,
        stopMiner: !!opts.stopMiner,
        json: !!opts.json,
        workspaceRoot: invocationWorkspaceRoot()
      });
    });

  // CLI-LOCALNET-ACCOUNT-HELP-1: real simnet accounts (Execution Worlds); the synthetic ones are `simulator account`.
  const accountCmd = localnet
    .command("account")
    .description("Manage real simnet accounts for the local node");

  accountCmd
    .command("create <name>")
    .description(`Create a real simnet account: a random key, stored in plaintext in .hardkas/accounts.real.json ${UI.maturity("stable")}`)
    .option("--json", "Output as JSON", false)
    .action(async (name: string, options: any) => {
      const { runLocalnetAccountCreate } =
        await import("../runners/localnet-account-runners.js");
      await runLocalnetAccountCreate(name, options);
    });

  localnet
    .command("fork")
    .description(
      `Copy the current UTXOs of some addresses from a node into a simulator state file ${UI.maturity("preview")}`
    )
    .requiredOption("--network <name>", "Network to fork from")
    .option("--addresses <addrs...>", "Addresses whose UTXOs are copied, separated by spaces")
    .requiredOption(
      "--at-daa-score <score>",
      "Required label recorded with the snapshot; the UTXOs copied are always the node's current ones"
    )
    .option("--output <path>", "State file to write (default: .hardkas/localnet.json, replaced)")
    .option("--json", "Not implemented yet: no JSON is printed", false)
    .action(async (opts) => {
      await runLocalnetFork({
        network: opts.network,
        addresses: opts.addresses || [],
        atDaaScore: opts.atDaaScore,
        outputPath: opts.output,
        workspaceRoot: process.cwd()
      });
    });

  const snapshotCmd = localnet
    .command("snapshot")
    .description("Manage HardKAS localnet snapshots");

  snapshotCmd
    .command("verify <idOrName>")
    .description(`Verify the integrity of a snapshot ${UI.maturity("preview")}`)
    .option("--json", "Output as JSON", false)
    .action(async (idOrName: string, options: { json: boolean }) => {
      const { runSnapshotVerify } = await import("../runners/snapshot-verify-runner.js");
      // WORKSPACE-AUTHORITY-1 (WA-I0): the snapshot commands act on the invocation's one workspace root
      await runSnapshotVerify({ idOrName, ...options, workspaceRoot: invocationWorkspaceRoot() });
    });

  snapshotCmd
    .command("create <name>")
    .description(
      `Create a deterministic snapshot of current localnet state ${UI.maturity("stable")}`
    )
    .option(
      "--consensus-validated",
      "Not supported: refused (SNAPSHOT_CONSENSUS_VALIDATION_UNSUPPORTED, exit 2). HardKAS does not validate snapshots against consensus, so a snapshot never declares it",
      false
    )
    .option("--json", "Output as JSON", false)
    .action(
      async (name: string, options: { consensusValidated: boolean; json: boolean }) => {
        const { runSnapshotCreate } =
          await import("../runners/snapshot-create-runner.js");
        await runSnapshotCreate({
          name,
          consensusValidated: options.consensusValidated,
          json: options.json,
          workspaceRoot: invocationWorkspaceRoot()
        });
      }
    );

  snapshotCmd
    .command("replay <name>")
    .description(
      `Restore a snapshot's missing artifacts into the workspace; never removes or overwrites one ${UI.maturity("stable")}`
    )
    .option("--json", "Output as JSON", false)
    .action(async (name: string, options: { json: boolean }) => {
      const { runSnapshotReplay } = await import("../runners/snapshot-replay-runner.js");
      await runSnapshotReplay({ name, json: options.json, workspaceRoot: invocationWorkspaceRoot() });
    });
}
