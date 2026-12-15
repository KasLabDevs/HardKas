import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { workspaceLockFiles, removeStaleWorkspaceLock } from "../src/lock.js";

// FOLLOWUP-CHECK 2026-12-02 (4f): `hardkas repair`, `hardkas doctor` and the dev-server's health looked for
// `.hardkas/*.lock` only — the workspace locks live in .hardkas/locks — and `repair --force` removed what it found there
// without asking whether its process was alive. workspaceLockFiles judges every lock file of a workspace (held / stale /
// remote / unreadable) without touching it; removeStaleWorkspaceLock removes only a stale one, judged again first.
// pid 999999 stands for a dead process (as in lock.test.ts); the test runner's own pid for a live one.

const DEAD = 999999;
let root: string;
const locks = () => path.join(root, ".hardkas", "locks");
// hostname null: a record that names no host
const record = (name: string, pid: number, hostname: string | null = os.hostname()) =>
  JSON.stringify({ schema: "hardkas.lock.v1", name, pid, command: `test ${name}`, cwd: root, ...(hostname !== null ? { hostname } : {}), createdAt: new Date().toISOString(), expiresAt: null }, null, 2);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ws-locks-"));
  fs.mkdirSync(locks(), { recursive: true });
  fs.writeFileSync(path.join(locks(), "held.lock"), record("held", process.pid));
  fs.writeFileSync(path.join(locks(), "stale.lock"), record("stale", DEAD));
  fs.writeFileSync(path.join(locks(), "remote.lock"), record("remote", DEAD, "another-host"));
  fs.writeFileSync(path.join(locks(), "nohost.lock"), record("nohost", DEAD, null));
  fs.writeFileSync(path.join(locks(), "torn.lock"), "{");
  fs.mkdirSync(path.join(locks(), "folder.lock")); // not a lock file
  // the bare-PID locks in .hardkas itself
  fs.writeFileSync(path.join(root, ".hardkas", "query-store-rebuild.lock"), String(process.pid));
  fs.writeFileSync(path.join(root, ".hardkas", "keystore.json.lock"), String(DEAD));
  fs.writeFileSync(path.join(root, ".hardkas", "empty.lock"), "");
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const byName = () => Object.fromEntries(workspaceLockFiles(root).map((l) => [`${l.location}/${l.name}`, l]));

describe("FOLLOWUP-CHECK 2026-12-02 (4f) · every lock file of a workspace, judged", () => {
  it("finds the workspace locks in .hardkas/locks and the bare-PID locks in .hardkas, each with its state", () => {
    const all = byName();
    expect(Object.fromEntries(Object.entries(all).map(([k, l]) => [k, l.state]))).toEqual({
      "locks/held": "held",
      "locks/nohost": "remote",
      "locks/remote": "remote",
      "locks/stale": "stale",
      "locks/torn": "unreadable",
      "hardkas/empty": "unreadable",
      "hardkas/keystore.json": "stale",
      "hardkas/query-store-rebuild": "held"
    });
    expect(all["locks/stale"]).toMatchObject({ pid: DEAD, command: "test stale", path: path.join(locks(), "stale.lock") });
    expect(all["hardkas/query-store-rebuild"]).toMatchObject({ pid: process.pid, path: path.join(root, ".hardkas", "query-store-rebuild.lock") });
    // judging removes nothing
    expect(fs.readdirSync(locks()).sort()).toEqual(["folder.lock", "held.lock", "nohost.lock", "remote.lock", "stale.lock", "torn.lock"]);
  });

  it("removes a stale lock only, in either place; a held, remote or unreadable one is never removed", () => {
    for (const lock of workspaceLockFiles(root)) {
      const r = removeStaleWorkspaceLock(root, lock);
      expect(r.removed, `${lock.location}/${lock.name} ${lock.state}`).toBe(lock.state === "stale");
    }
    expect(fs.readdirSync(locks()).sort()).toEqual(["folder.lock", "held.lock", "nohost.lock", "remote.lock", "torn.lock"]);
    expect(fs.readdirSync(path.join(root, ".hardkas")).filter((f) => f.endsWith(".lock")).sort()).toEqual(["empty.lock", "query-store-rebuild.lock"]);
  });

  it("a stale lock taken over after it was judged (a new holder's record) is not removed", () => {
    const all = byName();
    fs.writeFileSync(path.join(locks(), "stale.lock"), record("stale", process.pid));
    fs.writeFileSync(path.join(root, ".hardkas", "keystore.json.lock"), String(process.pid));
    expect(removeStaleWorkspaceLock(root, all["locks/stale"]!)).toMatchObject({ removed: false });
    expect(removeStaleWorkspaceLock(root, all["hardkas/keystore.json"]!)).toMatchObject({ removed: false });
    expect(fs.existsSync(path.join(locks(), "stale.lock"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".hardkas", "keystore.json.lock"))).toBe(true);
  });

  it("a workspace without .hardkas has no lock files", () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ws-locks-bare-"));
    try {
      expect(workspaceLockFiles(bare)).toEqual([]);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});
