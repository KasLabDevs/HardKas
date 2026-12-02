#!/usr/bin/env node

import path from "node:path";
import { buildHardkasProgram } from "./program.js";
import { attachLedgerAppender } from "@hardkas/core";

async function main() {
  const isJson = process.argv.includes("--json");
  const isSilent = process.argv.includes("--silent") || process.argv.includes("--quiet");

  const { setGlobalOutput, createCommandOutput, installConsoleRedaction } = await import("./output.js");
  const mode = isSilent ? "silent" : isJson ? "json" : "human";
  setGlobalOutput(createCommandOutput({ mode }));
  // EVIDENCE-TRUST-1 (ET-C5): no URL credential reaches the terminal through a direct console print either.
  installConsoleRedaction();

  // WORKSPACE-AUTHORITY-1 (WA-I0): the workspace root is resolved once, here, and the event ledger, the config and every
  // workspace-aware command use that one root.
  const { resolveWorkspaceRoot, loadHardkasConfig } = await import("@hardkas/config");
  const { workspaceArgFrom, fixInvocationWorkspace } = await import("./workspace-root.js");
  // MA-03: help, the version and `security audit` never run the project's config (src/info-invocation.ts)
  const { isInfoOnlyInvocation } = await import("./info-invocation.js");
  const infoOnly = isInfoOnlyInvocation(process.argv);
  const explicitWorkspace = workspaceArgFrom(process.argv);
  let workspace: import("@hardkas/config").WorkspaceRootResolution;
  try {
    workspace = resolveWorkspaceRoot({ explicit: explicitWorkspace });
  } catch (e) {
    // MA-03: a config another account can have written (CONFIG_UNTRUSTED) decides nothing; a command fails closed on it,
    // help and the version still answer
    if (!infoOnly) throw e;
    const startDir = path.resolve(explicitWorkspace ?? process.cwd());
    workspace = { root: startDir, startDir, ...(explicitWorkspace !== undefined ? { explicit: explicitWorkspace } : {}) };
  }
  fixInvocationWorkspace(workspace);
  const workspaceRoot = workspace.root;

  attachLedgerAppender(workspaceRoot);

  let loadedConfig;
  if (!infoOnly) {
    const { getOutput } = await import("./output.js");
    try {
      loadedConfig = await loadHardkasConfig({ workspaceRoot });
      // MA-03: a config found above the directory the command started in is named, so one nobody expected is seen
      if (loadedConfig.path && mode === "human" && path.resolve(path.dirname(loadedConfig.path)) !== path.resolve(workspace.startDir)) {
        getOutput().warn(`Using HardKAS config ${loadedConfig.path} (found above ${workspace.startDir})`);
      }
    } catch (e) {
      // MA-03: reported, never swallowed. The commands that read the config load it themselves and fail with this error.
      loadedConfig = undefined;
      getOutput().warn(`Warning: the HardKAS config was not loaded: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // L2-EXT stage 2: first-party extensions installed in the project (design §3.3). The registry imports an extension
  // only after its checks pass; without one, no extension code (and nothing of @hardkas/l2 or viem) is loaded.
  const { loadExtensions } = await import("./extensions/registry.js");
  const { HARDKAS_VERSION } = await import("@hardkas/artifacts");
  const extensions = await loadExtensions({ workspaceRoot, loadedConfig, cliVersion: HARDKAS_VERSION });

  const program = buildHardkasProgram({ loadedConfig, extensions });
  // INT9 · CLI-CONTRACT-2B D1/D2: under --json a usage error commander detects (unknown option, missing argument…) is the
  // CLI's one envelope with the usage exit code (2). Commander used to print its text and call process.exit(1) itself;
  // with the override it throws instead (its message still goes to stderr), and the renderer below answers.
  if (isJson) {
    const override = (cmd: { exitOverride(): unknown; commands: readonly any[] }) => {
      cmd.exitOverride();
      for (const sub of cmd.commands) override(sub);
    };
    override(program as any);
  }

  // R0-I1: a command's result is its exit status, never an abrupt termination. The entry sets the status and returns;
  // the runtime then closes naturally, after draining its pending work (an abrupt process.exit() raced V8's background
  // WebAssembly compilation and aborted a finished command on Windows: VERIFY-EXIT-CRASH).
  try {
    await program.parseAsync(process.argv);
    // F3: a command that finished normally may have set a nonzero exit code; it is never discarded.
    // CLI-RUNTIME-CONTRACT-1: an error a command rendered and then swallowed set that code too.
    process.exitCode = process.exitCode ?? 0;
  } catch (caught: unknown) {
    let err: any = caught;
    // INT9 · CLI-CONTRACT-2B D1/D2: commander's own outcome under --json (exitOverride above): help and version keep
    // their exit 0; a usage error becomes one typed envelope with the usage exit code
    if (typeof err?.code === "string" && err.code.startsWith("commander.")) {
      if (err.exitCode === 0) {
        process.exitCode = 0;
        return;
      }
      const { HardkasCliError, HardkasExitCode } = await import("./cli-errors.js");
      const codes: Record<string, string> = {
        "commander.unknownOption": "UNKNOWN_OPTION",
        "commander.unknownCommand": "UNKNOWN_COMMAND",
        "commander.missingArgument": "MISSING_ARGUMENT",
        "commander.optionMissingArgument": "OPTION_MISSING_ARGUMENT",
        "commander.missingMandatoryOptionValue": "MISSING_MANDATORY_OPTION",
        "commander.excessArguments": "EXCESS_ARGUMENTS",
        "commander.invalidArgument": "INVALID_ARGUMENT",
        "commander.conflictingOption": "CONFLICTING_OPTIONS"
      };
      err = new HardkasCliError(codes[err.code] ?? "USAGE_ERROR", String(err.message ?? err).replace(/^error:\s*/, ""), {
        exitCode: HardkasExitCode.USAGE_ERROR,
        cause: err
      });
    }
    // CLI-RUNTIME-CONTRACT-1: the renderer owns the failure (one human rendering, one JSON envelope,
    // the typed code preserved) and the exit code follows the error — in one place, for every error type.
    const { handleError, exitCodeOf } = await import("./ui.js");
    handleError(err);
    process.exitCode = exitCodeOf(err);
  }
}

main().catch(async (err) => {
  const { handleError, exitCodeOf } = await import("./ui.js");
  handleError(err, "Fatal error");
  if (((err as any).stack)) {
    const { maskSecrets } = await import("@hardkas/core");
    const { getOutput } = await import("./output.js");
    getOutput().error(maskSecrets(((err as any).stack)));
  }
  process.exitCode = exitCodeOf(err);
});
