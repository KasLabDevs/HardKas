import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAccountsRealGenerate } from "../src/runners/accounts-real-generate-runner.js";

// FINDINGS-CHECK 2026-12-02 · `accounts real generate` read the account store of the invocation's workspace but SAVED it
// under process.cwd() (saveRealAccountStore without { cwd }). Run from a subdirectory of the workspace, the new accounts
// went to a stray store there and the workspace's store never listed them. Now saved where it was read.
// The process's directory is a second temp dir here (process.cwd mocked), so nothing can land in the repository.

const made: string[] = [];
const tmp = (label: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `hk-gen-cwd-${label}-`));
  made.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const storeIn = (root: string) => path.join(root, ".hardkas", "accounts.real.json");

describe("FINDINGS-CHECK 2026-12-02 · accounts real generate saves the store of its workspace", () => {
  it("GC-1 workspace ≠ process directory: the account is in the workspace's store; nothing is written in the process directory", async () => {
    const ws = tmp("ws");
    const elsewhere = tmp("elsewhere");
    vi.spyOn(process, "cwd").mockReturnValue(elsewhere);
    const r = await runAccountsRealGenerate({ workspaceRoot: ws, name: "gencwd", networkId: "simnet", unsafePlaintext: true, yes: true, json: true });
    expect(r.accounts.map((a) => a.name)).toEqual(["gencwd"]);
    expect(fs.existsSync(storeIn(ws)), "the workspace's store").toBe(true);
    const saved = JSON.parse(fs.readFileSync(storeIn(ws), "utf8"));
    expect(saved.accounts.map((a: any) => a.name)).toEqual(["gencwd"]);
    expect(fs.existsSync(path.join(elsewhere, ".hardkas")), "nothing in the process directory").toBe(false);
    // a second run sees the first account (the store it reads is the one it wrote)
    await expect(runAccountsRealGenerate({ workspaceRoot: ws, name: "gencwd", networkId: "simnet", unsafePlaintext: true, yes: true, json: true })).rejects.toThrow();
    const again = await runAccountsRealGenerate({ workspaceRoot: ws, name: "gencwd2", networkId: "simnet", unsafePlaintext: true, yes: true, json: true });
    expect(again.accounts.map((a) => a.name)).toEqual(["gencwd2"]);
    expect(JSON.parse(fs.readFileSync(storeIn(ws), "utf8")).accounts.map((a: any) => a.name)).toEqual(["gencwd", "gencwd2"]);
  });
});
