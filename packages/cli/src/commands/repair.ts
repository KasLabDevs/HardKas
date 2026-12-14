import { Command } from "commander";
import path from "node:path";
import fs from "node:fs/promises";
import pc from "picocolors";
import { handleError, UI } from "../ui.js";
import { AppendCoordinator, MigrationManager, eventLedgerPath, workspaceLockFiles, removeStaleWorkspaceLock } from "@hardkas/core";
import { invocationWorkspaceRoot } from "../workspace-root.js";
import { HardkasStore, HardkasIndexer } from "@hardkas/query-store";

export function registerRepairCommand(program: Command) {
  program
    .command("repair")
    .description(
      `Report an outdated workspace, stale lock files (.hardkas/locks and .hardkas), torn JSONL tails and a corrupt query store; --force repairs them ${UI.maturity("stable")}`
    )
    .option("--json", "Output results as stable JSON schema", false)
    .option(
      "--force",
      "Apply the repairs (without it, repair only reports). A lock file is removed only when its process is gone on this host; a held, remote or unreadable lock is reported and left",
      false
    )
    .action(async (opts) => {
      try {
        await runRepair(opts);
      } catch (err) {
        handleError(err);
      }
    });
}

async function runRepair(opts: { json?: boolean; force?: boolean }) {
  if (opts.json) UI.setJsonMode(true);

  if (!opts.json) {
    UI.box("HardKAS Repair", "Automated Corruption Recovery");
  }

  // WORKSPACE-AUTHORITY-1 (WA-I0): the invocation's one workspace root
  const rootDir = invocationWorkspaceRoot();
  const hardkasDir = path.join(rootDir, ".hardkas");
  let repairedCount = 0;
  // SURFACE-TRUTH-1A (ST-I2): what this run found and whether it repaired it; the JSON status is derived from it
  // (it was a constant "success", also when a problem was found and left in place).
  const findings: Array<{ kind: string; target: string; repaired: boolean }> = [];
  const found = (kind: string, target: string, repaired: boolean) => {
    findings.push({ kind, target, repaired });
  };

  // 1. Check Version/Migrations
  try {
    const status = MigrationManager.checkVersion(rootDir);
    if (status.needsMigration) {
      UI.logHuman(
        `${pc.yellow("⚠️")} Workspace requires migration to ${status.currentVersion}.`
      );
      if (opts.force) {
        MigrationManager.migrate(rootDir);
        UI.logHuman(`${pc.green("✅")} Successfully migrated workspace.`);
        repairedCount++;
      } else {
        UI.logHuman(`   Run with --force to execute migration.`);
      }
      found("workspace-migration", rootDir, !!opts.force);
    }
  } catch (err: any) {
    UI.logHuman(`${pc.red("❌")} Version check failed: ${((err instanceof Error) ? ((err instanceof Error) ? err.message : String(err)) : String(err))}`);
    found("version-check-failed", rootDir, false);
  }

  // 2. Stale locks · FOLLOWUP-CHECK 2026-12-02 (4f): the workspace locks live in .hardkas/locks; only the keystore and
  // query-store rebuild locks (a bare PID) sit in .hardkas itself. Repair looked at .hardkas/*.lock only, so it never saw
  // the workspace locks, and --force removed what it did see without asking whether its process was alive (a running
  // rebuild's lock included). Now every lock file is judged (workspaceLockFiles) and --force removes only one whose
  // process is gone on this host, judged again first. A held lock is a command at work: left, and not a finding. A remote
  // or unreadable one cannot be judged from here: reported ("lock-unverified") and left to `hardkas lock clear`.
  try {
    for (const lock of workspaceLockFiles(rootDir)) {
      const label = lock.location === "locks" ? lock.name : `${lock.name} (in .hardkas)`;
      const who = lock.pid !== undefined ? ` (PID ${lock.pid}${lock.command ? `, ${lock.command}` : ""})` : "";
      if (lock.state === "stale") {
        if (opts.force) {
          const r = removeStaleWorkspaceLock(rootDir, lock);
          if (r.removed) {
            UI.logHuman(`${pc.green("✅")} Cleared stale lock: ${label}${who}, its process was gone.`);
            repairedCount++;
          } else {
            UI.logHuman(`${pc.yellow("⚠️")} Lock ${label} was not cleared: ${r.reason}.`);
          }
          found("lock-file", lock.path, r.removed);
        } else {
          UI.logHuman(`${pc.yellow("⚠️")} Found stale lock: ${label}${who}, its process is gone. Run with --force to clear.`);
          found("lock-file", lock.path, false);
        }
      } else if (lock.state === "held") {
        UI.logHuman(`${pc.cyan("ℹ")} Lock ${label} is held by a running process${who}: left in place.`);
      } else {
        const why = lock.state === "remote" ? "it was written on another host (or names none)" : "it holds no readable record";
        const clear =
          lock.location === "locks"
            ? `'hardkas lock clear ${lock.name} --force'`
            : `deleting ${lock.path}`;
        UI.logHuman(
          `${pc.yellow("⚠️")} Lock ${label} cannot be judged from here: ${why}. Left in place; check that no HardKAS command is running, then clear it by ${clear}.`
        );
        found("lock-unverified", lock.path, false);
      }
    }
  } catch {
    // a folder that cannot be read: nothing to judge
  }

  // 3. Repair Append Tails
  const streams = [
    { name: "Event Ledger", path: eventLedgerPath(rootDir) },
    { name: "Telemetry", path: path.join(hardkasDir, "telemetry", "telemetry.jsonl") }
  ];

  for (const stream of streams) {
    try {
      const stats = await fs.stat(stream.path);
      const isCorrupt = false; // We would need a real check here, but we'll assume we can trigger tail truncation if corrupt
      // For now, we simulate repair. AppendCoordinator handles this on next append natively.
      // But we can explicitly validate:
      const fd = await fs.open(stream.path, "r+");
      const buffer = Buffer.alloc(1024);
      let bytesRead = 0;
      let fileSize = stats.size;

      if (fileSize > 0) {
        // Read last chunk to check for newline
        const readSize = Math.min(1024, fileSize);
        await fd.read(buffer, 0, readSize, fileSize - readSize);
        const tail = buffer.toString("utf-8", 0, readSize);
        if (!tail.endsWith("\n")) {
          UI.logHuman(`${pc.yellow("⚠️")} ${stream.name} has a corrupt tail.`);
          let truncated = false;
          if (opts.force) {
            // naive truncate to last newline
            const lastNewline = tail.lastIndexOf("\n");
            if (lastNewline !== -1) {
              const truncateTo = fileSize - readSize + lastNewline + 1;
              await fd.truncate(truncateTo);
              UI.logHuman(
                `${pc.green("✅")} Truncated ${stream.name} at byte ${truncateTo}.`
              );
              repairedCount++;
              truncated = true;
            }
          } else {
            UI.logHuman(`   Run with --force to truncate corrupt tail.`);
          }
          found("corrupt-tail", stream.path, truncated);
        }
      }
      await fd.close();
    } catch (err) {
      // file might not exist, skip
    }
  }

  // 4. Rebuild SQLite Projection · WORKSPACE-AUTHORITY-1 (WA-I3): reporting never creates or migrates the projection;
  // only --force acts on it (by deleting a corrupt one)
  try {
    const dbPath = path.join(hardkasDir, "store.db");
    const store = HardkasStore.openExisting(dbPath);
    if (!store) throw new Error("no query projection");

    const indexer = new HardkasIndexer(store.getDatabase(), {
      cwd: rootDir,
      strict: false
    });
    const idxReport = indexer.doctor();

    if (idxReport.duplicateProjections > 0 || idxReport.corruptedFiles.length > 0) {
      UI.logHuman(`${pc.yellow("⚠️")} SQLite projection is corrupt or stale.`);
      if (opts.force) {
        // Rebuild
        store.disconnect();
        await fs.unlink(dbPath);
        UI.logHuman(
          `${pc.green("✅")} Deleted corrupt SQLite projection. It will be rebuilt on next start.`
        );
        repairedCount++;
      } else {
        UI.logHuman(`   Run with --force to rebuild SQLite projection.`);
      }
      found("corrupt-projection", dbPath, !!opts.force);
    } else {
      store.disconnect();
    }
  } catch {
    // DB missing or schema error, safe to ignore
  }

  if (opts.json) {
    const left = findings.filter((f) => !f.repaired).length;
    UI.writeJson({ status: left > 0 ? "issues_found" : "success", repairedCount, unrepairedCount: left, findings });
  } else {
    UI.divider();
    UI.logHuman(`Repair cycle complete. Actions taken: ${repairedCount}`);
  }
}
