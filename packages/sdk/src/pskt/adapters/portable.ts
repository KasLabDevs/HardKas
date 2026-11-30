import {
  HardkasError,
  SIGHASH_ALL,
  bytesToHex,
  schnorrPublicKey,
  signKaspaInputSchnorr,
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
  combinePskbPayloads,
  decodePskbPayload,
  encodePskbPayload,
  exportPlanToPskbBundle,
  extractPskbTransaction,
  finalizePskbPayload,
  innerToSighashModel,
  inspectPskbPayload
} from "../pskb.js";

/**
 * Pure-JS, Node-free and WASM-free PSKT runtime adapter suitable for browsers, WebViews, Capacitor, PWA,
 * React Native / Expo Hermes, and offline mobile devices. Uses BIP340 Schnorr signing over consensus
 * `kaspaSchnorrSignatureHash` (tx v0 and v1) and pure-TS Kaspa PSKB framing.
 */
export class PortablePsktAdapter implements PsktRuntimeAdapter {
  readonly id: string;
  readonly kind = "custom" as const;

  readonly trustProfile: PsktAdapterTrustProfile = {
    processBoundary: "same-process",
    privateKeysLeaveProcess: false,
    payloadLeavesProcess: false,
    verifiesUnsignedTxIdentity: true,
    transportEncrypted: false,
    adapterAuthenticated: false
  };

  constructor(id = "portable-js") {
    this.id = id;
  }

  async probe(): Promise<PsktRuntimeCapabilities> {
    return {
      providerId: this.id,
      providerKind: this.kind,
      providerVersion: "1.0.0",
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
    const bundle = exportPlanToPskbBundle(plan);
    return encodePskbPayload(bundle);
  }

  async importPayload(payload: PortableSigningPayload): Promise<PsktInspection> {
    return inspectPskbPayload(payload);
  }

  async sign(payload: PortableSigningPayload, request: PsktSignRequest): Promise<PortableSigningPayload> {
    if (!request.inputIndexes || request.inputIndexes.length === 0) {
      throw new HardkasError("PSKT_SIGNING_INPUTS_REQUIRED", "inputIndexes cannot be empty");
    }
    if (!request.keyMaterial || request.keyMaterial.length === 0) {
      throw new HardkasError("PSKT_SIGNING_KEY_REQUIRED", "keyMaterial is required for portable PSKT signing");
    }
    if (payload.format !== "pskt-binary-base64") {
      throw new HardkasError(
        "PSKT_PAYLOAD_FORMAT_UNSUPPORTED",
        `The portable PSKT adapter signs 'pskt-binary-base64', not '${payload.format}'`
      );
    }

    const keyBytes = Uint8Array.from(request.keyMaterial);
    try {
      // HK-13: HardKAS signing policy BEFORE cryptographic signing (SIGHASH_ALL, ownership, non-mainnet, no covenant inputs).
      preflightNativePsktSign({
        payloadBase64: payload.data,
        inputIndexes: request.inputIndexes,
        privateKey: keyBytes,
        networkId: (request as { networkId?: string }).networkId
      });

      const keyHex = bytesToHex(keyBytes);
      const pubCompressed = schnorrPublicKey(keyHex);
      const bundle = decodePskbPayload(payload);

      for (const inner of bundle) {
        const { tx, utxos } = innerToSighashModel(inner);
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
          const utxo = utxos[inputIdx];
          if (!utxo) {
            throw new HardkasError("PSKT_MISSING_UTXO", `PSKT input ${inputIdx} is missing utxoEntry`);
          }
          const hashType = Number(inp.sighashType ?? SIGHASH_ALL);
          const sigWithType = signKaspaInputSchnorr({
            tx,
            inputIndex: inputIdx,
            utxo,
            privateKey: keyHex,
            hashType
          });
          inp.partialSigs = {
            ...existingSigs,
            [pubCompressed]: { schnorr: sigWithType.slice(0, 128) }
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
    return combinePskbPayloads(payloads);
  }

  async finalize(payload: PortableSigningPayload): Promise<PortableSigningPayload> {
    return finalizePskbPayload(payload);
  }

  async extract(payload: PortableSigningPayload, networkId: string): Promise<any> {
    return extractPskbTransaction(payload, networkId);
  }
}
