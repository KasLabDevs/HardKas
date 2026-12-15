import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { cliDist, childEnv } from "./first-contact-helpers.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

// FOLLOWUP-CHECK 2026-12-02 (4f), on the real CLI (built dist). `hardkas repair` listed `.hardkas/*.lock` only — the
// workspace locks live in .hardkas/locks — and `--force` deleted what it found there without asking whether its process
// was alive: a running query-store rebuild's lock included. `hardkas doctor` counted the same wrong folder.
// Now every lock file is judged: --force removes only one whose process is gone on this host; a held lock is left (not
// a finding); a remote or unreadable one is reported as "lock-unverified" and left. `hardkas doctor` counts them by state.
// pid 999999 stands for a dead process; this test runner's pid for a live one.

const DEAD = 999999;
const made: string[] = [];
let ws: string;

const cli = (args: string[], cwd: string) => {
  const r = spawnSync(process.execPath, [cliDist, ...args], { cwd, env: childEnv({ DOCKER_HOST: "tcp://127.0.0.1:9" }), encoding: "utf8", timeout: 150_000 });
  return { status: r.status, stdout: r.stdout ?? "", all: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
};
const firstJson = (s: string): any => {
  for (const chunk of s.trim().split(/\r?\n(?=\{)/)) {
    try {
      return JSON.parse(chunk);
    } catch {
      /* a human line */
    }
  }
  return undefined;
};
const record = (name: string, pid: number, hostname = os.hostname()) =>
  JSON.stringify({ schema: "hardkas.lock.v1", name, pid, command: `test ${name}`, cwd: ws, hostname, createdAt: new Date().toISOString(), expiresAt: null }, null, 2);
const locks = () => path.join(ws, ".hardkas", "locks");
const lockFindings = (report: any) =>
  Object.fromEntries((report?.findings ?? []).filter((f: any) => /^lock-/.test(f.kind)).map((f: any) => [path.basename(f.target), `${f.kind}:${f.repaired}`]));

beforeAll(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-repair-locks-"));
  made.push(ws);
  fs.writeFileSync(path.join(ws, "hardkas.config.ts"), "export default {};\n");
  fs.mkdirSync(locks(), { recursive: true });
  fs.writeFileSync(path.join(locks(), "workspace.lock"), record("workspace", DEAD));
  fs.writeFileSync(path.join(locks(), "artifacts.lock"), record("artifacts", process.pid));
  fs.writeFileSync(path.join(locks(), "node.lock"), record("node", DEAD, "another-host"));
  fs.writeFileSync(path.join(locks(), "query-store.lock"), "{");
  fs.writeFileSync(path.join(ws, ".hardkas", "query-store-rebuild.lock"), String(process.pid));
  fs.writeFileSync(path.join(ws, ".hardkas", "keystore.json.lock"), String(DEAD));
});
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

describe("FOLLOWUP-CHECK 2026-12-02 (4f) · repair and doctor judge the workspace locks", () => {
  it("`repair --json` reports the stale locks of .hardkas/locks and .hardkas, and the ones it cannot judge; nothing removed", () => {
    const r = cli(["repair", "--json"], ws);
    const report = firstJson(r.stdout);
    expect(lockFindings(report), r.all).toEqual({
      "workspace.lock": "lock-file:false",
      "keystore.json.lock": "lock-file:false",
      "node.lock": "lock-unverified:false",
      "query-store.lock": "lock-unverified:false"
    });
    expect(report?.status, r.all).toBe("issues_found");
    expect(fs.readdirSync(locks()).sort()).toEqual(["artifacts.lock", "node.lock", "query-store.lock", "workspace.lock"]);
    expect(fs.existsSync(path.join(ws, ".hardkas", "keystore.json.lock"))).toBe(true);
  });

  it("`doctor --json` counts them, by state", () => {
    const r = cli(["doctor", "--json", "--timeout", "1500"], ws);
    const report = firstJson(r.stdout);
    const locksCheck = (report?.checks ?? []).find((c: any) => c.name === "Workspace locks");
    expect(locksCheck?.code, r.all).toBe("LOCKS_FOUND");
    expect(locksCheck?.message).toBe("6 lock(s) found: 2 held by a running process, 2 stale, 1 from another host, 1 unreadable");
  });

  it("`repair --force --json` removes only the locks whose process is gone; a running rebuild's lock and a live workspace lock stay", () => {
    const r = cli(["repair", "--force", "--json"], ws);
    const report = firstJson(r.stdout);
    expect(lockFindings(report), r.all).toEqual({
      "workspace.lock": "lock-file:true",
      "keystore.json.lock": "lock-file:true",
      "node.lock": "lock-unverified:false",
      "query-store.lock": "lock-unverified:false"
    });
    expect(fs.readdirSync(locks()).sort()).toEqual(["artifacts.lock", "node.lock", "query-store.lock"]);
    expect(fs.existsSync(path.join(ws, ".hardkas", "keystore.json.lock"))).toBe(false);
    // the live rebuild lock (bare PID in .hardkas) was deleted unjudged before
    expect(fs.readFileSync(path.join(ws, ".hardkas", "query-store-rebuild.lock"), "utf8")).toBe(String(process.pid));
  });
});
