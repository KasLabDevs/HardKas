import { adapterRegistry } from "./pskt/portable.js";
import { WasmPsktAdapter } from "./pskt/adapters/wasm.js";

// Re-export the complete Node-free portable PSKT engine.
export * from "./pskt/portable.js";

// In Node environments, prefer managed local kaspa-wasm alongside the portable JS fallback adapter.
if (!adapterRegistry.has("kaspa-wasm-local")) {
  adapterRegistry.register(new WasmPsktAdapter("kaspa-wasm-local"));
}
adapterRegistry.setDefault("kaspa-wasm-local");

/**
 * Attempts to load and register the native PSKT adapter.
 * Returns true if successful, false if unavailable.
 */
export async function registerNativeAdapter(): Promise<boolean> {
  try {
    const { NativePsktAdapter } = await import("./pskt/adapters/native.js");
    const adapter = new NativePsktAdapter();
    const caps = await adapter.probe();

    if (!caps.limitations || caps.limitations.length === 0) {
      if (!adapterRegistry.has(adapter.id)) {
        adapterRegistry.register(adapter);
      }
      return true;
    }
    console.error("registerNativeAdapter limitations:", caps.limitations);
    return false;
  } catch (e) {
    console.error("registerNativeAdapter caught error:", e);
    return false;
  }
}
