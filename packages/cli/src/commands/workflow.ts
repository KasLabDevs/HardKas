import { Command } from "commander";
import { UI } from "../ui.js";
import path from "node:path";
import {
  runWorkflowRun,
  runWorkflowInspect,
  runWorkflowReplay,
  runWorkflowDiff
} from "../runners/workflow-runner.js";

export function registerWorkflowCommands(program: Command) {
  const workflowCmd = program
    .command("workflow")
    .description(
      `Programmable deterministic workflows and agent orchestration ${UI.maturity("stable")}`
    );

  workflowCmd
    .command("create <name>", { hidden: true })
    .description("Create a deterministic workflow from a template")
    .option("--template <name>", "Embedded template name")
    .option("--out <path>", "Output artifact file path")
    .option("--json", "Output the final workflow artifact as JSON", false)
    .option("--workspace <path>", "Override workspace root directory")
    .action(async (name: string, options: any) => {
      const { HardkasCliError } = await import("../cli-errors.js");
      throw new HardkasCliError("COMMAND_QUARANTINED", "workflow create is not part of the 1.0.0 local-first surface", { exitCode: 1 });
    });

  workflowCmd
    .command("run <file>")
    .description("Execute a workflow JSON definition in Agent mode")
    .option("--dry-run", "Simulate the workflow without mutating the filesystem", false)
    .option("--network <net>", "Target network (e.g. simulated, simnet, testnet-10; on mainnet no workflow step signs or sends)")
    .option("--offline", "Force offline execution (rejects real RPC connections)", false)
    .option("--timeout <ms>", "Maximum execution time in milliseconds")
    .option("--json", "Output the final workflow artifact as JSON", false)
    .action(async (file: string, options: any) => {
      await runWorkflowRun(file, options);
    });

  workflowCmd
    .command("inspect <id>")
    .description("Inspect a completed workflow artifact")
    .option("--json", "Output full artifact as JSON", false)
    .action(async (id: string, options: any) => {
      await runWorkflowInspect(id, options);
    });

  // SURFACE-TRUTH-1A: hidden; it refuses (WORKFLOW_REPLAY_UNSUPPORTED) until a real replay of a workflow's steps exists
  workflowCmd
    .command("replay <id>", { hidden: true })
    .description("Not supported: there is no workflow replay (refuses with WORKFLOW_REPLAY_UNSUPPORTED)")
    .action(async (id: string, options: any) => {
      await runWorkflowReplay(id, options);
    });

  workflowCmd
    .command("diff <a> <b>")
    .description("Compare two workflow artifacts structurally")
    .action(async (a: string, b: string, options: any) => {
      await runWorkflowDiff(a, b, options);
    });
}
