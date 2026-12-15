/*
 * R1-5 (2026-12-07) · Kaspa addresses for the browser half of the wallet signer: what a page needs to read, before a
 * wallet is asked to sign, where every output of the transaction pays and that every input is the payer's. BROWSER-SAFE:
 * no import at all, no Node global (BigInt is the page's own).
 *
 * A COPY of @hardkas/core's CashAddr codec (packages/core/src/kaspa-address-portable.ts: the checksum, the 5↔8-bit
 * regrouping, the address versions and their payload lengths, the script each version denotes), not a second decision:
 * this file runs in a page and may import only its sibling browser modules, so it cannot import that one. Change both
 * together; packages/sdk/test/wallet-pre-sign-check.test.ts fails when they, or kaspa-wasm, disagree on an address or a
 * script.
 *
 * Stricter than core's reader on one point, on purpose: an address is read only as it is written canonically (lower
 * case, the one prefix, the checksum), so the text a person is shown is the text that was checked.
 */

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];

export type WalletAddressPrefix = "kaspa" | "kaspatest" | "kaspasim" | "kaspadev";
const PREFIXES: ReadonlySet<string> = new Set(["kaspa", "kaspatest", "kaspasim", "kaspadev"]);

/** An address's version byte and the length of its payload: 0 Schnorr P2PK (32), 1 ECDSA P2PK (33), 8 P2SH (32). */
const PAYLOAD_LENGTH: ReadonlyMap<number, number> = new Map([
  [0, 32],
  [1, 33],
  [8, 32]
]);

function polymod(values: readonly number[]): bigint {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i++) {
      if ((c0 >> BigInt(i)) & 1n) c ^= GENERATORS[i]!;
    }
  }
  return c ^ 1n;
}

function prefixWords(prefix: string): number[] {
  const words: number[] = [];
  for (let i = 0; i < prefix.length; i++) words.push(prefix.charCodeAt(i) & 0x1f);
  words.push(0);
  return words;
}

/** Regroups `from`-bit values into `to`-bit values; undefined when a value or the padding is not what CashAddr allows. */
function regroup(data: readonly number[], from: number, to: number, pad: boolean): number[] | undefined {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << to) - 1;
  const maxAcc = (1 << (from + to - 1)) - 1;
  const out: number[] = [];
  for (const v of data) {
    if (v < 0 || v >> from !== 0) return undefined;
    acc = ((acc << from) | v) & maxAcc;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) {
    return undefined;
  }
  return out;
}

const HEX_BYTES = /^(?:[0-9a-f]{2})*$/;

function bytesOfHex(hex: string): number[] | undefined {
  if (!HEX_BYTES.test(hex)) return undefined;
  const out: number[] = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

const hexOfBytes = (bytes: readonly number[]): string => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");

/** The address of `payloadHex` (lower-case hex) under `prefix` and `version`; undefined for an unknown prefix or version, or a payload of another length. */
export function encodeWalletAddress(prefix: string, version: number, payloadHex: string): string | undefined {
  if (!PREFIXES.has(prefix) || PAYLOAD_LENGTH.get(version) === undefined) return undefined;
  const payload = bytesOfHex(payloadHex);
  if (payload === undefined || payload.length !== PAYLOAD_LENGTH.get(version)) return undefined;
  const words = regroup([version, ...payload], 8, 5, true);
  if (words === undefined) return undefined;
  const mod = polymod([...prefixWords(prefix), ...words, 0, 0, 0, 0, 0, 0, 0, 0]);
  let encoded = `${prefix}:`;
  for (const w of words) encoded += CHARSET[w];
  for (let i = 0; i < 8; i++) encoded += CHARSET[Number((mod >> BigInt(5 * (7 - i))) & 31n)];
  return encoded;
}

export interface DecodedWalletAddress {
  readonly prefix: WalletAddressPrefix;
  /** 0 Schnorr P2PK, 1 ECDSA P2PK, 8 P2SH. */
  readonly version: number;
  /** The payload, lower-case hex: the x-only key, the compressed ECDSA key, or the script hash. */
  readonly payloadHex: string;
}

/**
 * An address read as it is written canonically: lower case, one of the four prefixes, a valid checksum, a known version
 * with its payload length, and the very text its encoding gives. Undefined for anything else.
 */
export function decodeWalletAddress(address: unknown): DecodedWalletAddress | undefined {
  if (typeof address !== "string" || address.length > 128) return undefined;
  const colon = address.indexOf(":");
  if (colon <= 0 || colon !== address.lastIndexOf(":")) return undefined;
  const prefix = address.slice(0, colon);
  if (!PREFIXES.has(prefix)) return undefined;
  const body = address.slice(colon + 1);
  if (body.length < 9) return undefined;
  const words: number[] = [];
  for (const ch of body) {
    const v = CHARSET.indexOf(ch);
    if (v < 0) return undefined;
    words.push(v);
  }
  if (polymod([...prefixWords(prefix), ...words]) !== 0n) return undefined;
  const bytes = regroup(words.slice(0, -8), 5, 8, false);
  if (bytes === undefined || bytes.length < 2) return undefined;
  const version = bytes[0]!;
  const payload = bytes.slice(1);
  if (PAYLOAD_LENGTH.get(version) !== payload.length) return undefined;
  const payloadHex = hexOfBytes(payload);
  if (encodeWalletAddress(prefix, version, payloadHex) !== address) return undefined;
  return { prefix: prefix as WalletAddressPrefix, version, payloadHex };
}

/**
 * The address a script pays, written as the SDK's safe JSON writes a script public key: its 2-byte version (`0000`)
 * followed by one of the three standard scripts — `20 <32-byte key> ac` (Schnorr P2PK), `21 <33-byte key> ab` (ECDSA
 * P2PK), `aa 20 <32-byte hash> 87` (P2SH). Undefined for any other version or script: no address names it.
 */
export function addressOfScriptPublicKey(scriptPublicKeyHex: unknown, prefix: string): string | undefined {
  if (typeof scriptPublicKeyHex !== "string") return undefined;
  const m =
    /^000020([0-9a-f]{64})ac$/.exec(scriptPublicKeyHex) ??
    /^000021([0-9a-f]{66})ab$/.exec(scriptPublicKeyHex) ??
    /^0000aa20([0-9a-f]{64})87$/.exec(scriptPublicKeyHex);
  if (m === null) return undefined;
  const version = scriptPublicKeyHex.startsWith("000020") ? 0 : scriptPublicKeyHex.startsWith("000021") ? 1 : 8;
  return encodeWalletAddress(prefix, version, m[1]!);
}

/** The script public key (`0000` ‖ script, as the safe JSON writes it) a canonical address denotes; undefined for anything else. */
export function scriptPublicKeyOfAddress(address: unknown): string | undefined {
  const d = decodeWalletAddress(address);
  if (d === undefined) return undefined;
  if (d.version === 0) return `000020${d.payloadHex}ac`;
  if (d.version === 1) return `000021${d.payloadHex}ab`;
  return `0000aa20${d.payloadHex}87`;
}
