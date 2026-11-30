import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes, zeroBytes } from "./bytes-portable.js";
import { HardkasError } from "./errors.js";

/** Return whether `privateKeyHex` is a valid 32-byte non-zero scalar on secp256k1 (`[1, n - 1]`). */
export function isValidSecp256k1PrivateKeyHex(privateKeyHex: string): boolean {
  if (typeof privateKeyHex !== "string" || !/^[0-9a-f]{64}$/i.test(privateKeyHex)) {
    return false;
  }
  const bytes = hexToBytes(privateKeyHex, "privateKey");
  try {
    return secp256k1.utils.isValidPrivateKey(bytes);
  } finally {
    zeroBytes(bytes);
  }
}

/**
 * Generate a 32-byte secp256k1 private key hex string in pure JS (Node 19+, WebView, PWA, Expo/RN with
 * `crypto.getRandomValues`, or explicit 32-byte CSPRNG `entropyBytes` e.g. from `expo-crypto`).
 */
export function generateSecp256k1PrivateKeyHex(entropyBytes?: Uint8Array): string {
  if (entropyBytes !== undefined) {
    if (!(entropyBytes instanceof Uint8Array) || entropyBytes.length !== 32) {
      throw new HardkasError(
        "MOBILE_KEY_ENTROPY_INVALID",
        "entropyBytes must be a 32-byte Uint8Array when provided"
      );
    }
    if (!secp256k1.utils.isValidPrivateKey(entropyBytes)) {
      throw new HardkasError(
        "MOBILE_KEY_ENTROPY_INVALID",
        "entropyBytes did not fall in valid secp256k1 scalar range [1, n - 1]"
      );
    }
    return bytesToHex(entropyBytes);
  }
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new HardkasError(
      "MOBILE_CSPRNG_UNAVAILABLE",
      "globalThis.crypto.getRandomValues is unavailable; polyfill react-native-get-random-values or pass 32-byte entropyBytes"
    );
  }
  const key = secp256k1.utils.randomPrivateKey();
  try {
    return bytesToHex(key);
  } finally {
    zeroBytes(key);
  }
}
