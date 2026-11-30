// Registry for browser/mobile hosts to provide an initialized `kaspa-wasm` instance without Node filesystem lookup.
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
