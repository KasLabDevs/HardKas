import { loadManagedKaspaWasmSync } from "@hardkas/core";
import {
  HardkasError,
  PsktOperationUnsupportedError,
  bytesToHex,
  zeroBytes,
  type PortableSigningPayload,
  type PsktAdapterTrustProfile,
  type PsktInspection,
  type PsktRuntimeAdapter,
  type PsktRuntimeCapabilities,
  type PsktSignRequest
} from "@hardkas/core/portable";
import { preflightNativePsktSign } from "../native-sign-preflight.js";
import {
  buildWasmTransactionFromInner,
  combinePskbPayloads,
  decodePskbPayload,
  encodePskbPayload,
  exportPlanToPskbBundle,
  extractPskbTransaction,
  finalizePskbPayload,
  inspectPskbPayload
} from "../pskb.js";

function resolveWasmOrNull(): any | undefined {
  try {
    return loadManagedKaspaWasmSync();
  } catch {
    return undefined;
  }
}

export class WasmPsktAdapter implements PsktRuntimeAdapter {
  readonly id: string;
  readonly kind = "wasm";

  readonly trustProfile: PsktAdapterTrustProfile = {
    processBoundary: "same-process",
    privateKeysLeaveProcess: false,
    payloadLeavesProcess: false,
    verifiesUnsignedTxIdentity: true,
    transportEncrypted: false,
    adapterAuthenticated: false
  };

  constructor(id = "kaspa-wasm-local") {
    this.id = id;
  }

  private async requireWasm(
    operation: keyof PsktRuntimeCapabilities["operations"],
    payloadHash?: string
  ): Promise<any> {
    const k = resolveWasmOrNull();
    if (!k) {
      throw new PsktOperationUnsupportedError(
        `WASM runtime is unavailable and cannot perform PSKT ${operation}`,
        {
          adapterId: this.id,
          operation,
          ...(payloadHash ? { payloadHash } : {})
        }
      );
    }
    return k;
  }

  async probe(): Promise<PsktRuntimeCapabilities> {
    const k = resolveWasmOrNull();
    if (!k) {
      return {
        providerId: this.id,
        providerKind: this.kind,
        providerVersion: "unavailable",
        formats: [],
        operations: {
          export: false,
          import: false,
          inspect: false,
          sign: false,
          combine: false,
          finalize: false,
          extract: false
        },
        limitations: ["Managed kaspa-wasm runtime could not be loaded."]
      };
    }

    const providerVersion =
      typeof k.version === "function" ? String(k.version()) : "resolved-at-runtime";

    return {
      providerId: this.id,
      providerKind: this.kind,
      providerVersion,
      formats: ["pskt-binary-base64"],
      operations: {
        export: true,
        import: true,
        inspect: true,
        sign: true,
        combine: true,
        finalize: true,
        extract: true
      }
    };
  }

  async exportPlan(plan: any): Promise<PortableSigningPayload> {
    await this.requireWasm("export");
    const bundle = exportPlanToPskbBundle(plan);
    return encodePskbPayload(bundle);
  }

  async importPayload(payload: PortableSigningPayload): Promise<PsktInspection> {
    const k = await this.requireWasm("import", payload.payloadHash);
    return inspectPskbPayload(payload, k);
  }

  async sign(payload: PortableSigningPayload, request: PsktSignRequest): Promise<PortableSigningPayload> {
    const k = await this.requireWasm("sign", payload.payloadHash);

    if (!request.inputIndexes || request.inputIndexes.length === 0) {
      throw new HardkasError("PSKT_SIGNING_INPUTS_REQUIRED", "inputIndexes cannot be empty");
    }
    if (!request.keyMaterial || request.keyMaterial.length === 0) {
      throw new HardkasError("PSKT_SIGNING_KEY_REQUIRED", "keyMaterial is required for WASM signing");
    }
    if (payload.format !== "pskt-binary-base64") {
      throw new HardkasError(
        "PSKT_PAYLOAD_FORMAT_UNSUPPORTED",
        `the WASM adapter signs a base64 PSKT, not '${payload.format}'`
      );
    }

    const keyBytes = Uint8Array.from(request.keyMaterial);
    try {
      // HK-13: HardKAS signing policy BEFORE cryptographic signing (SIGHASH_ALL only, ownership by the UTXO's
      // script, network known and not mainnet, no covenant inputs).
      preflightNativePsktSign({
        payloadBase64: payload.data,
        inputIndexes: request.inputIndexes,
        privateKey: keyBytes,
        networkId: (request as { networkId?: string }).networkId
      });

      const bundle = decodePskbPayload(payload);
      const pk = new k.PrivateKey(bytesToHex(keyBytes));
      const pubCompressed = String(pk.toPublicKey().toString());

      for (const inner of bundle) {
        const wasmTx = buildWasmTransactionFromInner(k, inner, {
          includeSignatureScripts: false,
          includeUtxos: true
        });
        for (const inputIdx of request.inputIndexes) {
          const inp = inner.inputs[inputIdx];
          if (!inp) {
            throw new HardkasError(
              "PSKT_SIGNING_INPUT_OUT_OF_RANGE",
              `input index ${inputIdx} is out of range (0..${Math.max(0, inner.inputs.length - 1)})`
            );
          }
          const existingSigs = inp.partialSigs ?? {};
          if (existingSigs[pubCompressed]) {
            continue;
          }
          const rawPush = String(k.createInputSignature(wasmTx, inputIdx, pk, k.SighashType.All)).toLowerCase();
          if (rawPush.length !== 132 || !rawPush.startsWith("41") || !rawPush.endsWith("01")) {
            throw new HardkasError(
              "PSKT_SIGN_FAILED",
              `Unexpected signature script shape returned by kaspa-wasm on input ${inputIdx}`
            );
          }
          const sigHex = rawPush.slice(2, 130);
          inp.partialSigs = {
            ...existingSigs,
            [pubCompressed]: { schnorr: sigHex }
          };
        }
      }

      return encodePskbPayload(bundle);
    } finally {
      if (request.keyMaterial) zeroBytes(request.keyMaterial);
      zeroBytes(keyBytes);
    }
  }

  async combine(payloads: readonly PortableSigningPayload[]): Promise<PortableSigningPayload> {
    const k = await this.requireWasm("combine");
    return combinePskbPayloads(payloads, k);
  }

  async finalize(payload: PortableSigningPayload): Promise<PortableSigningPayload> {
    await this.requireWasm("finalize", payload.payloadHash);
    return finalizePskbPayload(payload);
  }

  async extract(payload: PortableSigningPayload, networkId: string): Promise<any> {
    const k = await this.requireWasm("extract", payload.payloadHash);
    return extractPskbTransaction(payload, networkId, k);
  }
}
