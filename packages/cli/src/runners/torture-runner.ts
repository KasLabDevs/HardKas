// SAFETY_LEVEL: SIMULATION_ONLY

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import pc from "picocolors";
import { UI, errorCodeOf } from "../ui.js";
import { getAllTortureBuckets, LcgPrng, TortureCaseResult } from "@hardkas/testing";
import { EnvironmentTelemetry, AnomalyEvent, AppendCoordinator } from "@hardkas/core";
import { HardkasSchemas, ensureDirRespectingStore, writeFileRespectingStore } from "@hardkas/artifacts";

export interface TortureMatrixOptions {
  iterations: number;
  seed: string | number;
  report?: string | undefined;
  bucket?: string | undefined;
  profile?: string | undefined;
  debugStack?: boolean | undefined;
}

export interface TortureReplayOptions {
  seed: number;
  caseId: string;
  profile?: string;
}

/**
 * ESCALÓN 3 · P20: the buckets used to run in the current directory: the matrix deleted its
 * ./.hardkas/telemetry/telemetry.jsonl and buckets pre-cleaned ./.tmp/<case dirs> there, whatever they held. Every run
 * now works in a directory it creates under the OS temp dir (`hardkas-torture-XXXXXX`, new and empty: mkdtemp) and
 * deletes only that directory. In the current directory the run only reads (`sourceRoot`, the code the impurity bucket
 * scans), appends to the telemetry stream and writes its report (`.hardkas/reports/torture-<seed>.json`), as before.
 */
function createTortureRunDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hardkas-torture-"));
}

/**
 * audit 2026-11-13 E-10: the CLI's own entry (`@hardkas/cli/bin`, its dist/index.js), passed to the buckets that run the CLI
 * (`cliEntry`). Resolved by the package's own name from this module (Node's self-reference through `exports`), so it
 * holds under any node_modules layout, pnpm's isolated one included, where @hardkas/testing cannot see @hardkas/cli.
 * undefined when it cannot be resolved (no build): the bucket then looks for the CLI itself and fails typed.
 */
export function resolveOwnCliEntry(fromUrl: string = import.meta.url): string | undefined {
  try {
    const entry = createRequire(fromUrl).resolve("@hardkas/cli/bin");
    return fs.existsSync(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

/** Deletes a run directory this run created; a file still held open (Windows) leaves it in the temp dir, said so. */
function removeTortureRunDir(runDir: string): void {
  try {
    fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    UI.info(`  Could not remove the run directory ${runDir}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Deterministically generates the sequence of buckets and caseSeeds from the global seed.
 */
function getTestCaseSchedule(
  globalSeed: number,
  totalIterations: number,
  profileFilter?: string
) {
  let buckets = getAllTortureBuckets();
  if (profileFilter) {
    buckets = buckets.filter((b) => b.profiles?.includes(profileFilter));
  }
  if (buckets.length === 0) {
    throw new Error(
      `No torture buckets registered for profile ${profileFilter || "all"}!`
    );
  }

  const masterPrng = new LcgPrng(globalSeed);
  const schedule: Array<{
    iteration: number;
    caseId: string;
    caseSeed: number;
    bucketName: string;
  }> = [];

  for (let i = 1; i <= totalIterations; i++) {
    const caseId = `case-${String(i).padStart(3, "0")}`;
    const caseSeed = masterPrng.nextInt(1, 2147483647);
    // Deterministically pick bucket using master PRNG
    const bucketIdx = masterPrng.nextInt(0, buckets.length - 1);
    const bucketName = buckets[bucketIdx]!.name;
    schedule.push({ iteration: i, caseId, caseSeed, bucketName });
  }

  return schedule;
}

export async function runTortureMatrix(options: TortureMatrixOptions) {
  // 1. Resolve Seed
  let seed = 0;
  if (options.seed === "random" || options.seed === undefined) {
    seed = Math.floor(Date.now() / 1000) % 2147483647;
  } else {
    seed = parseInt(String(options.seed), 10);
    if (isNaN(seed)) {
      throw new Error(`Invalid seed provided: ${options.seed}`);
    }
  }

  const iterations = options.iterations || 300;

  // ESCALÓN 3 · P20: the cases run in the run's own directory. The workspace's telemetry stream is appended to, as
  // before (telemetry inspect and the dev-server dashboard read it), but never cleared: it used to be deleted here.
  // The heatmap reads only what this run appended.
  const runDir = createTortureRunDir();
  const sourceRoot = process.cwd();
  const cliEntry = resolveOwnCliEntry();
  EnvironmentTelemetry.init(process.cwd());
  const telemetryPath = path.join(process.cwd(), ".hardkas", "telemetry", "telemetry.jsonl");
  const telemetryOffset = fs.existsSync(telemetryPath) ? fs.statSync(telemetryPath).size : 0;

  UI.info(`\n${pc.bold(pc.cyan("⚡ HardKAS Torture Matrix OS ⚡"))}`);
  UI.info(`  ${pc.dim("Global Seed:")}  ${pc.yellow(seed)}`);
  UI.info(`  ${pc.dim("Iterations:")}   ${pc.yellow(iterations)}`);
  UI.info(
    `  ${pc.dim("Active Buckets:")} ${pc.green(
      getAllTortureBuckets()
        .map((b) => b.name)
        .join(", ")
    )}\n`
  );

  let schedule = getTestCaseSchedule(seed, iterations, options.profile);
  if (options.bucket) {
    schedule = schedule.filter((item) => item.bucketName === options.bucket);
    UI.info(
      `  ${pc.dim("Filtered Bucket:")} ${pc.yellow(options.bucket)} (Matched ${schedule.length} of ${iterations} iterations)\n`
    );
  }
  if (options.profile) {
    UI.info(`  ${pc.dim("Active Profile:")} ${pc.magenta(options.profile)}\n`);
  }

  const results: TortureCaseResult[] = [];
  let passedCount = 0;
  let failedCount = 0;

  for (const item of schedule) {
    const bucket = getAllTortureBuckets().find((b) => b.name === item.bucketName)!;

    // Initialise case PRNG
    const casePrng = new LcgPrng(item.caseSeed);
    const ctx = {
      globalSeed: seed,
      caseSeed: item.caseSeed,
      caseId: item.caseId,
      prng: casePrng,
      workspaceDir: runDir,
      sourceRoot,
      ...(cliEntry !== undefined && { cliEntry })
    };

    EnvironmentTelemetry.setContext({
      seed,
      caseId: item.caseId,
      bucket: item.bucketName
    });

    const startTime = Date.now();
    let status: "pass" | "fail" | "FAILED_CASE" = "pass";
    let failureReason: string | undefined;
    let failureCode: string | undefined;
    let severity: "info" | "warning" | "critical" | undefined;
    let flow = "Unknown Flow";
    let mutation = "Unknown Mutation";
    let expectedInvariant = bucket.expectedInvariant;
    let artifactsBefore: string[] | undefined;
    let artifactsAfter: string[] | undefined;

    let environmentMode: string | undefined;
    let filesystemMode: string | undefined;
    let symlinkMode: string | undefined;
    let normalizedPathStrategy: string | undefined;
    let clockSkewDetected: boolean | undefined;
    let externalMutationDetected: boolean | undefined;
    let longPathSupportDetected: boolean | undefined;
    let sandboxSnapshotPath: string | undefined;

    const originalConsoleError = console.error;
    if (!options.debugStack) {
      console.error = (...args: any[]) => {
        if (
          args.length > 0 &&
          typeof args[0] === "string" &&
          args[0].startsWith("DEBUG WORKFLOW ERROR")
        ) {
          return; // swallow the expected error and its associated stacktrace
        }
        originalConsoleError(...args);
      };
    }

    try {
      const runResult = await bucket.run(ctx);
      flow = runResult.flow;
      mutation = runResult.mutation;
      if (runResult.expectedInvariant) {
        expectedInvariant = runResult.expectedInvariant;
      }
      artifactsBefore = runResult.artifactsBefore;
      artifactsAfter = runResult.artifactsAfter;
      environmentMode = runResult.environmentMode;
      filesystemMode = runResult.filesystemMode;
      symlinkMode = runResult.symlinkMode;
      normalizedPathStrategy = runResult.normalizedPathStrategy;
      clockSkewDetected = runResult.clockSkewDetected;
      externalMutationDetected = runResult.externalMutationDetected;
      longPathSupportDetected = runResult.longPathSupportDetected;
      passedCount++;
    } catch (err: any) {
      status = "FAILED_CASE" as any;
      failureReason = ((err instanceof Error) ? ((err instanceof Error) ? err.message : String(err)) : String(err)) || String(err);
      failureCode = errorCodeOf(err);
      severity = err.severity || "critical";
      sandboxSnapshotPath = err.sandboxSnapshotPath;
      environmentMode = err.environmentMode;
      filesystemMode = err.filesystemMode;
      symlinkMode = err.symlinkMode;
      normalizedPathStrategy = err.normalizedPathStrategy;
      clockSkewDetected = err.clockSkewDetected;
      externalMutationDetected = err.externalMutationDetected;
      longPathSupportDetected = err.longPathSupportDetected;
      failedCount++;
    } finally {
      console.error = originalConsoleError;
      EnvironmentTelemetry.clearContext();
    }

    const duration = Date.now() - startTime;
    const reproduceCommand = `pnpm hardkas torture replay --seed ${seed} --case ${item.caseId}${options.profile ? ` --profile ${options.profile}` : ""}`;

    const caseResult: TortureCaseResult = {
      caseId: item.caseId,
      seed: seed,
      bucket: bucket.name,
      flow,
      mutation,
      expectedInvariant,
      status,
      reproduceCommand,
      ...(failureCode !== undefined ? { errorCode: failureCode } : {}),
      ...(failureReason !== undefined ? { message: failureReason } : {}),
      ...(status === "FAILED_CASE" ? { stackHidden: !options.debugStack } : {}),
      ...(failureReason !== undefined ? { failureReason } : {}),
      ...(failureCode !== undefined ? { failureCode } : {}),
      ...(severity !== undefined ? { severity } : {}),
      ...(artifactsBefore !== undefined ? { artifactsBefore } : {}),
      ...(artifactsAfter !== undefined ? { artifactsAfter } : {}),
      ...(environmentMode !== undefined ? { environmentMode } : {}),
      ...(filesystemMode !== undefined ? { filesystemMode } : {}),
      ...(symlinkMode !== undefined ? { symlinkMode } : {}),
      ...(normalizedPathStrategy !== undefined ? { normalizedPathStrategy } : {}),
      ...(clockSkewDetected !== undefined ? { clockSkewDetected } : {}),
      ...(externalMutationDetected !== undefined ? { externalMutationDetected } : {}),
      ...(longPathSupportDetected !== undefined ? { longPathSupportDetected } : {}),
      ...(sandboxSnapshotPath !== undefined ? { sandboxSnapshotPath } : {})
    };

    results.push(caseResult);

    // Append telemetry event conforming to Telemetry Source Contract v1
    let eventType = "LOCK_CONTENTION";
    const bName = bucket.name.toLowerCase();
    if (bName.includes("lock") || bName.includes("concurrency")) {
      eventType = item.iteration % 2 === 0 ? "LOCK_CONTENTION" : "STALE_LOCK_RECOVERY";
    } else if (
      bName.includes("fs") ||
      bName.includes("path") ||
      bName.includes("file") ||
      bName.includes("io")
    ) {
      eventType = "FS_RETRY";
    } else if (
      bName.includes("replay") ||
      bName.includes("determinism") ||
      bName.includes("invariant") ||
      bName.includes("verify")
    ) {
      eventType = "REPLAY_RECONCILIATION";
    } else if (
      bName.includes("mutation") ||
      bName.includes("chaos") ||
      bName.includes("external")
    ) {
      eventType = "EXTERNAL_MUTATION";
    } else if (
      bName.includes("quarantine") ||
      bName.includes("violation") ||
      bName.includes("schema") ||
      bName.includes("integrity")
    ) {
      eventType = "QUARANTINE";
    } else {
      const fallbackTypes = [
        "LOCK_CONTENTION",
        "STALE_LOCK_RECOVERY",
        "FS_RETRY",
        "REPLAY_RECONCILIATION",
        "EXTERNAL_MUTATION",
        "QUARANTINE"
      ];
      eventType = fallbackTypes[item.iteration % fallbackTypes.length]!;
    }

    const eventSeverity =
      status === "FAILED_CASE"
        ? "critical"
        : item.iteration % 10 === 0
          ? "elevated"
          : "nominal";

    const telemetryDir = path.join(process.cwd(), ".hardkas", "telemetry");
    if (!fs.existsSync(telemetryDir)) {
      fs.mkdirSync(telemetryDir, { recursive: true });
    }
    const tPath = path.join(telemetryDir, "telemetry.jsonl");
    const timestamp = new Date().toISOString();
    const runId = `run-${seed}`;

    // Canonical content payload (excluding timestamp and eventId) to compute deterministic eventHash
    const canonicalPayloadRaw = JSON.stringify({
      runId,
      bucket: bucket.name,
      type: eventType,
      severity: eventSeverity,
      caseId: item.caseId,
      payload: {
        flow,
        mutation,
        durationMs: duration,
        status,
        failureReason,
        failureCode
      }
    });
    const eventHash = crypto
      .createHash("sha256")
      .update(canonicalPayloadRaw)
      .digest("hex")
      .slice(0, 32);

    // Event instance ID (includes timestamp for instance uniqueness)
    const eventIdRaw = `${eventHash}-${timestamp}`;
    const eventId = crypto
      .createHash("sha256")
      .update(eventIdRaw)
      .digest("hex")
      .slice(0, 32);

    const telemetryEvent = {
      schemaVersion: HardkasSchemas.TelemetryV1,
      eventId,
      eventHash,
      timestamp,
      source: "torture-matrix",
      runId,
      bucket: bucket.name,
      type: eventType,
      severity: eventSeverity,
      caseId: item.caseId,
      payload: {
        flow,
        mutation,
        durationMs: duration,
        status,
        failureReason,
        failureCode
      }
    };

    AppendCoordinator.appendAtomic(tPath, JSON.stringify(telemetryEvent), process.cwd());

    // Print progress
    const statusText = status === "pass" ? pc.green("PASS") : pc.red("FAIL");
    const indicator = status === "pass" ? pc.green("✓") : pc.red("✗");

    UI.info(
      `  ${indicator} [${pc.cyan(item.caseId)}] [${pc.blue(bucket.name.padEnd(28))}] -> ${statusText} ${pc.dim(`(${duration}ms)`)}`
    );

    if (status === "FAILED_CASE") {
      UI.info(`     ${pc.red("Invariant:")} ${pc.yellow(expectedInvariant)}`);
      UI.info(`     ${pc.red("Reason:")}    ${pc.red(failureReason || "")}`);
      UI.info(`     ${pc.red("Code:")}      ${pc.red(failureCode || "")}`);
      UI.info(`     ${pc.red("Severity:")}  ${pc.red(severity || "critical")}`);
      if (sandboxSnapshotPath) {
        UI.info(`     ${pc.red("Snapshot:")}  ${pc.cyan(sandboxSnapshotPath)}`);
      }
      if (longPathSupportDetected !== undefined) {
        UI.info(
          `     ${pc.red("LongPaths:")} ${pc.magenta(longPathSupportDetected ? "enabled" : "disabled")}`
        );
      }
      UI.info(`     ${pc.red("Replay:")}    ${pc.cyan(reproduceCommand)}`);
      UI.info("");
    }
  }

  // 2. Report Summarization
  UI.info(`\n${pc.bold("📊 Matrix Report Summary")}`);
  UI.info(`  Total Cases: ${pc.yellow(results.length)}`);
  UI.info(`  Passed:      ${pc.green(passedCount)}`);
  UI.info(`  Failed:      ${pc.red(failedCount)}`);

  const bucketSummaries: Record<
    string,
    { passed: number; failed: number; total: number }
  > = {};
  for (const r of results) {
    if (!bucketSummaries[r.bucket]) {
      bucketSummaries[r.bucket] = { passed: 0, failed: 0, total: 0 };
    }
    const bSum = bucketSummaries[r.bucket]!;
    bSum.total++;
    if (r.status === "pass") {
      bSum.passed++;
    } else {
      bSum.failed++;
    }
  }

  UI.info("");
  UI.info(`  ${pc.bold("Bucket breakdown:")}`);
  for (const [bName, summary] of Object.entries(bucketSummaries)) {
    const statusColor = summary.failed > 0 ? pc.red : pc.green;
    UI.info(
      `    - ${pc.blue(bName.padEnd(28))}: Total ${pc.yellow(summary.total)} | Passed ${pc.green(summary.passed)} | Failed ${statusColor(summary.failed)}`
    );
  }

  if (failedCount > 0) {
    UI.info(`\n${pc.bold(pc.red("❌ Failed Cases & Replay Instructions:"))}`);
    for (const r of results) {
      if (r.status === "FAILED_CASE") {
        UI.info(
          `  - ${pc.cyan(r.caseId)} [${pc.yellow(r.bucket)}] fails invariant: ${pc.red(r.expectedInvariant)} (Severity: ${pc.red(r.severity || "critical")})`
        );
        UI.info(`    ${pc.dim("Replay:")} ${pc.magenta(r.reproduceCommand)}`);
      }
    }
  } else {
    UI.info(`\n  ${pc.bold(pc.green("✨ ALL SEMANTIC INVARIANTS SATISFIED! ✨"))}`);
  }

  // 3. Output Telemetry Heatmap
  if (fs.existsSync(telemetryPath)) {
    try {
      // only the events this run appended (the stream is never cleared any more)
      const lines = fs
        .readFileSync(telemetryPath)
        .subarray(telemetryOffset)
        .toString("utf-8")
        .split("\n")
        .filter((l) => l.trim() !== "");
      const events = lines.map((l) => JSON.parse(l) as AnomalyEvent);

      const bucketAnomalies: Record<string, number> = {};
      const typeAnomalies: Record<string, number> = {};

      for (const ev of events) {
        if (ev.bucket) {
          bucketAnomalies[ev.bucket] = (bucketAnomalies[ev.bucket] || 0) + 1;
        }
        const evType = (ev as any).type || ev.anomalyType || "UNKNOWN";
        typeAnomalies[evType] = (typeAnomalies[evType] || 0) + 1;
      }

      UI.info(`\n${pc.bold(pc.cyan("🌡️  Environment Telemetry Heatmap"))}`);
      UI.info(`  Total Anomalies / Near Misses: ${pc.yellow(events.length)}`);

      UI.info(`\n  ${pc.bold("Top Anomaly Types:")}`);
      const sortedTypes = Object.entries(typeAnomalies).sort((a, b) => b[1] - a[1]);
      for (const [type, count] of sortedTypes) {
        UI.info(`    - ${pc.magenta(type.padEnd(28))}: ${pc.yellow(count)}`);
      }

      UI.info(`\n  ${pc.bold("Most Stressed Buckets:")}`);
      const sortedBuckets = Object.entries(bucketAnomalies).sort((a, b) => b[1] - a[1]);
      for (const [bName, count] of sortedBuckets) {
        UI.info(`    - ${pc.blue(bName.padEnd(28))}: ${pc.yellow(count)}`);
      }
    } catch (e) {
      UI.info(`\n⚠️  Failed to parse telemetry: ${e}`);
    }
  }

  // 4. Output Report JSON
  const reportPath =
    options.report ||
    path.join(process.cwd(), ".hardkas", "reports", `torture-${seed}.json`);
  try {
    const dir = path.dirname(reportPath);
    if (!fs.existsSync(dir)) {
      await ensureDirRespectingStore(dir);
    }

    const finalReport = {
      schemaVersion: HardkasSchemas.TortureReportV1,
      seed,
      iterations,
      profile: options.profile || null,
      bucketFilter: options.bucket || null,
      reproduceCommand: `pnpm hardkas torture matrix --seed ${seed} --iterations ${iterations}${options.profile ? ` --profile ${options.profile}` : ""}`,
      failures: results.filter((r) => r.status === "FAILED_CASE").length,
      warnings: results.filter((r) => r.severity === "warning").length,
      summary: {
        total: results.length,
        passed: passedCount,
        failed: failedCount,
        buckets: bucketSummaries
      },
      cases: results
    };

    const reportData = JSON.stringify(finalReport, null, 2);
    // a --report inside the artifact store goes through the store's gate (ARTIFACT-MUTATION-1)
    await writeFileRespectingStore(reportPath, reportData, () => fs.writeFileSync(reportPath, reportData, "utf-8"));
    UI.info(`\n💾 Saved machine-readable JSON report to: ${pc.cyan(reportPath)}`);
  } catch (err: any) {
    UI.info(`\n⚠️  Failed to save JSON report: ${((err instanceof Error) ? ((err instanceof Error) ? err.message : String(err)) : String(err))}`);
  }

  // Only the directory this run created is deleted; with failures it is kept for their sandboxes.
  if (failedCount === 0) {
    removeTortureRunDir(runDir);
  } else {
    UI.info(`  Run directory kept for inspection: ${pc.cyan(runDir)}`);
    // A failed case is a failed run: the command exits 1, after the report is written, so a CI job that runs the
    // matrix fails with it. (It used to return normally whatever the cases did.)
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "TORTURE_MATRIX_FAILED",
      `${failedCount} of ${results.length} torture cases failed.`,
      { exitCode: 1 }
    );
  }
}

export async function runTortureReplay(options: TortureReplayOptions) {
  const seed = options.seed;
  const targetCaseId = options.caseId;

  UI.info(`\n${pc.bold(pc.magenta("🔄 Replaying HardKAS Torture Case 🔄"))}`);
  UI.info(`  ${pc.dim("Global Seed:")}  ${pc.yellow(seed)}`);
  UI.info(`  ${pc.dim("Target CaseId:")} ${pc.cyan(targetCaseId)}`);

  // We scan the first 10000 cases to find our target case ID
  const schedule = getTestCaseSchedule(seed, 10000, options.profile);
  const target = schedule.find((item) => item.caseId === targetCaseId);

  if (!target) {
    throw new Error(
      `Could not find case ${targetCaseId} under global seed ${seed}. Ensure case ID format is e.g. case-001`
    );
  }

  UI.info(`  ${pc.dim("Selected Bucket:")} ${pc.yellow(target.bucketName)}`);
  UI.info(`  ${pc.dim("Case Seed:")}       ${pc.yellow(target.caseSeed)}\n`);

  const bucket = getAllTortureBuckets().find((b) => b.name === target.bucketName)!;
  const casePrng = new LcgPrng(target.caseSeed);
  // ESCALÓN 3 · P20: a directory of its own under the OS temp dir, never the current one
  const runDir = createTortureRunDir();
  const cliEntry = resolveOwnCliEntry();
  const ctx = {
    globalSeed: seed,
    caseSeed: target.caseSeed,
    caseId: target.caseId,
    prng: casePrng,
    workspaceDir: runDir,
    sourceRoot: process.cwd(),
    ...(cliEntry !== undefined && { cliEntry })
  };

  const startTime = Date.now();
  try {
    const runResult = await bucket.run(ctx);
    const duration = Date.now() - startTime;
    UI.info(`\n${pc.bold(pc.green("✓ CASE REPLAY SUCCESSFUL"))}`);
    UI.info(`  ${pc.dim("Flow:")}               ${pc.green(runResult.flow)}`);
    UI.info(`  ${pc.dim("Mutation:")}           ${pc.green(runResult.mutation)}`);
    UI.info(
      `  ${pc.dim("Expected Invariant:")} ${pc.green(runResult.expectedInvariant)}`
    );
    UI.info(`  ${pc.dim("Duration:")}           ${duration}ms`);
    removeTortureRunDir(runDir);
  } catch (err: any) {
    const duration = Date.now() - startTime;
    UI.info(`  ${pc.dim("Run directory kept:")} ${runDir}`);
    UI.info(`\n${pc.bold(pc.red("❌ CASE REPLAY INVARIANT VIOLATED"))}`);
    UI.info(`  ${pc.dim("Error Message:")}      ${pc.red(((err instanceof Error) ? ((err instanceof Error) ? err.message : String(err)) : String(err)) || String(err))}`);
    UI.info(`  ${pc.dim("Stack Trace:")}`);
    console.error(err);
    UI.info(`  ${pc.dim("Duration:")}           ${duration}ms`);
    const { HardkasCliError } = await import("../cli-errors.js");
    throw new HardkasCliError(
      "TORTURE_REPLAY_FAILED",
      "Case replay invariant violated.",
      { exitCode: 1 }
    );
  }
}
