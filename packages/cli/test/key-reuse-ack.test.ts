import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRealAccountStoreSync } from "@hardkas/accounts";
import { loadManagedKaspaWasmSync } from "@hardkas/core";

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT 2026-12-02 MA-01 · a Kaspa signature names no network and HardKAS derives keys as rusty-kaspa does,
// so a key imported "for testnet" also controls its mainnet address; a transaction signed with it under a testnet label
// can be valid on mainnet. `accounts real import` now says so and requires --acknowledge-key-reuse, checked before the
// key is read (KEY_REUSE_ACK_REQUIRED, exit 2); a fixture import (HardKAS's own published test keys) needs none.
// In-process: the runner `accounts real import` calls, with the key reader observed.
// -----------------------------------------------------------------------------

const seen = vi.hoisted(() => ({ keyReads: [] as string[] }));
vi.mock("../src/runners/secrets.js", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    acquirePrivateKey: async (o: any) => {
      seen.keyReads.push(String(o?.env ?? (o?.stdin ? "stdin" : "prompt")));
      return orig.acquirePrivateKey(o);
    }
  };
});
const { runAccountsKeystoreImport } = await import("../src/runners/accounts-keystore-runners.js");

const KEY_HEX = "33".repeat(32);
const wasm: any = loadManagedKaspaWasmSync();
const SIM = String(new wasm.PrivateKey(KEY_HEX).toPublicKey().toAddress("simnet").toString());

let dir = "";
const entryOf = (name: string) => loadRealAccountStoreSync({ cwd: dir })?.accounts.find((a) => a.name === name);
const settle = async (p: Promise<unknown>) => p.then(() => undefined, (e: any) => e);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-key-reuse-ack-"));
  fs.writeFileSync(path.join(dir, "hardkas.config.ts"), "export default {};\n");
  process.env.HK_KRA_PW = "key-reuse-ack-password";
  process.env.HK_KRA_PK = KEY_HEX;
  seen.keyReads.length = 0;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.HK_KRA_PW;
  delete process.env.HK_KRA_PK;
});

const base = () => ({ name: "alice", address: SIM, privateKeyEnv: "HK_KRA_PK", passwordEnv: "HK_KRA_PW", json: true, workspaceRoot: dir });

describe("MA-01 · accounts real import requires --acknowledge-key-reuse", () => {
  it("KA-1 without it: KEY_REUSE_ACK_REQUIRED (exit 2), the key is never read, nothing is written; encrypted or plaintext", async () => {
    for (const extra of [{}, { unsafePlaintext: true, yes: true }]) {
      const e: any = await settle(runAccountsKeystoreImport({ ...base(), ...extra } as any));
      expect({ code: e?.code, exitCode: e?.exitCode }).toEqual({ code: "KEY_REUSE_ACK_REQUIRED", exitCode: 2 });
      expect(e.message).toMatch(/also controls its addresses on mainnet/);
      expect(e.message).toMatch(/Nothing was read or imported/);
      expect(seen.keyReads).toEqual([]);
      expect(entryOf("alice")).toBeUndefined();
      expect(fs.existsSync(path.join(dir, ".hardkas", "keystore", "alice.json"))).toBe(false);
    }
  });

  it("KA-2 with it: the key is read and imported as before", async () => {
    await runAccountsKeystoreImport({ ...base(), acknowledgeKeyReuse: true } as any);
    expect(seen.keyReads).toEqual(["HK_KRA_PK"]);
    expect(entryOf("alice")).toMatchObject({ address: SIM, network: "simnet" });
  });

  it("KA-3 a fixture import (HardKAS's published test key) needs no acknowledgement", async () => {
    await runAccountsKeystoreImport({ fixture: "alice", json: true, workspaceRoot: dir } as any);
    expect(seen.keyReads).toEqual([]);
    expect(entryOf("alice")).toBeDefined();
  });
});
