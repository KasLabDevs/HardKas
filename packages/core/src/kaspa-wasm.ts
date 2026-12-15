import { createRequire } from "node:module";
import path from "node:path";
import { KASPA_WASM_REFERENCE, getToolchainInstallDir, verifyManagedToolchainSync } from "./toolchains.js";
import { getPortableKaspaWasm } from "./kaspa-wasm-registry.js";

const localRequire = createRequire(import.meta.url);
const managedModules = new Map<string, any>();

/** True in Node and in runtimes that present themselves as Node (Bun, Deno's Node compatibility, Electron's main process). */
function isNodeKaspaWasmRuntime(): boolean {
  return typeof process !== "undefined" && typeof process.versions?.node === "string";
}

/**
 * Loads the pinned official Kaspa WASM SDK from the managed toolchain directory.
 *
 * In Node this is the only SDK HardKAS plans, hashes and signs with: a module registered through
 * `registerPortableKaspaWasm()` (exported for browser and mobile hosts) is never returned here, because a dependency, a
 * config file or a helper could otherwise hand every private key to an unverified stand-in (MAINNET-PATH-AUDIT
 * 2026-12-02 MA-02, earlier TX-17); `doctor signer` reports such a registration as "registered, unverified". Only a host
 * without Node, which has no managed toolchain to verify, gets its registered instance.
 *
 * Fails closed: a missing install or any file that differs from the pin is an
 * error, never a fallback to another SDK. Synchronous so that synchronous
 * callers (transaction planning, address derivation) share the same authority.
 */
export function loadManagedKaspaWasmSync(): any {
  if (!isNodeKaspaWasmRuntime()) {
    const registered = getPortableKaspaWasm();
    if (registered) return registered;
  }
  const dir = getToolchainInstallDir(KASPA_WASM_REFERENCE);

  const cached = managedModules.get(dir);
  if (cached) return cached;

  const verification = verifyManagedToolchainSync(KASPA_WASM_REFERENCE, dir);
  if (!verification.installed) {
    const err = new Error(
      `WASM_TOOLCHAIN_NOT_INSTALLED: kaspa-wasm ${KASPA_WASM_REFERENCE.version} is not installed at ${dir}.\n` +
        `Install it with: hardkas toolchain install kaspa-wasm`
    );
    (err as any).code = "WASM_TOOLCHAIN_NOT_INSTALLED";
    throw err;
  }
  if (!verification.ok) {
    const err = new Error(
      `WASM_TOOLCHAIN_INTEGRITY_FAILED: kaspa-wasm at ${dir} does not match the pinned release:\n  - ` +
        verification.problems.join("\n  - ") +
        `\nReinstall it with: hardkas toolchain install kaspa-wasm --force`
    );
    (err as any).code = "WASM_TOOLCHAIN_INTEGRITY_FAILED";
    throw err;
  }
  // The SDK is a CommonJS package that reads kaspa_bg.wasm next to itself.
  const mod = localRequire(path.join(dir, KASPA_WASM_REFERENCE.entry));
  managedModules.set(dir, mod);
  return mod;
}
