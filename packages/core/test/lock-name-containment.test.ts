import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireLock, withLock, withLocks } from "../src/lock.js";

// FOLLOWUP-CHECK 2026-12-02 (1): acquireLock built `.hardkas/locks/<name>.lock` with path.join, so a name such as
// `../x` created (and on release removed) a file outside the lock directory. Every caller in the repository passes a
// fixed name, but acquireLock, withLock and withLocks are public (@hardkas/core): a lock name is now one plain file name,
// checked like clearLock does (LOCK_NAME_INVALID), before anything is created or read.

let base: string;
let root: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "hk-lock-name-"));
  root = path.join(base, "ws");
  fs.mkdirSync(root);
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const BAD_NAMES: unknown[] = ["../escape", "..\\escape", "a/b", "a\\b", "C:escape", "con", "NUL", "aux.json", "", "   ", undefined, 42];

describe("FOLLOWUP-CHECK 2026-12-02 (1) · lock names are plain file names", () => {
  it("acquireLock refuses a name that is not one plain file name: LOCK_NAME_INVALID, nothing created anywhere", async () => {
    for (const name of BAD_NAMES) {
      await expect(acquireLock({ rootDir: root, name: name as string }), JSON.stringify(name)).rejects.toMatchObject({ code: "LOCK_NAME_INVALID" });
    }
    // refused before the lock directory was created, and nothing escaped into the parent folders
    expect(fs.existsSync(path.join(root, ".hardkas"))).toBe(false);
    expect(fs.readdirSync(base)).toEqual(["ws"]);
  });

  it("withLock and withLocks refuse it too, and their task never runs", async () => {
    let ran = false;
    await expect(withLock({ rootDir: root, name: "../escape" }, async () => void (ran = true))).rejects.toMatchObject({ code: "LOCK_NAME_INVALID" });
    await expect(withLocks(root, ["artifacts", "../escape"], async () => void (ran = true))).rejects.toMatchObject({ code: "LOCK_NAME_INVALID" });
    expect(ran).toBe(false);
    // a lock withLocks took before the refusal is released
    const locks = path.join(root, ".hardkas", "locks");
    expect(fs.existsSync(locks) ? fs.readdirSync(locks) : []).toEqual([]);
    expect(fs.readdirSync(base)).toEqual(["ws"]);
  });

  it("a plain name still locks and releases as before", async () => {
    const h = await acquireLock({ rootDir: root, name: "artifacts" });
    expect(h.path).toBe(path.join(root, ".hardkas", "locks", "artifacts.lock"));
    expect(fs.existsSync(h.path)).toBe(true);
    await h.release();
    expect(fs.existsSync(h.path)).toBe(false);
    await withLock({ rootDir: root, name: "simulator-state" }, async (handle) => {
      expect(path.basename(handle.path)).toBe("simulator-state.lock");
    });
  });
});
