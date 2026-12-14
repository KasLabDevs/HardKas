import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/*
 * OpZkPrecompile tag 0x21 (RISC Zero succinct receipt): the verdict comes from rusty-kaspa v2.1.0's own Rust verifier
 * (crypto/txscript/src/zk_precompiles/risc0, risc0-zkp 3.0.4 / risc0-circuit-recursion 4.0.4), compiled to
 * WebAssembly from native/risc0-succinct-verifier (build: its scripts/build.mjs, Docker). The module has no imports;
 * it is loaded on the first 0x21 verification only, synchronously (the script engine is synchronous). Without the
 * module, or with one that does not load, the precompile fails closed (SCRIPT_UNSUPPORTED_OPCODE). A module that
 * loads and then traps while verifying fails closed too, as SCRIPT_INTERNAL_ERROR.
 */

const WASM_NAME = "risc0-succinct-verifier.wasm";

interface VerifierExports {
  memory: WebAssembly.Memory;
  hk_alloc(len: number): number;
  hk_free(ptr: number, len: number): void;
  hk_verify(ptr: number, len: number): number;
  hk_message_ptr(): number;
  hk_message_len(): number;
}

/** The module path: `wasm/` at the package root, from src/script/ (sources, tests) or dist/ (bundled). */
function wasmPath(): string | undefined {
  for (const rel of [`../wasm/${WASM_NAME}`, `../../wasm/${WASM_NAME}`]) {
    try {
      const p = fileURLToPath(new URL(rel, import.meta.url));
      if (existsSync(p)) return p;
    } catch {
      // not a file: URL (bundled elsewhere)
    }
  }
  return undefined;
}

let instance: VerifierExports | null | undefined;
/** Why the module at `wasm/` could not be used (it does not compile or instantiate), when that is the case. */
let loadFailure: string | undefined;

function load(): VerifierExports | null {
  if (instance !== undefined) return instance;
  const p = wasmPath();
  if (!p) return (instance = null);
  try {
    const module = new WebAssembly.Module(readFileSync(p));
    instance = new WebAssembly.Instance(module, {}).exports as unknown as VerifierExports;
  } catch (e) {
    // a module that cannot be loaded counts as absent, and the verdict is remembered: it is not compiled again per call
    loadFailure = String((e as Error)?.message ?? e);
    instance = null;
  }
  return instance;
}

/** Whether the verifier module is present and loads (it is shipped in the package's `wasm/`). Never throws. */
export function r0SuccinctVerifierAvailable(): boolean {
  return load() !== null;
}

export type R0SuccinctVerdict = { ok: true } | { ok: false; error: string } | { ok: false; unavailable: true; reason?: string };

/**
 * R0SuccinctPrecompile::verify_zk after pop_raw: `items` in pop_raw order (claim, control index, control inclusion
 * proof digests, seal, journal, image id, control id, hash function id). `error` is the Display text of upstream's
 * R0Error, which the node reports as ZkIntegrity.
 */
export function verifyR0Succinct(items: Uint8Array[]): R0SuccinctVerdict {
  if (items.length !== 8) throw new Error(`verifyR0Succinct expects 8 items, got ${items.length}`);
  const x = load();
  if (!x) return { ok: false, unavailable: true, ...(loadFailure !== undefined ? { reason: loadFailure } : {}) };
  const len = items.reduce((acc, b) => acc + 4 + b.length, 0);
  const ptr = x.hk_alloc(len);
  try {
    const view = new DataView(x.memory.buffer, ptr, len);
    const bytes = new Uint8Array(x.memory.buffer, ptr, len);
    let off = 0;
    for (const item of items) {
      view.setUint32(off, item.length, true);
      bytes.set(item, off + 4);
      off += 4 + item.length;
    }
    const status = x.hk_verify(ptr, len);
    if (status === 0) return { ok: true };
    const message = new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.hk_message_ptr(), x.hk_message_len()));
    if (status === 1) return { ok: false, error: message };
    throw new Error(`risc0 succinct verifier: ${message}`);
  } finally {
    x.hk_free(ptr, len);
  }
}
