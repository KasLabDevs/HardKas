// REMED-CLOSE: a workspace of its own (HARDKAS_ROOT), never the repository root's .hardkas — imported first
import { ISOLATED_ROOT } from "./helpers/isolated-root.js";
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDevServer } from "../src/server.js";

// FOLLOWUP-CHECK 2026-12-02 (4f): /api/dashboard-health looked for `.hardkas/*.lock` only — the workspace locks live in
// .hardkas/locks — and called any lock it found AMBIGUOUS (RED), a running command's included. Now: a lock held by a live
// process is HELD (a command at work, no warning); one whose process is gone or that cannot be judged is AMBIGUOUS.

const locks = path.join(ISOLATED_ROOT, ".hardkas", "locks");
const record = (name: string, pid: number) =>
  JSON.stringify({ schema: "hardkas.lock.v1", name, pid, command: `test ${name}`, cwd: ISOLATED_ROOT, hostname: os.hostname(), createdAt: new Date().toISOString(), expiresAt: null });

describe("FOLLOWUP-CHECK 2026-12-02 (4f) · dashboard-health judges the workspace locks", () => {
  const server = createDevServer({ port: 7422, host: "localhost" });
  const health = async () => {
    const res = await server.app.request("/api/dashboard-health", { headers: { host: "localhost:7422", Authorization: `Bearer ${(server as any).token}` } });
    expect(res.status).toBe(200);
    return (await res.json()) as { lockStatus: string; warnings: string[] };
  };
  afterEach(() => {
    fs.rmSync(locks, { recursive: true, force: true });
  });

  it("no lock file: OK", async () => {
    expect((await health()).lockStatus).toBe("OK");
  });

  it("a lock of .hardkas/locks held by a live process: HELD, no lock warning", async () => {
    fs.mkdirSync(locks, { recursive: true });
    fs.writeFileSync(path.join(locks, "artifacts.lock"), record("artifacts", process.pid));
    const h = await health();
    expect(h.lockStatus).toBe("HELD");
    expect(h.warnings.join("\n")).not.toMatch(/lock/i);
  });

  it("a lock of .hardkas/locks whose process is gone: AMBIGUOUS, with the warning", async () => {
    fs.mkdirSync(locks, { recursive: true });
    fs.writeFileSync(path.join(locks, "workspace.lock"), record("workspace", 999999));
    const h = await health();
    expect(h.lockStatus).toBe("AMBIGUOUS");
    expect(h.warnings).toContain("Stale or ambiguous lock files detected in workspace.");
  });
});
