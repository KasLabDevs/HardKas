import { HardkasError } from "./errors.js";
import { bytesToHex, concatBytes, hexToBytes } from "./bytes-portable.js";
import { KaspaHasher, type KaspaSighashTransaction } from "./kaspa-sighash.js";
import { getPortableKaspaWasm } from "./kaspa-wasm-registry.js";

const NATIVE_SUBNETWORK_ID = "00".repeat(20);
const COINBASE_SUBNETWORK_ID = "01" + "00".repeat(19);

/**
 * Pure-TS port of Kaspa `ScriptBuilder::add_data` (canonical minimal push opcodes, including OP_0, OP_1..OP_16,
 * OP_1NEGATE, direct length 1..75, OP_PUSHDATA1, OP_PUSHDATA2, OP_PUSHDATA4).
 */
export function scriptBuilderAddData(data: Uint8Array | string): Uint8Array {
  const bytes = typeof data === "string" ? hexToBytes(data, "script data") : data;
  const len = bytes.length;
  if (len === 0) return Uint8Array.of(0x00);
  if (len === 1) {
    const b = bytes[0]!;
    if (b === 0x81) return Uint8Array.of(0x4f);
    if (b >= 1 && b <= 16) return Uint8Array.of(0x50 + b);
    return Uint8Array.of(0x01, b);
  }
  if (len < 0x4c) {
    return concatBytes(Uint8Array.of(len), bytes);
  }
  if (len <= 0xff) {
    return concatBytes(Uint8Array.of(0x4c, len), bytes);
  }
  if (len <= 0xffff) {
    return concatBytes(Uint8Array.of(0x4d, len & 0xff, (len >> 8) & 0xff), bytes);
  }
  const out = new Uint8Array(5 + len);
  out[0] = 0x4e;
  new DataView(out.buffer).setUint32(1, len, true);
  out.set(bytes, 5);
  return out;
}

export function buildScriptPushSequence(chunks: readonly (Uint8Array | string)[]): string {
  return bytesToHex(concatBytes(...chunks.map((c) => scriptBuilderAddData(c))));
}

/** Standard Kaspa P2PK unlock script pushing `<64B sig><1B sighashType>` (or `<65B sigWithType>`). */
export function buildP2pkSignatureScriptHex(signatureHex: string, sighashType = 1): string {
  const sigBytes = hexToBytes(signatureHex, "signature");
  if (sigBytes.length === 64) {
    return bytesToHex(scriptBuilderAddData(concatBytes(sigBytes, Uint8Array.of(sighashType & 0xff))));
  }
  if (sigBytes.length === 65) {
    return bytesToHex(scriptBuilderAddData(sigBytes));
  }
  throw new HardkasError(
    "KASPA_SIGNATURE_INVALID",
    `Expected 64-byte raw or 65-byte typed signature hex, got ${sigBytes.length} bytes`
  );
}

/** Standard Kaspa P2SH signature script pushing each `<sig><hashType>` followed by `<redeemScript>`. */
export function buildP2shSignatureScriptHex(
  signatures: readonly (string | Uint8Array)[],
  redeemScriptHex?: string | null,
  sighashType = 1
): string {
  const chunks: Uint8Array[] = [];
  for (const sig of signatures) {
    const raw = typeof sig === "string" ? hexToBytes(sig, "partial signature") : sig;
    if (raw.length === 64) {
      chunks.push(scriptBuilderAddData(concatBytes(raw, Uint8Array.of(sighashType & 0xff))));
    } else if (raw.length === 65) {
      chunks.push(scriptBuilderAddData(raw));
    } else {
      throw new HardkasError(
        "KASPA_SIGNATURE_INVALID",
        `Expected 64-byte or 65-byte partial signature, got ${raw.length} bytes`
      );
    }
  }
  if (typeof redeemScriptHex === "string" && redeemScriptHex.length > 0) {
    chunks.push(scriptBuilderAddData(hexToBytes(redeemScriptHex, "redeemScript")));
  }
  return bytesToHex(concatBytes(...chunks));
}

export interface PortableTxForId extends KaspaSighashTransaction {
  readonly signatureScripts?: readonly string[] | undefined;
  readonly mass?: bigint | number | undefined;
}

/** Pure-JS v0 Kaspa consensus TransactionID (domain `"TransactionID"`). */
export function computeKaspaTransactionIdV0(tx: PortableTxForId): string {
  if (Number(tx.version ?? 0) !== 0) {
    throw new HardkasError(
      "TX_ID_VERSION_MISMATCH",
      `computeKaspaTransactionIdV0 only supports tx version 0 (got ${String(tx.version)})`
    );
  }
  const h = new KaspaHasher("TransactionID");
  const coinbase = String(tx.subnetworkId ?? NATIVE_SUBNETWORK_ID).toLowerCase() === COINBASE_SUBNETWORK_ID;
  h.u16(0).u64(BigInt(tx.inputs.length));
  tx.inputs.forEach((inp, idx) => {
    h.bytes(hexToBytes(inp.transactionId, `input ${idx} txid`)).u32(Number(inp.index));
    if (coinbase) {
      const sigScript = tx.signatureScripts?.[idx] ?? "";
      h.varBytes(hexToBytes(sigScript, `input ${idx} signatureScript`)).u8(Number(inp.sigOpCount ?? 0));
    } else {
      h.varBytes(new Uint8Array(0));
    }
    h.u64(BigInt(inp.sequence));
  });
  h.u64(BigInt(tx.outputs.length));
  for (const out of tx.outputs) {
    h.u64(BigInt(out.value))
      .u16(Number(out.scriptPublicKey.version))
      .varBytes(hexToBytes(out.scriptPublicKey.script, "output scriptPublicKey"));
  }
  h.u64(BigInt(tx.lockTime))
    .bytes(hexToBytes(tx.subnetworkId || NATIVE_SUBNETWORK_ID, "subnetworkId"))
    .u64(BigInt(tx.gas ?? 0))
    .varBytes(hexToBytes(tx.payload ?? "", "payload"));
  return bytesToHex(h.digest());
}

/**
 * Computes Kaspa TransactionID: v0 in pure TS (zero WASM), v1 via registered portable WASM runtime (`registerPortableKaspaWasm`
 * on web/Capacitor or injected `wasmModule`).
 */
export function computeKaspaTransactionId(tx: PortableTxForId, wasmModule?: any): string {
  const version = Number(tx.version ?? 0);
  if (version === 0) return computeKaspaTransactionIdV0(tx);
  const k = wasmModule ?? getPortableKaspaWasm();
  if (!k) {
    throw new HardkasError(
      "TX_ID_V1_WASM_REQUIRED",
      `Computing consensus transactionId for tx version ${version} requires a registered kaspa-wasm runtime (call registerPortableKaspaWasm)`
    );
  }
  const wasmTx = new k.Transaction({
    version,
    inputs: tx.inputs.map((inp, idx) => ({
      previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) },
      signatureScript: tx.signatureScripts?.[idx] ?? "",
      sequence: BigInt(inp.sequence),
      sigOpCount: Number(inp.sigOpCount ?? 1)
    })),
    outputs: tx.outputs.map((out) => ({
      value: BigInt(out.value),
      scriptPublicKey: new k.ScriptPublicKey(out.scriptPublicKey.version, out.scriptPublicKey.script),
      ...(out.covenant ? { covenant: out.covenant } : {})
    })),
    lockTime: BigInt(tx.lockTime),
    subnetworkId: tx.subnetworkId || NATIVE_SUBNETWORK_ID,
    gas: BigInt(tx.gas ?? 0),
    payload: tx.payload ?? ""
  });
  return String(wasmTx.id).toLowerCase();
}

const COVENANT_ID_KEYS = ["covenantId", "covenant_id"] as const;

function cleanCovenantIdValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text =
    typeof value === "string"
      ? value
      : typeof (value as { toString?: unknown }).toString === "function"
        ? String(value)
        : "";
  return text.trim() === "" ? undefined : text;
}

/** Portable covenant ID extractor across UTXO shapes (`covenantId`, `utxoEntry.covenantId`, `entry.covenantId`). */
export function covenantIdOfUtxo(utxo: unknown): string | undefined {
  if (utxo === null || typeof utxo !== "object") return undefined;
  const u = utxo as Record<string, any>;
  for (const holder of [u, u.utxoEntry, u.entry]) {
    if (holder === null || typeof holder !== "object") continue;
    for (const name of COVENANT_ID_KEYS) {
      const id = cleanCovenantIdValue(holder[name]);
      if (id !== undefined) return id;
    }
  }
  return undefined;
}

export function isCovenantUtxoEntry(utxo: unknown): boolean {
  return covenantIdOfUtxo(utxo) !== undefined;
}

export function partitionCovenantUtxoEntries<T>(utxos: readonly T[]): { spendable: T[]; covenant: T[] } {
  const spendable: T[] = [];
  const covenant: T[] = [];
  for (const u of utxos) (isCovenantUtxoEntry(u) ? covenant : spendable).push(u);
  return { spendable, covenant };
}
