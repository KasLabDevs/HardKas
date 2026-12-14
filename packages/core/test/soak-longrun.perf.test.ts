import { test, expect, describe, beforeAll, afterAll } from "vitest";
import path from "node:path";
import fs from "node:fs/promises";
import { AppendCoordinator } from "../src/append-coordinator.js";

// The performance half of the soak (vitest.perf.config.ts, `pnpm test:perf`; never in the canonical gate): 1000 atomic
// appends, each with its fsync, within 30 s. What it measures is the disk under the working directory as much as
// HardKAS: on 2026-12-13 the same appends took 3.8 s on an SSD and 38 s on a hard disk. Whether they are written whole
// and in order is checked in the canonical gate (soak-longrun.test.ts), whatever the disk.
describe("Long-Run Soak Testing · time", () => {
  let workspaceDir: string;

  beforeAll(async () => {
    workspaceDir = path.join(process.cwd(), ".soak-perf-workspace-" + Date.now());
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(path.join(workspaceDir, ".hardkas", "telemetry"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
  });

  test("1000 atomic appends take less than 30 s", async () => {
    const eventsFile = path.join(workspaceDir, "events.jsonl");
    const startTime = Date.now();
    for (let i = 0; i < 1000; i++) {
      AppendCoordinator.appendAtomic(eventsFile, JSON.stringify({ soakId: i, time: Date.now() }) + "\n", workspaceDir);
    }
    const duration = Date.now() - startTime;
    expect(duration).toBeLessThan(30000); // 1000 fsyncs: ~1-3s on Linux, ~10-15s on Windows NTFS, ~40 s on a hard disk
    const lines = (await fs.readFile(eventsFile, "utf8")).split("\n").filter((l) => l.length > 0);
    expect(lines).toHaveLength(1000);
  });
});
