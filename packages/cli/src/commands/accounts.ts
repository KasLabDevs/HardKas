import { getOutput } from "../output.js";
import { Command } from "commander";
import { UI } from "../ui.js";
import { runAccountsRealInit } from "../runners/accounts-real-init-runner.js";
import { runAccountsRealGenerate } from "../runners/accounts-real-generate-runner.js";
import { runAccountsBalance } from "../runners/accounts-balance-runner.js";
import { runAccountsFund, parseFundAmount } from "../runners/accounts-fund-runner.js";
import { KEY_REUSE_ACK_HELP } from "../key-reuse.js";

/** ECDSA spends · the key-scheme options of `accounts real generate|import`. */
export const ACCOUNT_ECDSA_GENERATE_HELP =
  "Make ECDSA accounts: the address is the key's ECDSA P2PK address (version 1), recorded with the account and in its keystore's authenticated metadata; HardKAS signs their payments with ECDSA (RFC 6979, low-S). Default: Schnorr";
export const ACCOUNT_ECDSA_IMPORT_HELP =
  "The key is imported as an ECDSA account: --address must be its ECDSA P2PK address (an ECDSA address without this flag is refused: ACCOUNT_KEY_SCHEME_MISMATCH). Default: Schnorr";

export function registerAccountsCommands(program: Command) {
  const accountsCmd = program.command("accounts").description("Manage HardKAS accounts");

  accountsCmd
    .command("list")
    .description(`List available HardKAS accounts ${UI.maturity("stable")}`)
    .option("--config <path>", "Path to config file")
    .option("--json", "Output as JSON", false)
    .action(async (options: { config?: string; json: boolean }) => {
      const { loadHardkasConfig } = await import("@hardkas/config");
      const { listHardkasAccounts, describeAccount } = await import("@hardkas/accounts");

      try {
        const loaded = await loadHardkasConfig(
          options.config ? { configPath: options.config } : {}
        );
        const accounts = listHardkasAccounts(loaded.config);

        if (options.json) {
          getOutput().writeJson(accounts.map((a) => describeAccount(a)));
          return;
        }

        getOutput().writeLine("HardKAS accounts");
        getOutput().writeLine("");
        for (const acc of accounts) {
          // First contact: say how the key is actually stored. Only an encrypted
          // keystore is "encrypted"; a plaintext key is labelled as such.
          const storage =
            acc.kind !== "kaspa"
              ? ""
              : acc.keystorePath
                ? " (encrypted)"
                : acc.privateKey
                  ? " (plaintext key)"
                  : "";
          getOutput().writeLine(
            `${acc.name.padEnd(12)} ${acc.address?.padEnd(24)} (${acc.kind})${storage}`
          );
        }
      } catch (e) {
        throw e;
      }
    });

  const realAccountsCmd = accountsCmd
    .command("real")
    .description("Persistent dev account store (L1)");

  realAccountsCmd
    .command("init")
    .description(`Initialize real dev account store ${UI.maturity("stable")}`)
    .option("--force", "Replace an existing store with an empty one (the old store is copied to a backup first; refused when it holds accounts, unless --discard-accounts)", false)
    .option("--discard-accounts", "With --force: confirm that a store holding accounts is replaced (its backup is still written first)", false)
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output as JSON", false)
    .action(
      async (options: {
        force: boolean;
        discardAccounts: boolean;
        waitLock: boolean;
        lockTimeout: string;
        json: boolean;
      }) => {
        const { withLock } = await import("@hardkas/core");
        try {
          await withLock(
            {
              rootDir: process.cwd(),
              name: "accounts",
              command: "hardkas accounts real init",
              wait: options.waitLock,
              timeoutMs: parseInt(options.lockTimeout)
            },
            async () => {
              const result = await runAccountsRealInit({
                force: options.force,
                discardAccounts: options.discardAccounts,
                workspaceRoot: process.cwd()
              });
              if (options.json) getOutput().writeJson(result);
              else getOutput().writeLine(result.formatted);
            }
          );
        } catch (e) {
          throw e;
        }
      }
    );

  realAccountsCmd
    .command("import")
    .description(`Import an account into the persistent store ${UI.maturity("stable")}`)
    .option("--name <name>", "Account name: letters, digits, _ and - (default: default)")
    .option("--address <address>", "Kaspa address")
    .option(
      "--network <network>",
      "Network the key is for (default: the address's: kaspasim simnet, kaspadev devnet; a kaspatest address needs testnet-<n> here or in the workspace). A mainnet network or address is refused: HardKAS takes no mainnet key (MAINNET_SIGNING_DISABLED)"
    )
    .option(
      "--private-key <hex>",
      "Deprecated. Unsafe: may leak through shell history. Prefer --private-key-stdin or --private-key-env."
    )
    .option("--private-key-stdin", "Read private key from stdin", false)
    .option("--private-key-env <env>", "Read private key from environment variable")
    .option("--password-stdin", "Read keystore password from stdin (safe)", false)
    .option(
      "--password-env <env>",
      "Read keystore password from environment variable (safe)"
    )
    .option(
      "--unsafe-plaintext",
      "Store private key in plaintext (legacy/discouraged)",
      false
    )
    .option("--fixture <name>", "Import deterministic fixture test account")
    .option("--ecdsa", ACCOUNT_ECDSA_IMPORT_HELP, false)
    .option("--acknowledge-key-reuse", `${KEY_REUSE_ACK_HELP}. Not needed with --fixture`, false)
    .option("--yes", "Skip confirmation for unsafe operations", false)
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output as JSON", false)
    .action(async (options: any) => {
      const { withLock } = await import("@hardkas/core");
      try {
        await withLock(
          {
            rootDir: process.cwd(),
            name: "accounts",
            command: "hardkas accounts real import",
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            const { runAccountsKeystoreImport } =
              await import("../runners/accounts-keystore-runners.js");
            const result = await runAccountsKeystoreImport({
              ...options,
              workspaceRoot: process.cwd()
            });
            if (options.json) getOutput().writeJson(result);
            else getOutput().writeLine(result.formatted);
          }
        );
      } catch (e) {
        throw e;
      }
    });

  realAccountsCmd
    .command("session-open <name>")
    .alias("unlock")
    .description(
      `Check that an account's encrypted keystore opens with its password; nothing is recorded ${UI.maturity("internal")}`
    )
    .option("--password-stdin", "Read password from stdin", false)
    .option("--password-env <env>", "Read password from environment variable")
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .action(async (name: string, options: any) => {
      const { withLock } = await import("@hardkas/core");
      try {
        await withLock(
          {
            rootDir: process.cwd(),
            name: "accounts",
            command: `hardkas accounts real session-open ${name}`,
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            const { runAccountsSessionOpen } =
              await import("../runners/accounts-keystore-runners.js");
            await runAccountsSessionOpen({
              name,
              ...options,
              workspaceRoot: process.cwd()
            });
          }
        );
      } catch (e) {
        throw e;
      }
    });

  realAccountsCmd
    .command("session-close <name>")
    .alias("lock")
    .description(`Clear the local dev signing session marker ${UI.maturity("internal")}`)
    .action(async (name: string) => {
      getOutput().writeLine(`\n  ℹ Account '${name}' session clear (redundant).`);
      getOutput().writeLine(
        `    The CLI is already stateless. No secrets are stored in memory between commands.\n`
      );
    });

  realAccountsCmd
    .command("change-password <name>")
    .description(`Change password for an encrypted account ${UI.maturity("stable")}`)
    // L1-CORE-1 B4: without a terminal it could not run at all (its error told the user to pass options it rejected)
    .option("--password-env <env>", "Read the current keystore password from this environment variable")
    .option("--password-stdin", "Read the current keystore password from stdin (needs --new-password-env)", false)
    .option("--new-password-env <env>", "Read the new keystore password from this environment variable (no confirmation prompt)")
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .action(async (name: string, options: any) => {
      const { withLock } = await import("@hardkas/core");
      try {
        await withLock(
          {
            rootDir: process.cwd(),
            name: "accounts",
            command: `hardkas accounts real change-password ${name}`,
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            const { runAccountsKeystoreChangePassword } =
              await import("../runners/accounts-keystore-runners.js");
            await runAccountsKeystoreChangePassword({
              name,
              workspaceRoot: process.cwd(),
              passwordEnv: options.passwordEnv,
              passwordStdin: options.passwordStdin,
              newPasswordEnv: options.newPasswordEnv
            });
          }
        );
      } catch (e) {
        throw e;
      }
    });

  realAccountsCmd
    .command("generate")
    .description(
      `Generate new real dev account(s) using Kaspa SDK ${UI.maturity("stable")}`
    )
    .option("--name <name>", "Base name for account(s)")
    .option("--count <number>", "Number of accounts to generate", "1")
    .option(
      "--network <network>",
      "Kaspa network (simnet, testnet-10; mainnet is refused: HardKAS makes no mainnet key, MAINNET_SIGNING_DISABLED)",
      "simnet"
    )
    .option("--password-stdin", "Read keystore password from stdin", false)
    .option("--password-env <env>", "Read password from environment variable")
    .option(
      "--unsafe-plaintext",
      "Generate accounts in plaintext (legacy/discouraged)",
      false
    )
    .option("--ecdsa", ACCOUNT_ECDSA_GENERATE_HELP, false)
    .option("--yes", "Skip confirmation for unsafe operations", false)
    .option("--wait-lock", "Wait for workspace lock if held", false)
    .option("--lock-timeout <ms>", "Lock wait timeout in ms", "30000")
    .option("--json", "Output as JSON", false)
    .action(async (options: any) => {
      const { withLock } = await import("@hardkas/core");
      try {
        await withLock(
          {
            rootDir: process.cwd(),
            name: "accounts",
            command: "hardkas accounts real generate",
            wait: options.waitLock,
            timeoutMs: parseInt(options.lockTimeout)
          },
          async () => {
            // Demo-ready · E20: the raw commander options go first, so the parsed count (a
            // number) is what the runner sees; commander's string "1" used to win and a
            // single `--name ana` became `ana1`.
            const result = await runAccountsRealGenerate({
              ...options,
              ...(options.name ? { name: options.name } : {}),
              count: parseInt(options.count, 10),
              networkId: options.network as any,
              workspaceRoot: process.cwd()
            });
            if (options.json) {
              // Demo-cut · AUD-21: the machine-readable result says how and where each
              // key is stored, never the key. Plaintext storage stays an explicit,
              // dangerous opt-in; printing the secret to stdout is not part of it.
              getOutput().writeJson(
                result.accounts.map((a) => ({
                  name: a.name,
                  address: a.address,
                  network: options.network ?? "simnet",
                  storage: a.keystoreRef ? "encrypted-keystore" : a.privateKey ? "plaintext" : "none",
                  unsafePlaintext: Boolean(a.privateKey) && !a.keystoreRef,
                  store: ".hardkas/accounts.real.json",
                  ...(a.keystoreRef ? { keystore: a.keystoreRef } : {}),
                  ...(a.publicKey ? { publicKey: a.publicKey } : {}),
                  ...(a.keyScheme ? { keyScheme: a.keyScheme } : {})
                }))
              );
            } else getOutput().writeLine(result.formatted);
          }
        );
      } catch (e) {
        throw e;
      }
    });

  accountsCmd
    .command("balance <identifier>")
    .description(`Show account balance ${UI.maturity("stable")}`)
    // #3: no hardcoded simnet default; without --network the workspace's default target decides.
    .option("--network <name>", "Kaspa network name (default: the workspace's default target)")
    .option("--provider <type>", "Provider mode (auto, rpc, simulated)", "auto")
    .option("--url <url>", "RPC URL (optional override)")
    .option("--insecure-transport", "Allow plaintext ws:// on a non-loopback public network endpoint (UNSAFE)", false)
    .option(
      "--local",
      "Read the simulator state file (.hardkas/localnet.json) instead of a node",
      false
    )
    .option("--json", "Output as JSON", false)
    .action(async (identifier: string, options: any) => {
      try {
        const result = await runAccountsBalance({
          identifier,
          ...(options.network ? { network: options.network } : {}),
          provider: options.provider ?? "auto",
          url: options.url ?? "",
          local: options.local,
          ...(options.insecureTransport === true ? { allowInsecureTransport: true } : {})
        });
        if (options.json) {
          getOutput().writeJson({ ok: true, command: "accounts balance", mode: "cli", result });
        } else {
          getOutput().writeLine(`\nAccount:  ${result.name}`);
          getOutput().writeLine(`Address:  ${result.address}`);
          // G7 n: sompi formatted as a bigint (Number() rounded above 2^53 sompi and printed 1e-8 for one sompi)
          const { formatSompiToKas } = await import("@hardkas/core");
          getOutput().writeLine(
            `Balance:  ${formatSompiToKas(result.balanceSompi)} KAS`
          );
          // G7 g: covenant-bound coins are in the node's balance but no payment spends them (shown only when there are some)
          if (result.covenantUtxoCount !== null && result.covenantUtxoCount > 0) {
            getOutput().writeLine(
              `Covenant: ${formatSompiToKas(result.covenantBoundSompi ?? 0n)} KAS in ${result.covenantUtxoCount} covenant-bound UTXO(s), not spendable by a payment`
            );
            getOutput().writeLine(`Spendable: ${formatSompiToKas(result.spendableSompi ?? 0n)} KAS`);
          }
          // RPC-RESPONSE-TOO-LARGE-1: a list too large to read leaves the count unknown (the balance is still the node's)
          getOutput().writeLine(`UTXOs:    ${result.utxoCount ?? "not counted (see the note)"}`);
          getOutput().writeLine(`Network:  ${result.network}`);
          if (result.note) getOutput().writeLine(`Note:     ${result.note}`);
        }
      } catch (e) {
        throw e;
      }
    });

  accountsCmd
    .command("fund <identifier>")
    .description("Fund an account (Faucet) - DEPRECATED")
    .option("--amount <kas>", "Amount in KAS to fund", "1000")
    .action(async (identifier: string, options: { amount: string }) => {
      try {
        const { getOutput } = await import("../output.js");

        getOutput().writeLine(`\n  \x1b[33mDEPRECATED:\x1b[0m`);
        getOutput().writeLine(`  This command performs synthetic funding only.`);
        getOutput().writeLine(`  `);
        getOutput().writeLine(`  Use:`);
        getOutput().writeLine(`    hardkas simulator fund ${identifier}`);
        getOutput().writeLine(`  `);
        getOutput().writeLine(`  For real local UTXOs:`);
        getOutput().writeLine(`    hardkas localnet fund ${identifier}\n`);

        const amountSompi = parseFundAmount(options.amount);
        const result = await runAccountsFund({ identifier, amountSompi });
        getOutput().writeLine(result.formatted);
      } catch (e) {
        throw e;
      }
    });

  accountsCmd
    .command("consolidate <account>")
    // CONSOLIDATE-BATCH-FITS (2026-12-04): the default batch was 256 ("max 512"), which no standard transaction holds
    // (88 Schnorr inputs at most): the planner refused it. 70 is WalletToolkit.consolidate()'s default too.
    .description(
      `Merge an account's UTXOs, smallest first, in batches (each batch one transaction to the account's own address); without --execute it only estimates the batches ${UI.maturity("preview")}`
    )
    .option("--network <name>", "Kaspa network name")
    .option("--provider <type>", "Provider mode (auto, rpc, simulated)", "auto")
    .option("--url <url>", "RPC URL (optional override)")
    .option(
      "--target-utxos <n>",
      "Stop once the account holds this many UTXOs or fewer (the last batch can leave fewer); an account that already holds this many or fewer is left as it is",
      "20"
    )
    .option(
      "--batch-size <n>",
      "UTXOs per batch, one transaction each. One standard transaction holds at most 88 Schnorr inputs: a larger batch is refused when it is planned (MULTI_TRANSACTION_PLAN_REQUIRED), before anything is signed",
      "70"
    )
    .option("--min-utxo <sompi>", "Minimum UTXO size to consolidate in sompi")
    .option("--dry-run", "Only estimate batches (default if --execute is not provided)")
    .option("--execute", "Execute the consolidation (requires --yes to broadcast)")
    .option("--yes", "Confirm broadcast for execution")
    .option("--allow-mainnet", "No effect: executing on mainnet stays refused, since HardKAS keys never sign on mainnet (MAINNET_SIGNING_DISABLED)")
    .option("--password-env <env>", "Read the encrypted account's keystore password from this environment variable (read once, before the first batch)")
    .option("--password-stdin", "Read the encrypted account's keystore password from stdin")
    .option("--json", "Output as JSON", false)
    .action(async (account: string, options: any) => {
      try {
        const { runAccountsConsolidate } =
          await import("../runners/accounts-consolidate-runner.js");
        await runAccountsConsolidate({
          account,
          network: options.network,
          provider: options.provider,
          url: options.url,
          targetUtxos: parseInt(options.targetUtxos, 10),
          batchSize: parseInt(options.batchSize, 10),
          minUtxo: options.minUtxo ? BigInt(options.minUtxo) : undefined,
          dryRun: !options.execute || options.dryRun,
          execute: options.execute === true,
          yes: options.yes === true,
          allowMainnet: options.allowMainnet === true,
          ...(options.passwordEnv ? { passwordEnv: String(options.passwordEnv) } : {}),
          ...(options.passwordStdin ? { passwordStdin: true } : {}),
          json: options.json === true
        });
      } catch (e: unknown) {
        if (((e as any).code) === "CONSOLIDATION_NOT_REQUIRED") {
          if (options.json) {
            getOutput().writeJson({ ok: true, command: "accounts consolidate", mode: "cli", result: { status: "CONSOLIDATION_NOT_REQUIRED", message: e instanceof Error ? e.message : String(e) } });
          } else {
            getOutput().writeLine(`\n  ℹ ${((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e))}\n`);
          }
          return;
        }
        throw e;
      }
    });
}
