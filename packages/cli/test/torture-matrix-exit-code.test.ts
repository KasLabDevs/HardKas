/**
 * `torture matrix` returned normally whatever its cases did: with 174 of 300 cases failed the command exited 0, so the
 * CI job that runs it could not fail (found 2026-12-12; the published 1.0.1 behaves the same). A failed case is now a
 * failed run: the report is written first, the run directory is kept, and the command rejects with exit code 1.
 * The buckets are replaced here by one that fails on demand, as in torture-isolation-p20.test.ts: no node, no network.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const control = vi.hoisted(() => ({ failCaseIds: new Set<string>(), workspaceDirs: [] as string[] }));

vi.mock("@hardkas/testing", async (importOriginal) => {
  const actual: any = await importOriginal();
  const bucket = {
    name: "exit-code-on-demand",
    expectedInvariant: "fails when told to",
    async run(ctx: any) {
      control.workspaceDirs.push(ctx.workspaceDir);
      if (control.failCaseIds.has(ctx.caseId)) throw new Error(`told to fail ${ctx.caseId}`);
      return { flow: "pass or fail on demand", mutation: "none" };
    }
  };
  return { ...actual, getAllTortureBuckets: () => [bucket] };
});

const { runTortureMatrix } = await import("../src/runners/torture-runner.js");

let project: string;
let startedIn: string;

beforeEach(() => {
  control.failCaseIds.clear();
  control.workspaceDirs.length = 0;
  startedIn = process.cwd();
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hardkas-torture-exit-")));
  process.chdir(project);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  process.chdir(startedIn);
  vi.restoreAllMocks();
  for (const dir of new Set(control.workspaceDirs)) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

function readReport(seed: number) {
  return JSON.parse(fs.readFileSync(path.join(project, ".hardkas", "reports", `torture-${seed}.json`), "utf8"));
}

describe("torture matrix · a failed case fails the run", () => {
  it("every case passes: the command returns normally and the report says 0 failed", async () => {
    await expect(runTortureMatrix({ iterations: 3, seed: 11 })).resolves.toBeUndefined();
    expect(readReport(11).summary).toMatchObject({ total: 3, passed: 3, failed: 0 });
  });

  it("one case fails: the command rejects with exit code 1, after writing the report and keeping the run directory", async () => {
    control.failCaseIds.add("case-002");

    const err: any = await runTortureMatrix({ iterations: 3, seed: 11 }).then(
      () => undefined,
      (e) => e
    );

    expect(err, "the run must reject when a case failed").toBeDefined();
    expect(err.code).toBe("TORTURE_MATRIX_FAILED");
    expect(err.exitCode).toBe(1);
    expect(err.message).toContain("1 of 3");

    const report = readReport(11);
    expect(report.summary).toMatchObject({ total: 3, passed: 2, failed: 1 });
    expect(report.failures).toBe(1);
    expect(report.cases.filter((c: any) => c.status === "FAILED_CASE").map((c: any) => c.caseId)).toEqual(["case-002"]);

    const [runDir] = [...new Set(control.workspaceDirs)];
    expect(fs.existsSync(runDir!), "the run directory is kept for the failed case's sandbox").toBe(true);
  });
});
