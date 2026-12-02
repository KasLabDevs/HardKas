/*
 * FINDINGS-CHECK 2026-12-02 · acquireLock: a stale-lock recovery removes only the file it judged, one recoverer at a time.
 * Two acquisitions that judged the same dead (or corrupt) lock each unlinked whatever stood at the lock path: the second
 * removed the first one's fresh lock and created its own, and both held the lock. The races are replayed in one process:
 * right after this acquisition judges the lock, the file is swapped for another holder's (what another process's
 * recovery + acquisition does meanwhile), through the very fs call the judgment makes. A live "other holder" is the
 * parent process (process.ppid); pid 999999 stands for a dead one (as in lock.test.ts). Throwaway temp workspaces.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireLock, clearLock } from "../src/lock.js";

const made: string[] = [];
const undo: Array<() => void> = [];
afterEach(() => {
  for (const u of undo.splice(0)) u();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function workspace(): { root: string; lockDir: string; lockPath: string; recoveryPath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hk-lock-race-"));
  made.push(root);
  const lockDir = path.join(root, ".hardkas", "locks");
  fs.mkdirSync(lockDir, { recursive: true });
  return { root, lockDir, lockPath: path.join(lockDir, "workspace.lock"), recoveryPath: path.join(lockDir, "workspace.recover.lock") };
}

const record = (name: string, pid: number, createdAt = new Date().toISOString()) =>
  JSON.stringify({ schema: "hardkas.lock.v1", name, pid, command: "node lock-race", cwd: process.cwd(), hostname: os.hostname(), createdAt, expiresAt: null }, null, 2);

const age = (file: string, ms: number) => {
  const then = new Date(Date.now() - ms);
  fs.utimesSync(file, then, then);
};

/** fs[fn]'s first call on `target` runs the real call, then `meanwhile()` (the other process's move), and returns the real result. */
function afterFirstCall(fn: "readFileSync" | "statSync", target: string, meanwhile: () => void): void {
  const real = (fs as any)[fn];
  let fired = false;
  (fs as any)[fn] = function (this: unknown, p: any, ...rest: any[]) {
    const result = real.call(this, p, ...rest);
    if (!fired && typeof p === "string" && path.resolve(p) === path.resolve(target)) {
      fired = true;
      meanwhile();
    }
    return result;
  };
  undo.push(() => {
    (fs as any)[fn] = real;
  });
}

describe("FINDINGS-CHECK 2026-12-02 · acquireLock removes only the stale file it judged", () => {
  it("RR-1 a dead holder's lock replaced right after it was judged: the new holder's lock is never removed (LOCK_HELD)", async () => {
    const w = workspace();
    fs.writeFileSync(w.lockPath, record("workspace", 999999));
    const fresh = record("workspace", process.ppid, "2026-12-02T00:00:00.000Z");
    afterFirstCall("readFileSync", w.lockPath, () => {
      // meanwhile another process recovered the dead lock and took it
      fs.unlinkSync(w.lockPath);
      fs.writeFileSync(w.lockPath, fresh);
    });
    await expect(acquireLock({ rootDir: w.root, name: "workspace" })).rejects.toMatchObject({ code: "LOCK_HELD" });
    expect(fs.readFileSync(w.lockPath, "utf-8") === fresh, "the other holder's lock is still there, untouched").toBe(true);
    expect(fs.readdirSync(w.lockDir), "no recovery lock left behind").toEqual(["workspace.lock"]);
  });

  it("RR-2 a corrupt lock past the creation grace replaced right after it was judged: the new holder's lock is never removed", async () => {
    const w = workspace();
    fs.writeFileSync(w.lockPath, "{ not a lock");
    age(w.lockPath, 60_000);
    const fresh = record("workspace", process.ppid, "2026-12-02T00:00:01.000Z");
    afterFirstCall("statSync", w.lockPath, () => {
      fs.unlinkSync(w.lockPath);
      fs.writeFileSync(w.lockPath, fresh);
    });
    await expect(acquireLock({ rootDir: w.root, name: "workspace" })).rejects.toMatchObject({ code: "LOCK_HELD" });
    expect(fs.readFileSync(w.lockPath, "utf-8") === fresh).toBe(true);
    expect(fs.readdirSync(w.lockDir)).toEqual(["workspace.lock"]);
  });

  it("RR-3 an old empty lock replaced by a new holder's empty file (not written yet): same bytes, but fresh, so never removed", async () => {
    const w = workspace();
    fs.writeFileSync(w.lockPath, "");
    age(w.lockPath, 60_000);
    const fresh = record("workspace", process.ppid, "2026-12-02T00:00:02.000Z");
    afterFirstCall("statSync", w.lockPath, () => {
      fs.unlinkSync(w.lockPath);
      fs.writeFileSync(w.lockPath, ""); // the new holder created its file and has not written its record yet
      setTimeout(() => fs.writeFileSync(w.lockPath, fresh), 150);
    });
    await expect(acquireLock({ rootDir: w.root, name: "workspace", pollMs: 25 })).rejects.toMatchObject({ code: "LOCK_HELD" });
    expect(fs.readFileSync(w.lockPath, "utf-8") === fresh, "the new holder's lock, with its record").toBe(true);
    expect(fs.readdirSync(w.lockDir)).toEqual(["workspace.lock"]);
  });

  it("RR-4 a recovery in progress (its recoverer alive) is waited for, never taken over; nothing is removed if it does not finish", async () => {
    const w = workspace();
    const dead = record("workspace", 999999);
    const recovering = record("workspace.recover", process.ppid);
    fs.writeFileSync(w.lockPath, dead);
    fs.writeFileSync(w.recoveryPath, recovering);
    await expect(acquireLock({ rootDir: w.root, name: "workspace", timeoutMs: 400, pollMs: 25 })).rejects.toMatchObject({
      code: "STALE_LOCK",
      message: expect.stringMatching(/a recovery of it is in progress .* did not finish within 400 ms/)
    });
    expect(fs.readFileSync(w.lockPath, "utf-8") === dead, "the stale lock is the recoverer's to remove").toBe(true);
    expect(fs.readFileSync(w.recoveryPath, "utf-8") === recovering, "the recovery lock is never taken over").toBe(true);

    // the recoverer finishes meanwhile: the waiting acquisition then takes the lock
    setTimeout(() => {
      fs.unlinkSync(w.lockPath);
      fs.unlinkSync(w.recoveryPath);
    }, 150);
    const handle = await acquireLock({ rootDir: w.root, name: "workspace", timeoutMs: 5_000, pollMs: 25 });
    expect(handle.metadata.pid).toBe(process.pid);
    await handle.release();
    expect(fs.readdirSync(w.lockDir)).toEqual([]);
  });

  it("RR-5 a recovery that stopped halfway (its recoverer dead) blocks: STALE_LOCK naming the recovery lock; cleared with --if-dead, the next acquisition recovers", async () => {
    const w = workspace();
    const dead = record("workspace", 999999);
    const leftover = record("workspace.recover", 999999);
    fs.writeFileSync(w.lockPath, dead);
    fs.writeFileSync(w.recoveryPath, leftover);
    const err: any = await acquireLock({ rootDir: w.root, name: "workspace" }).then(
      () => undefined,
      (e) => e
    );
    expect(err?.code).toBe("STALE_LOCK");
    expect(err.message).toContain(w.recoveryPath);
    expect(err.message).toContain("'hardkas lock clear workspace.recover --if-dead'");
    expect(err.cause).toMatchObject({ name: "workspace.recover", pid: 999999, path: w.recoveryPath });
    expect(fs.readFileSync(w.lockPath, "utf-8") === dead && fs.readFileSync(w.recoveryPath, "utf-8") === leftover, "nothing removed").toBe(true);

    expect(clearLock(w.root, "workspace.recover", { ifDead: true })).toEqual({ cleared: true });
    const handle = await acquireLock({ rootDir: w.root, name: "workspace" });
    expect(handle.metadata.pid).toBe(process.pid);
    expect(fs.readdirSync(w.lockDir)).toEqual(["workspace.lock"]);
    await handle.release();
  });

  it("RR-6 the ordinary recovery of a dead holder's lock takes the lock and leaves no recovery lock behind", async () => {
    const w = workspace();
    fs.writeFileSync(w.lockPath, record("workspace", 999999));
    const handle = await acquireLock({ rootDir: w.root, name: "workspace" });
    expect(handle.metadata.pid).toBe(process.pid);
    expect(fs.readdirSync(w.lockDir)).toEqual(["workspace.lock"]);
    await handle.release();
    expect(fs.readdirSync(w.lockDir)).toEqual([]);
  });
});
