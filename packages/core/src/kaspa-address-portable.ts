import { HardkasError } from "./errors.js";
import { bytesToHex, concatBytes, hexToBytes } from "./bytes-portable.js";
import { isMainnetNetworkId, networkTypeOf } from "./mainnet-policy.js";

const CASHADDR_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const CASHADDR_REV = (() => {
  const m = new Int8Array(128).fill(-1);
  for (let i = 0; i < CASHADDR_CHARSET.length; i++) {
    m[CASHADDR_CHARSET.charCodeAt(i)] = i;
  }
  return m;
})();
const CASHADDR_GENERATORS = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];

export type KaspaAddressVersion = "PubKey" | "PubKeyECDSA" | "ScriptHash";
export type KaspaAddressPrefix = "kaspa" | "kaspatest" | "kaspasim" | "kaspadev";

const VERSION_TO_BYTE: Record<KaspaAddressVersion, number> = {
  PubKey: 0x00,
  PubKeyECDSA: 0x01,
  ScriptHash: 0x08
};

const BYTE_TO_VERSION = new Map<number, KaspaAddressVersion>([
  [0x00, "PubKey"],
  [0x01, "PubKeyECDSA"],
  [0x08, "ScriptHash"]
]);

const EXPECTED_PAYLOAD_LEN: Record<KaspaAddressVersion, number> = {
  PubKey: 32,
  PubKeyECDSA: 33,
  ScriptHash: 32
};

function addrError(message: string): HardkasError {
  return new HardkasError("KASPA_ADDRESS_INVALID", message);
}

function cashAddrPolymod(values: readonly number[]): bigint {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i++) {
      if ((c0 >> BigInt(i)) & 1n) c ^= CASHADDR_GENERATORS[i]!;
    }
  }
  return c ^ 1n;
}

function convertBits(data: Uint8Array, fromBits: number, toBits: number, pad: boolean): Uint8Array {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << toBits) - 1;
  const maxAcc = (1 << (fromBits + toBits - 1)) - 1;
  const out: number[] = [];
  for (const val of data) {
    if (val < 0 || val >> fromBits !== 0) throw addrError("Invalid bit group in CashAddr payload");
    acc = ((acc << fromBits) | val) & maxAcc;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw addrError("Invalid padding bits in CashAddr payload");
  }
  return Uint8Array.from(out);
}

function prefixToWords(prefix: string): number[] {
  const words: number[] = [];
  for (let i = 0; i < prefix.length; i++) {
    words.push(prefix.charCodeAt(i) & 0x1f);
  }
  words.push(0);
  return words;
}

export function kaspaAddressPrefixForNetwork(networkId: string): KaspaAddressPrefix {
  const trimmed = String(networkId ?? "").trim().toLowerCase();
  if (trimmed === "kaspa" || isMainnetNetworkId(trimmed)) return "kaspa";
  if (trimmed === "kaspatest" || networkTypeOf(trimmed) === "testnet") return "kaspatest";
  if (trimmed === "kaspadev" || networkTypeOf(trimmed) === "devnet") return "kaspadev";
  if (
    trimmed === "kaspasim" ||
    trimmed === "simulated" ||
    trimmed === "local-docker-simnet" ||
    networkTypeOf(trimmed) === "simnet"
  ) {
    return "kaspasim";
  }
  throw addrError(`Unknown Kaspa network ID for address prefix: '${networkId}'`);
}

export function kaspaNetworkIdForPrefix(prefix: string): "mainnet" | "testnet-10" | "simnet" | "devnet" {
  switch (prefix.toLowerCase()) {
    case "kaspa":
      return "mainnet";
    case "kaspatest":
      return "testnet-10";
    case "kaspasim":
      return "simnet";
    case "kaspadev":
      return "devnet";
    default:
      throw addrError(`Unsupported Kaspa CashAddr prefix: '${prefix}'`);
  }
}

export interface EncodeKaspaAddressOptions {
  readonly prefix?: string | undefined;
  readonly networkId?: string | undefined;
  readonly version: KaspaAddressVersion;
  readonly payload: Uint8Array | string;
}

export function encodeKaspaAddress(options: EncodeKaspaAddressOptions): string {
  const prefix = options.prefix
    ? String(options.prefix).trim().toLowerCase()
    : options.networkId
      ? kaspaAddressPrefixForNetwork(options.networkId)
      : "simnet";
  const resolvedPrefix =
    prefix === "kaspa" || prefix === "kaspatest" || prefix === "kaspasim" || prefix === "kaspadev"
      ? prefix
      : kaspaAddressPrefixForNetwork(prefix);

  const versionByte = VERSION_TO_BYTE[options.version];
  if (versionByte === undefined) {
    throw addrError(`Unsupported Kaspa address version '${String(options.version)}'`);
  }
  const payloadBytes =
    typeof options.payload === "string"
      ? hexToBytes(options.payload, "address payload")
      : options.payload;
  const expectedLen = EXPECTED_PAYLOAD_LEN[options.version];
  if (!(payloadBytes instanceof Uint8Array) || payloadBytes.length !== expectedLen) {
    throw addrError(
      `${options.version} address requires a ${expectedLen}-byte payload, got ${payloadBytes?.length ?? 0}`
    );
  }

  const raw = concatBytes(Uint8Array.of(versionByte), payloadBytes);
  const words = convertBits(raw, 8, 5, true);
  const mod = cashAddrPolymod([...prefixToWords(resolvedPrefix), ...words, 0, 0, 0, 0, 0, 0, 0, 0]);
  let encoded = `${resolvedPrefix}:`;
  for (let i = 0; i < words.length; i++) encoded += CASHADDR_CHARSET[words[i]!];
  for (let i = 0; i < 8; i++) encoded += CASHADDR_CHARSET[Number((mod >> BigInt(5 * (7 - i))) & 31n)];
  return encoded;
}

export interface DecodedKaspaAddress {
  readonly address: string;
  readonly prefix: KaspaAddressPrefix;
  readonly networkId: "mainnet" | "testnet-10" | "simnet" | "devnet";
  readonly version: KaspaAddressVersion;
  readonly versionByte: number;
  readonly payloadBytes: Uint8Array;
  readonly payloadHex: string;
  readonly isMainnet: boolean;
}

export function decodeKaspaAddress(address: string): DecodedKaspaAddress {
  if (typeof address !== "string") throw addrError("Address must be a string");
  const clean = address.trim().toLowerCase();
  const colonIdx = clean.indexOf(":");
  if (colonIdx <= 0 || colonIdx !== clean.lastIndexOf(":")) {
    throw addrError(`Malformed Kaspa address (expected '<prefix>:<payload>'): '${address}'`);
  }
  const prefix = clean.slice(0, colonIdx);
  if (prefix !== "kaspa" && prefix !== "kaspatest" && prefix !== "kaspasim" && prefix !== "kaspadev") {
    throw addrError(`Unsupported Kaspa address prefix: '${prefix}'`);
  }
  const body = clean.slice(colonIdx + 1);
  if (body.length < 9) throw addrError(`Kaspa address payload too short: '${address}'`);

  const words: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const code = body.charCodeAt(i);
    const val = code < 128 ? CASHADDR_REV[code] : -1;
    if (val === undefined || val < 0) {
      throw addrError(`Invalid CashAddr character in '${address}'`);
    }
    words.push(val);
  }
  if (cashAddrPolymod([...prefixToWords(prefix), ...words]) !== 0n) {
    throw addrError(`Invalid CashAddr checksum on '${address}'`);
  }

  const dataWords = Uint8Array.from(words.slice(0, -8));
  const decoded = convertBits(dataWords, 5, 8, false);
  if (decoded.length < 2) throw addrError(`Empty Kaspa address payload on '${address}'`);

  const versionByte = decoded[0]!;
  const version = BYTE_TO_VERSION.get(versionByte);
  if (!version) throw addrError(`Unsupported Kaspa address version byte 0x${versionByte.toString(16)}`);

  const payloadBytes = decoded.slice(1);
  const expectedLen = EXPECTED_PAYLOAD_LEN[version];
  if (payloadBytes.length !== expectedLen) {
    throw addrError(
      `Invalid ${version} address length (${payloadBytes.length}, expected ${expectedLen}) on '${address}'`
    );
  }
  const networkId = kaspaNetworkIdForPrefix(prefix);
  return {
    address: clean,
    prefix,
    networkId,
    version,
    versionByte,
    payloadBytes,
    payloadHex: bytesToHex(payloadBytes),
    isMainnet: networkId === "mainnet"
  };
}

export function isValidKaspaAddress(address: unknown): address is string {
  if (typeof address !== "string") return false;
  try {
    decodeKaspaAddress(address);
    return true;
  } catch {
    return false;
  }
}

export function addressToScriptPublicKey(address: string): { readonly version: number; readonly script: string } {
  const decoded = decodeKaspaAddress(address);
  switch (decoded.version) {
    case "PubKey":
      return { version: 0, script: `20${decoded.payloadHex}ac` };
    case "PubKeyECDSA":
      return { version: 0, script: `21${decoded.payloadHex}ab` };
    case "ScriptHash":
      return { version: 0, script: `aa20${decoded.payloadHex}87` };
  }
}

export function addressToPskbScriptPublicKeyHex(address: string): string {
  const spk = addressToScriptPublicKey(address);
  return `${spk.version.toString(16).padStart(4, "0")}${spk.script}`;
}

export function scriptPublicKeyToAddress(
  spk: string | { readonly version?: number | undefined; readonly script?: string | undefined },
  networkId: string
): string | undefined {
  let version = 0;
  let script = "";
  if (typeof spk === "string") {
    const clean = spk.trim().toLowerCase();
    if (/^(?:[0-9a-f]{2}){2,}$/.test(clean) && !/^(?:20[0-9a-f]{64}ac|21[0-9a-f]{66}ab|aa20[0-9a-f]{64}87)$/.test(clean)) {
      version = parseInt(clean.slice(0, 4), 16);
      script = clean.slice(4);
    } else {
      script = clean;
    }
  } else if (spk && typeof spk === "object") {
    version = Number(spk.version ?? 0);
    script = String(spk.script ?? "").trim().toLowerCase();
  }
  if (version !== 0) return undefined;

  if (/^20[0-9a-f]{64}ac$/.test(script)) {
    return encodeKaspaAddress({ networkId, version: "PubKey", payload: script.slice(2, 66) });
  }
  if (/^21[0-9a-f]{66}ab$/.test(script)) {
    return encodeKaspaAddress({ networkId, version: "PubKeyECDSA", payload: script.slice(2, 68) });
  }
  if (/^aa20[0-9a-f]{64}87$/.test(script)) {
    return encodeKaspaAddress({ networkId, version: "ScriptHash", payload: script.slice(4, 68) });
  }
  return undefined;
}
