import {
  HardkasError,
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  decodeKaspaAddress,
  kaspaNetworkIdForPrefix,
  utf8ToBytes,
  type PortableSigningSession
} from "@hardkas/core/portable";
import { deserializeSession, serializeSession } from "../pskt/portable.js";

const SOMPI_PER_KAS = 100_000_000n;
const MAX_U64 = 0xFFFF_FFFF_FFFF_FFFFn;
const QR_SESSION_PREFIX = "hardkas:pskt:v1:";

export interface ParsedKaspaUri {
  readonly address: string;
  readonly networkId: string;
  readonly amountSompi?: bigint;
  readonly label?: string;
  readonly message?: string;
}

/** Exact integer sompi -> decimal KAS display string (up to 8 decimal places, trailing zeros trimmed). */
export function sompiToKasDisplay(sompi: bigint | number | string): string {
  const value = typeof sompi === "bigint" ? sompi : BigInt(String(sompi).trim());
  if (value < 0n || value > MAX_U64) {
    throw new HardkasError("INVALID_KAS_AMOUNT", "Sompi amount must fit in unsigned 64-bit integer range");
  }
  const whole = value / SOMPI_PER_KAS;
  const frac = value % SOMPI_PER_KAS;
  if (frac === 0n) return whole.toString();
  const fracStr = frac.toString().padStart(8, "0").replace(/0+$/, "");
  return `${whole.toString()}.${fracStr}`;
}

/** Exact decimal KAS string/number -> sompi `bigint` (rejects > 8 fractional decimals, negatives, NaN). */
export function kasToSompi(kas: string | number): bigint {
  const raw = typeof kas === "number" ? String(kas) : String(kas).trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) {
    throw new HardkasError("INVALID_KAS_AMOUNT", `Invalid KAS amount '${raw}'`);
  }
  const wholeStr = match[1]!;
  const fracStr = match[2] ?? "";
  if (fracStr.length > 8) {
    throw new HardkasError("INVALID_KAS_AMOUNT", `KAS amount '${raw}' has more than 8 decimal places`);
  }
  const value = BigInt(wholeStr) * SOMPI_PER_KAS + BigInt(fracStr.padEnd(8, "0"));
  if (value > MAX_U64) {
    throw new HardkasError("INVALID_KAS_AMOUNT", `KAS amount '${raw}' exceeds u64 sompi maximum`);
  }
  return value;
}

/** Build a payment request URI (`<prefix>:<payload>?amount=...&label=...&message=...`). */
export function buildKaspaUri(input: {
  readonly address: string;
  readonly amountSompi?: bigint | number | string;
  readonly amountKas?: string;
  readonly label?: string;
  readonly message?: string;
}): string {
  const decoded = decodeKaspaAddress(input.address);
  const baseAddress = `${decoded.prefix}:${decoded.payloadHex ? input.address.split(":")[1]!.toLowerCase() : ""}`;
  const params = new URLSearchParams();
  if (input.amountSompi !== undefined) {
    params.set("amount", sompiToKasDisplay(input.amountSompi));
  } else if (input.amountKas !== undefined) {
    params.set("amount", sompiToKasDisplay(kasToSompi(input.amountKas)));
  }
  if (input.label !== undefined && input.label !== "") {
    params.set("label", input.label);
  }
  if (input.message !== undefined && input.message !== "") {
    params.set("message", input.message);
  }
  const query = params.toString().replace(/\+/g, "%20");
  return query ? `${baseAddress}?${query}` : baseAddress;
}

/** Parse and validate a Kaspa URI (`kaspa:...`, `kaspatest:...`, `kaspasim:...`, `kaspadev:...`). */
export function parseKaspaUri(uri: string): ParsedKaspaUri {
  const trimmed = String(uri ?? "").trim();
  const qIdx = trimmed.indexOf("?");
  const addrPart = qIdx === -1 ? trimmed : trimmed.slice(0, qIdx);
  const queryPart = qIdx === -1 ? "" : trimmed.slice(qIdx + 1);

  const decoded = decodeKaspaAddress(addrPart);
  const networkId = kaspaNetworkIdForPrefix(decoded.prefix);
  const params = new URLSearchParams(queryPart);

  const amountParam = params.get("amount");
  const labelParam = params.get("label");
  const messageParam = params.get("message");

  return {
    address: addrPart.toLowerCase(),
    networkId,
    ...(amountParam !== null && amountParam !== "" ? { amountSompi: kasToSompi(amountParam) } : {}),
    ...(labelParam !== null ? { label: labelParam } : {}),
    ...(messageParam !== null ? { message: messageParam } : {})
  };
}

/** Encode a `PortableSigningSession` into a compact ASCII QR/deep-link payload (`hardkas:pskt:v1:<base64>`). */
export function encodeMobileSessionQr(session: PortableSigningSession): string {
  const checked = deserializeSession(serializeSession(session));
  const encoded = bytesToBase64(utf8ToBytes(JSON.stringify(checked)));
  return `${QR_SESSION_PREFIX}${encoded}`;
}

/** Decode and cryptographically verify integrity hashes of a `PortableSigningSession` QR or raw JSON string. */
export function decodeMobileSessionQr(qrOrJson: string): PortableSigningSession {
  const trimmed = String(qrOrJson ?? "").trim();
  if (!trimmed) {
    throw new HardkasError("MOBILE_QR_EMPTY", "QR session payload is empty");
  }
  const jsonText = trimmed.startsWith(QR_SESSION_PREFIX)
    ? bytesToUtf8(base64ToBytes(trimmed.slice(QR_SESSION_PREFIX.length)))
    : trimmed;
  return deserializeSession(jsonText);
}
