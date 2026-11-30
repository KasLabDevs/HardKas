import {
  HardkasError,
  addressToScriptPublicKey,
  bytesToHex,
  ecdsaCompressedPublicKey,
  encodeKaspaAddress,
  generateSecp256k1PrivateKeyHex,
  hexToBytes,
  isValidSecp256k1PrivateKeyHex,
  schnorrXOnlyPublicKey,
  zeroBytes
} from "@hardkas/core/portable";

export type MobileSignatureScheme = "schnorr" | "ecdsa";

export interface MobileAccount {
  readonly address: string;
  readonly networkId: string;
  readonly scheme: MobileSignatureScheme;
  readonly publicKeyHex: string;
  readonly compressedPublicKeyHex: string;
  readonly xOnlyPublicKeyHex: string;
  readonly scriptPublicKey: {
    readonly version: number;
    readonly script: string;
  };
}

/** Generate a 32-byte secp256k1 private key hex string in pure JS (Node, WebView, PWA, Expo/RN). */
export function generateMobilePrivateKey(entropyBytes?: Uint8Array): string {
  return generateSecp256k1PrivateKeyHex(entropyBytes);
}

/** Derive a pure-JS mobile account handle (no raw private key stored on the returned object). */
export function createMobileAccount(input: {
  readonly privateKeyHex?: string;
  readonly privateKeyBytes?: Uint8Array;
  readonly networkId: string;
  readonly scheme?: MobileSignatureScheme;
}): MobileAccount {
  const scheme: MobileSignatureScheme = input.scheme ?? "schnorr";
  const networkId = String(input.networkId ?? "").trim();
  if (!networkId) {
    throw new HardkasError("MOBILE_NETWORK_REQUIRED", "networkId is required to create a mobile account");
  }

  let privHex: string;
  if (input.privateKeyBytes !== undefined) {
    privHex = bytesToHex(input.privateKeyBytes);
  } else if (input.privateKeyHex !== undefined) {
    privHex = input.privateKeyHex.trim().toLowerCase();
  } else {
    throw new HardkasError(
      "MOBILE_KEY_REQUIRED",
      "Provide privateKeyHex or privateKeyBytes to derive a mobile account"
    );
  }

  if (!isValidSecp256k1PrivateKeyHex(privHex)) {
    throw new HardkasError("MOBILE_KEY_INVALID", "Private key must be a valid 32-byte secp256k1 scalar");
  }

  const compressedPublicKeyHex = ecdsaCompressedPublicKey(privHex);
  const xOnlyPublicKeyHex = schnorrXOnlyPublicKey(privHex);

  const pubBytes =
    scheme === "ecdsa"
      ? hexToBytes(compressedPublicKeyHex, "compressed public key")
      : hexToBytes(xOnlyPublicKeyHex, "x-only public key");

  try {
    const address = encodeKaspaAddress({
      networkId,
      version: scheme === "ecdsa" ? "PubKeyECDSA" : "PubKey",
      payload: pubBytes
    });
    const scriptPublicKey = addressToScriptPublicKey(address);
    return {
      address,
      networkId,
      scheme,
      publicKeyHex: scheme === "ecdsa" ? compressedPublicKeyHex : xOnlyPublicKeyHex,
      compressedPublicKeyHex,
      xOnlyPublicKeyHex,
      scriptPublicKey
    };
  } finally {
    zeroBytes(pubBytes);
  }
}
