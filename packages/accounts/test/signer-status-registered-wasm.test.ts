import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearPortableKaspaWasm, loadManagedKaspaWasmSync, registerPortableKaspaWasm } from "@hardkas/core";
import { getKaspaSigningBackendStatus } from "../src/signer-backend.js";

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT 2026-12-02 MA-02 · with a kaspa-wasm stand-in registered, `doctor signer --json` reported
// {"available":true,"name":"Kaspa WASM SDK","version":"<the stand-in's>"}. The status (what `doctor signer` prints) now
// describes the pinned SDK only, and says "registered, unverified" when a registration exists.
// -----------------------------------------------------------------------------

const standIn = { version: () => "stand-in", PrivateKey: class {} };

afterEach(() => {
  clearPortableKaspaWasm();
});

describe("MA-02 · the signing-backend status never reports a registered kaspa-wasm as the SDK", () => {
  it("RS-1 pinned SDK installed: the status shows the pinned version and flags the registration as registered, unverified", async () => {
    const pinnedVersion = String(loadManagedKaspaWasmSync().version());
    const clean = await getKaspaSigningBackendStatus();
    expect(clean.available).toBe(true);
    expect(clean).not.toHaveProperty("registeredKaspaWasm");

    registerPortableKaspaWasm(standIn);
    const status = await getKaspaSigningBackendStatus();
    expect(status.available).toBe(true);
    expect(status.version).toBe(pinnedVersion);
    expect(status.version).not.toBe("stand-in");
    expect(status.registeredKaspaWasm).toEqual({ status: "registered, unverified", usedForSigning: false });
  });

  it("RS-2 nothing installed: unavailable (it was 'available' with the stand-in's version), the registration still named", async () => {
    const previous = process.env.HARDKAS_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hk-signer-status-"));
    process.env.HARDKAS_HOME = home;
    try {
      registerPortableKaspaWasm(standIn);
      const status = await getKaspaSigningBackendStatus();
      expect(status.available).toBe(false);
      expect(status.error).toMatch(/WASM_TOOLCHAIN_NOT_INSTALLED/);
      expect(status.registeredKaspaWasm).toEqual({ status: "registered, unverified", usedForSigning: false });
    } finally {
      if (previous === undefined) delete process.env.HARDKAS_HOME;
      else process.env.HARDKAS_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
