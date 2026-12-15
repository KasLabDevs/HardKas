import { describe, it, expect, vi, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { logger } from "@hardkas/observability";
import { SyncDaemon } from "../src/daemon.js";

// External finding #11 (2-dic) · SyncDaemon read the blue score through `(backend as any).client.request(...)`, and no
// backend plugin exposes a `client`: every cycle threw, was logged and retried, and nothing was ever processed. It now
// reads the backend's own blueScore() (kaspaRpcBackendPlugin has one) and says at start when a backend has none.

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sync-11-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const checkpoint = () => path.join(dir, `sync-${n++}.json`);

describe("External finding #11 · SyncDaemon follows the backend's blueScore()", () => {
  it("DB-1 · a backend with blueScore(): the daemon processes the new score and checkpoints it", async () => {
    const reads: number[] = [];
    const jobs: any = { resumePendingJobs: vi.fn(async () => {}) };
    const backend: any = {
      name: "Stub",
      capabilities: { externalState: true },
      blueScore: async () => { reads.push(Date.now()); return 777n; }
    };
    const file = checkpoint();
    const daemon = SyncDaemon.open({ backend, jobs, pollIntervalMs: 10, checkpointPath: file });
    await daemon.start();
    await vi.waitFor(() => expect(jobs.resumePendingJobs).toHaveBeenCalled(), { timeout: 5_000 });
    await daemon.stop();
    expect(reads.length).toBeGreaterThan(0);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).blueScore).toBe("777");
    expect((await daemon.status()).lastProcessedBlueScore).toBe("777");
    expect((await daemon.status()).metrics.errors).toBe(0);
  });

  it("DB-2 · a backend without blueScore(): a warning at start, each cycle fails naming it, nothing is processed", async () => {
    const warned: string[] = [];
    const errored: string[] = [];
    const warn = vi.spyOn(logger, "warn").mockImplementation((m: string) => { warned.push(m); });
    const error = vi.spyOn(logger, "error").mockImplementation((m: string, c?: any) => { errored.push(`${m} ${JSON.stringify(c ?? {})}`); });
    try {
      const jobs: any = { resumePendingJobs: vi.fn(async () => {}) };
      // the shape SyncDaemon used to read: a raw client. It is no longer looked for.
      const backend: any = {
        name: "NoBlueScore",
        capabilities: { externalState: true },
        client: { request: async () => ({ blueScore: 10n }) }
      };
      const daemon = SyncDaemon.open({ backend, jobs, pollIntervalMs: 10, checkpointPath: checkpoint() });
      await daemon.start();
      await vi.waitFor(() => expect(errored.length).toBeGreaterThan(0), { timeout: 5_000 });
      await daemon.stop();
      expect(warned.some((m) => /has no blueScore\(\) read/.test(m))).toBe(true);
      expect(errored[0]).toMatch(/NoBlueScore has no blueScore\(\) read/);
      expect(jobs.resumePendingJobs).not.toHaveBeenCalled();
      expect((await daemon.status()).lastProcessedBlueScore).toBe("0");
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  }, 30_000);
});
