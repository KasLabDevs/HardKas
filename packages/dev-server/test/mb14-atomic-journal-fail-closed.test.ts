import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AtomicJournalEscrowStore } from "../src/store/atomic-journal.js";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("MB-14 · AtomicJournalEscrowStore fails closed on corrupt JSON and live locks", () => {
  it("throws ATOMIC_JOURNAL_CORRUPT instead of overwriting corrupted state with empty store", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-mb14-corrupt-"));
    tmpDirs.push(dir);
    const filePath = path.join(dir, "journal.json");
    fs.writeFileSync(filePath, "{corrupt json", "utf8");
    expect(() => new AtomicJournalEscrowStore(filePath)).toThrow(/ATOMIC_JOURNAL_CORRUPT/);
    expect(fs.readFileSync(filePath, "utf8")).toBe("{corrupt json");
  });

  it("throws ATOMIC_JOURNAL_LOCK_TIMEOUT instead of stealing or bypassing a held lock", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-mb14-lock-"));
    tmpDirs.push(dir);
    const filePath = path.join(dir, "journal.json");
    fs.writeFileSync(filePath, JSON.stringify({ existing: { escrowId: "existing" } }), "utf8");
    const store = new AtomicJournalEscrowStore(filePath);
    const lockPath = `${filePath}.lock`;
    fs.writeFileSync(lockPath, "999999\n", "utf8");
    // Even if backdated past the old 10s steal window, must fail closed and NEVER delete lock!
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, old, old);

    expect(() => store.set("new", { escrowId: "new" } as any)).toThrow(/ATOMIC_JOURNAL_LOCK_TIMEOUT/);
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(filePath, "utf8"))).toEqual({ existing: { escrowId: "existing" } });
  });
});
