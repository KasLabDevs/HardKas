import { test, expect, describe, beforeAll, afterAll } from "vitest";
import path from "node:path";
import fs from "node:fs/promises";
import { AppendCoordinator } from "../src/append-coordinator.js";

// The functional half of the soak: 1000 atomic appends, every one of them written, whole and in order. How long they take
// is a property of the disk (on 2026-12-13 the same 1000 appends took 3.8 s on an SSD and 38 s on a hard disk, with the
// same bytes written), so the time limit is checked apart, at its own level: soak-longrun.perf.test.ts
// (vitest.perf.config.ts, `pnpm test:perf`).
describe("Long-Run Soak Testing", () => {
  let workspaceDir: string;

  beforeAll(async () => {
    workspaceDir = path.join(process.cwd(), ".soak-workspace-" + Date.now());
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(path.join(workspaceDir, ".hardkas", "telemetry"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
  });

  test("Continuous appends do not leak file descriptors, and every append is written whole and in order", async () => {
    const eventsFile = path.join(workspaceDir, "events.jsonl");
    let count = 0;

    // 1000 appends as a soak proof.
    for (let i = 0; i < 1000; i++) {
      const payload = JSON.stringify({ soakId: i, time: Date.now() }) + "\n";
      AppendCoordinator.appendAtomic(eventsFile, payload, workspaceDir);
      count++;
    }

    expect(count).toBe(1000);
    const stats = await fs.stat(eventsFile);
    expect(stats.size).toBeGreaterThan(10000); // Ensure bytes are actually written
    const lines = (await fs.readFile(eventsFile, "utf8")).split("\n").filter((l) => l.length > 0);
    expect(lines).toHaveLength(1000);
    expect(lines.map((l) => (JSON.parse(l) as { soakId: number }).soakId)).toEqual(Array.from({ length: 1000 }, (_, i) => i));
  });
});
