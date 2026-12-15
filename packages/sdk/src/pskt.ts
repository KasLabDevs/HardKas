import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { HardkasError, type PortableSigningPayload } from "@hardkas/core/portable";
import { adapterRegistry } from "./pskt/portable.js";
import { WasmPsktAdapter } from "./pskt/adapters/wasm.js";
import { buildWasmTransactionFromInner, decodePskbPayload } from "./pskt/pskb.js";

// Re-export the complete Node-free portable PSKT engine.
export * from "./pskt/portable.js";

// In Node environments, prefer managed local kaspa-wasm alongside the portable JS fallback adapter.
if (!adapterRegistry.has("kaspa-wasm-local")) {
  adapterRegistry.register(new WasmPsktAdapter("kaspa-wasm-local"));
}
adapterRegistry.setDefault("kaspa-wasm-local");

/**
 * R1-5 (2026-12-07) · the one transaction of a PSKT payload as a wallet builds it from the PSKT: kaspa-wasm's safe JSON,
 * its UTXO entries included, no signature script. A wallet route holds it to the transaction it checked before a wallet is
 * asked, every field a signature commits to (`checkWalletSignedTransaction(checked, thisJson, [])`): the PSKT HardKAS
 * builds carries no compute budget and no storage mass, and an input that states no sequence is final (u64::MAX), so a
 * PSKT can be another transaction with the same outputs, and even the same id. PSKT_PAYLOAD_MALFORMED when the payload does
 * not hold exactly one transaction; kaspa-wasm's own error when it cannot be loaded. Reads no key; contacts nothing.
 */
export function unsignedTransactionJsonOf(payload: PortableSigningPayload): string {
  const bundle = decodePskbPayload(payload);
  if (!Array.isArray(bundle) || bundle.length !== 1) {
    throw new HardkasError("PSKT_PAYLOAD_MALFORMED", `The PSKT holds ${Array.isArray(bundle) ? bundle.length : 0} transactions, not one.`);
  }
  const tx = buildWasmTransactionFromInner(loadManagedKaspaWasmSync(), bundle[0], { includeUtxos: true });
  // kaspa-wasm recomputes a transaction's id on finalize() (V1-TXID-1)
  if (typeof tx.finalize === "function") tx.finalize();
  return String(tx.serializeToSafeJSON());
}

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
