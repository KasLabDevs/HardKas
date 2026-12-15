import { Command } from "commander";
import { UI } from "../../ui.js";

export function registerSignCommand(pskt: Command) {
  pskt
    .command("sign <sessionPath>")
    .description(`Sign a PSKT session payload ${UI.maturity("experimental")}`)
    .option("--account <name>", "Name of the HardKAS L1 account to sign with")
    .option("--keystore <path>", "Path to a HardKAS keystore JSON file")
    .option("--key-stdin", "Read private key from standard input")
    .option("--private-key-file <path>", "Path to file containing raw private key (TEST ONLY)")
    .option("--external-signed <path>", "Import and verify an externally signed PSKT session or signed transaction JSON without local keys")
    .option("--plan <path>", "TxPlan artifact JSON used to verify an externally signed transaction")
    .option("--foreign-plan", "With --external-signed: the plan was not made by this user here; your own node (--network) must list every input as unspent", false)
    .option("--inputs <indexes>", "Comma-separated input indexes to sign (default: the inputs this participant is eligible for)")
    .option("--network <name>", "The network you sign for (default: the workspace's); it must be the session's, and its node must list every input to sign as unspent")
    .requiredOption("--out <outputPath>", "Path to write the updated PSKT session JSON")
    .option("--force", "Overwrite the output file if it exists", false)
    .option("--json", "Output results as JSON", false)
    .action(async (sessionPath: string, options: any) => {
      const { runPsktSign } = await import("../../runners/pskt/mutating.js");
      await runPsktSign(sessionPath, options);
    });
}
