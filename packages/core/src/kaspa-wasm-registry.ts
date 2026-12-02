// Registry for browser/mobile hosts to provide an initialized `kaspa-wasm` instance without Node filesystem lookup.
// A registered instance is not verified against the pin. The portable code paths (v1 transaction ids, PSKB inspection)
// use it when no module is passed to them; the managed loader (`loadManagedKaspaWasmSync`) uses it only outside Node, so
// in Node HardKAS never plans or signs with it (MAINNET-PATH-AUDIT 2026-12-02 MA-02).
let portableKaspaWasm: any | undefined;

export function registerPortableKaspaWasm(wasmModule: any): void {
  if (!wasmModule || typeof wasmModule !== "object") {
    throw new Error("KASPA_WASM_INVALID: expected a loaded kaspa-wasm module object");
  }
  portableKaspaWasm = wasmModule;
}

export function clearPortableKaspaWasm(): void {
  portableKaspaWasm = undefined;
}

export function getPortableKaspaWasm(): any | undefined {
  return portableKaspaWasm;
}
