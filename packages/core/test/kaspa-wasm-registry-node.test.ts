import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearPortableKaspaWasm, getPortableKaspaWasm, loadManagedKaspaWasmSync, registerPortableKaspaWasm } from "../src/index.js";

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT 2026-12-02 MA-02 (earlier TX-17) · `loadManagedKaspaWasmSync` returned any module registered through
// `registerPortableKaspaWasm()` (a public export of @hardkas/core/portable and @hardkas/sdk/mobile) before the pin and
// hash check, so in Node a dependency, a config file or a helper could hand every private key to a stand-in. In Node the
// managed loader now ignores the registry: it returns the pinned, verified SDK or fails closed. A host without Node (no
// managed toolchain to verify) still gets its registered instance, and the registry itself is unchanged for the portable
// code paths. The stand-in below is a plain object; nothing here signs.
// -----------------------------------------------------------------------------

const standIn = { version: () => "stand-in", PrivateKey: class {} };

afterEach(() => {
  clearPortableKaspaWasm();
});

describe("MA-02 · in Node the managed kaspa-wasm loader never returns a registered module", () => {
  it("RG-1 nothing installed: a registered stand-in does not stand in for the pinned SDK (WASM_TOOLCHAIN_NOT_INSTALLED); the registry still holds it", () => {
    const previous = process.env.HARDKAS_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hk-wasm-registry-"));
    process.env.HARDKAS_HOME = home;
    try {
      registerPortableKaspaWasm(standIn);
      let err: any;
      try {
        loadManagedKaspaWasmSync();
      } catch (e) {
        err = e;
      }
      expect(err?.code).toBe("WASM_TOOLCHAIN_NOT_INSTALLED");
      expect(getPortableKaspaWasm()).toBe(standIn);
    } finally {
      if (previous === undefined) delete process.env.HARDKAS_HOME;
      else process.env.HARDKAS_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("RG-2 pinned SDK installed: after a registration the loader still returns the pinned module", () => {
    const pinned = loadManagedKaspaWasmSync();
    registerPortableKaspaWasm(standIn);
    const loaded = loadManagedKaspaWasmSync();
    expect(loaded).toBe(pinned);
    expect(loaded).not.toBe(standIn);
    expect(typeof loaded.PrivateKey).toBe("function");
  });

  it("RG-3 a host without Node (a browser bundle's process shim): the registered instance is still used", () => {
    registerPortableKaspaWasm(standIn);
    const real = Object.getOwnPropertyDescriptor(globalThis, "process")!;
    let loaded: unknown;
    Object.defineProperty(globalThis, "process", { value: { env: {}, versions: {} }, configurable: true, writable: true });
    try {
      loaded = loadManagedKaspaWasmSync();
    } finally {
      Object.defineProperty(globalThis, "process", real);
    }
    expect(loaded).toBe(standIn);
  });
});
