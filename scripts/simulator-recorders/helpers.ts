// Copy of the few script helpers of packages/simulator/test/helpers/consensus-vectors.ts (that file uses __dirname, ESM-unsafe under tsx).
import { sha256 } from "../../packages/simulator/node_modules/@noble/hashes/sha2.js";
import { blake2b } from "../../packages/simulator/node_modules/@noble/hashes/blake2.js";
import { schnorr } from "../../packages/simulator/node_modules/@noble/curves/secp256k1";

export function vectorKey(label: string) {
  const priv = Buffer.from(sha256(new TextEncoder().encode(`hardkas-sim-consensus-vectors:${label}`))).toString("hex");
  const xonly = Buffer.from(schnorr.getPublicKey(Buffer.from(priv, "hex"))).toString("hex");
  return { label, priv, xonly };
}
export const KEYS = { miner: vectorKey("miner"), other: vectorKey("dag-parity-other") };
export function pushData(hex: string): string {
  const n = hex.length / 2;
  if (n === 0) return "00";
  if (n <= 75) return n.toString(16).padStart(2, "0") + hex;
  if (n <= 255) return "4c" + n.toString(16).padStart(2, "0") + hex;
  return "4d" + (n & 0xff).toString(16).padStart(2, "0") + (n >> 8).toString(16).padStart(2, "0") + hex;
}
export function pushU64Le(n: bigint): string {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  let len = 8;
  while (len > 0 && b[len - 1] === 0) len--;
  return pushData(b.subarray(0, len).toString("hex"));
}
export const p2pkScript = (xonly: string) => `20${xonly}ac`;
export const p2shScript = (redeemHex: string) => `aa20${Buffer.from(blake2b(Buffer.from(redeemHex, "hex"), { dkLen: 32 })).toString("hex")}87`;

