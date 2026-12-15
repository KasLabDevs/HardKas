import { Command } from "commander";
import path from "node:path";
import pc from "picocolors";
import { handleError, UI } from "../ui.js";
import { TelemetryRotator } from "@hardkas/core";
import { invocationWorkspaceRoot } from "../workspace-root.js";

export function registerRotateCommand(program: Command) {
  program
    .command("rotate")
    .description(`Archive the telemetry stream (.hardkas/telemetry/telemetry.jsonl) once it reaches 10 MiB ${UI.maturity("stable")}`)
    .option("--json", "Output results as stable JSON schema", false)
    .option("--force", "Force rotation even if file size is below threshold", false)
    .action(async (opts) => {
      try {
        await runRotate(opts);
      } catch (err) {
        handleError(err);
      }
    });
}

async function runRotate(opts: { json?: boolean; force?: boolean }) {
  if (opts.json) UI.setJsonMode(true);

  if (!opts.json) {
    UI.box("HardKAS Rotate", "Telemetry Archival");
  }

  // WORKSPACE-AUTHORITY-1 (WA-I0): the invocation's one workspace root
  const rootDir = invocationWorkspaceRoot();

  const result = opts.force
    ? TelemetryRotator.forceRotate(rootDir)
    : TelemetryRotator.rotateIfNeeded(rootDir);

  if (opts.json) {
    UI.writeJson(result);
  } else {
    if (result.rotated) {
      UI.logHuman(`${pc.green("✅")} Telemetry rotated successfully.`);
      UI.logHuman(`   Archive Path: ${result.archivePath}`);
      UI.logHuman(`   Bytes Moved: ${result.bytesRotated}`);
    } else {
      UI.logHuman(`${pc.yellow("⚠️")} Telemetry not rotated.`);
      UI.logHuman(`   Reason: ${result.reason}`);
    }
    UI.divider();

    const segments = TelemetryRotator.listArchivedSegments(rootDir);
    UI.logHuman(`Archived Segments: ${segments.length}`);
    segments.forEach((s) => UI.logHuman(` - ${s}`));
  }
}
