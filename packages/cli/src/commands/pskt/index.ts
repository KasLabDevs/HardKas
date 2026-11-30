import { Command } from "commander";
import { UI } from "../../ui.js";
import { registerCapabilitiesCommand } from "./capabilities.js";
import { registerInspectCommand } from "./inspect.js";
import { registerVerifyCommand } from "./verify.js";
import { registerExportCommand } from "./export.js";
import { registerImportCommand } from "./import.js";
import { registerSignCommand } from "./sign.js";
import { registerMergeCommand } from "./merge.js";
import { registerFinalizeCommand } from "./finalize.js";
import { registerExtractCommand } from "./extract.js";

export function registerPsktCommands(program: Command) {
  // SURFACE-TRUTH-1B (ST-C): backed by the local kaspa-wasm PSKT adapter (`kaspa-wasm-local`); hidden/experimental while
  // `--account`/`--keystore`/`--key-stdin` and `import` are incomplete (`@hardkas/pskt-native` stays private/on-hold).
  const pskt = program
    .command("pskt", { hidden: true })
    .description(
      `Portable Signing Sessions (PSKT, local kaspa-wasm adapter) ${UI.maturity("experimental")}`
    );

  pskt.hook("preAction", () => {
    if (!process.env.HARDKAS_EXPERIMENTAL) {
      console.warn(
        "\n⚠️  WARNING: 'pskt' is experimental (uses local kaspa-wasm PSKT adapter; see `hardkas pskt capabilities`). Set HARDKAS_EXPERIMENTAL=1 to silence this warning.\n"
      );
    }
  });

  registerCapabilitiesCommand(pskt);
  registerInspectCommand(pskt);
  registerVerifyCommand(pskt);
  registerExportCommand(pskt);
  registerImportCommand(pskt);
  registerSignCommand(pskt);
  registerMergeCommand(pskt);
  registerFinalizeCommand(pskt);
  registerExtractCommand(pskt);
}
