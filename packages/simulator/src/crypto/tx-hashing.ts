import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { blake3 } from "@noble/hashes/blake3.js";
import { KaspaHasher, bytesToHex } from "./kaspa-sighash.js";
import type { KaspaRpcTransaction } from "../types.js";

/*
 * Transaction hashing as rusty-kaspa consensus/core/src/hashing/tx.rs does it (SIM-04, audit 6-nov-2026):
 *  - v0 id (`id_v0`): blake2b keyed "TransactionID" over the transaction without signature scripts (non-coinbase) and
 *    without the mass, computed here; it does not depend on kaspa-wasm being installed (checked against kaspa-wasm in
 *    test/differential-wasm.test.ts).
 *  - v1 id (`id_v1`, payload digest + the rest without payload, signatures or mass): computed only by the managed
 *    kaspa-wasm. Without it the id is refused (SIMULATOR_TXID_V1_UNAVAILABLE), never replaced by the v0 hasher, which gave
 *    v1 transactions an id the node would not.
 *  - hash(): blake2b keyed "TransactionHash" over the full transaction.
 */

export const COINBASE_SUBNETWORK_ID = "01" + "00".repeat(19);
export const NATIVE_SUBNETWORK_ID = "00".repeat(20);

function txidError(code: string, message: string, cause?: unknown): Error {
  const err = new Error(`${code}: ${message}`);
  (err as any).code = code;
  if (cause !== undefined) (err as any).cause = cause;
  return err;
}

// The managed kaspa-wasm, loaded once; a load failure is kept (and reported) instead of being retried on every id.
let wasmState: { k: any } | { error: unknown } | undefined;
function managedWasm(): any {
  if (!wasmState) {
    try {
      wasmState = { k: loadManagedKaspaWasmSync() };
    } catch (error) {
      wasmState = { error };
    }
  }
  if ("k" in wasmState) return wasmState.k;
  const cause: any = wasmState.error;
  throw txidError(
    "SIMULATOR_TXID_V1_UNAVAILABLE",
    `a v1 transaction id needs the managed kaspa-wasm (hardkas toolchain install kaspa-wasm): ${cause?.code ?? cause?.message ?? cause}`,
    cause
  );
}

function idV1FromWasm(tx: KaspaRpcTransaction, k: any): string {
  try {
    const inputs = (tx.inputs || []).map((inp: any) => {
      const txid = String(inp.previousOutpoint?.transactionId || "").replace(/^0x/, "");
      const index = Number(inp.previousOutpoint?.index ?? 0);
      const po = new k.TransactionOutpoint(new k.Hash(txid), index);
      const sigScript = typeof inp.signatureScript === "string"
        ? Buffer.from(inp.signatureScript.replace(/^0x/, ""), "hex")
        : (inp.signatureScript ?? new Uint8Array(0));
      const i = new k.TransactionInput({
        previousOutpoint: po,
        signatureScript: sigScript,
        sequence: BigInt(inp.sequence ?? 0),
        sigOpCount: Number(inp.sigOpCount ?? 0)
      });
      if (inp.computeBudget !== undefined) {
        i.computeBudget = Number(inp.computeBudget);
      }
      return i;
    });

    const outputs = (tx.outputs || []).map((out: any) => {
      const spk = out.scriptPublicKey;
      const script = typeof spk === "string" ? spk : (spk?.scriptPublicKey ?? spk?.script ?? "");
      const ver = typeof spk === "object" ? Number(spk?.version ?? 0) : 0;
      const wasmOut = new k.TransactionOutput(
        BigInt(out.amount ?? out.value ?? 0),
        new k.ScriptPublicKey(ver, script.replace(/^0x/, ""))
      );
      if (out.covenant) {
        // a malformed binding is an error, never an output silently left without its covenant
        wasmOut.covenant = new k.CovenantBinding(
          Number(out.covenant.authorizingInput ?? 0),
          new k.Hash(String(out.covenant.covenantId).replace(/^0x/, ""))
        );
      }
      return wasmOut;
    });

    const wasmTx = new k.Transaction({
      version: Number(tx.version ?? 0),
      inputs,
      outputs,
      lockTime: BigInt(tx.lockTime ?? 0),
      subnetworkId: String(tx.subnetworkId || NATIVE_SUBNETWORK_ID).replace(/^0x/, ""),
      gas: BigInt(tx.gas ?? 0),
      payload: typeof tx.payload === "string"
        ? Buffer.from(tx.payload.replace(/^0x/, ""), "hex")
        : (tx.payload ?? new Uint8Array(0)),
      mass: BigInt(tx.mass ?? 0)
    });
    wasmTx.finalize();
    return String(wasmTx.id).toLowerCase();
  } catch (e: any) {
    throw txidError("SIMULATOR_TXID_INVALID_TRANSACTION", `kaspa-wasm cannot compute the id of this v1 transaction: ${e?.message ?? e}`, e);
  }
}

function hex(s: string): Uint8Array {
  const clean = (s ?? "").replace(/^0x/, "");
  if (!/^(?:[0-9a-f]{2})*$/i.test(clean)) throw new Error(`TX_HASH_INPUT_INVALID: not hex: ${s}`);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

/** A script public key as transmitted: either bare script hex, or "vvvv"+script (kaspa-wasm form). */
export function splitScriptPublicKey(spk: { version?: number; scriptPublicKey: string }): { version: number; script: string } {
  return { version: Number(spk.version ?? 0), script: spk.scriptPublicKey.toLowerCase() };
}

export function isCoinbaseTx(tx: KaspaRpcTransaction): boolean {
  return String(tx.subnetworkId ?? "").toLowerCase() === COINBASE_SUBNETWORK_ID;
}

/** What writeTransaction needs from a hasher (KaspaHasher, blake2b, or Blake3KeyedHasher). */
interface TxHasher {
  bytes(b: Uint8Array): TxHasher;
  u8(n: number): TxHasher;
  u16(n: number): TxHasher;
  u32(n: number): TxHasher;
  u64(n: bigint): TxHasher;
  bool(v: boolean): TxHasher;
  varBytes(b: Uint8Array): TxHasher;
}

/**
 * crypto/hashes blake3_hasher!: blake3 keyed with the domain separator zero-padded to 32 bytes (PayloadDigest,
 * TransactionRest, TransactionV1Id; the other domains are blake2b, KaspaHasher).
 */
class Blake3KeyedHasher implements TxHasher {
  private readonly h: ReturnType<typeof blake3.create>;
  constructor(domain: string) {
    const key = new Uint8Array(32);
    key.set(new TextEncoder().encode(domain));
    this.h = blake3.create({ key });
  }
  bytes(b: Uint8Array): this {
    this.h.update(b);
    return this;
  }
  u8(n: number): this {
    return this.bytes(Uint8Array.of(n & 0xff));
  }
  u16(n: number): this {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return this.bytes(b);
  }
  u32(n: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return this.bytes(b);
  }
  u64(n: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, n), true);
    return this.bytes(b);
  }
  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }
  varBytes(b: Uint8Array): this {
    return this.u64(BigInt(b.length)).bytes(b);
  }
  digest(): Uint8Array {
    return this.h.digest();
  }
}

// hashing/tx.rs TxEncodingFlags
const EXCLUDE_SIGNATURE_SCRIPT = 1;
const EXCLUDE_MASS_COMMIT = 2;
const EXCLUDE_PAYLOAD = 4;

/**
 * hashing/tx.rs `write_transaction` for every version: v0 inputs carry the sig op count after the signature script, v1
 * inputs the compute budget (u16) after the sequence (only when the mass commitment is encoded); v1 outputs carry their
 * covenant binding; the storage mass is encoded when > 0 for v0, always for v1 (unless excluded).
 */
function writeTransaction(h: TxHasher, tx: KaspaRpcTransaction, flags: number): void {
  const version = Number(tx.version ?? 0);
  h.u16(version).u64(BigInt(tx.inputs.length));
  for (const i of tx.inputs) {
    h.bytes(hex(i.previousOutpoint.transactionId)).u32(Number(i.previousOutpoint.index));
    if (!(flags & EXCLUDE_SIGNATURE_SCRIPT)) {
      h.varBytes(hex(i.signatureScript ?? ""));
      if (version < 1) h.u8(Number(i.sigOpCount ?? 0));
    } else {
      h.varBytes(new Uint8Array(0));
    }
    h.u64(BigInt(i.sequence ?? 0));
    if (!(flags & EXCLUDE_MASS_COMMIT) && version >= 1) h.u16(Number(i.computeBudget ?? 0));
  }
  h.u64(BigInt(tx.outputs.length));
  for (const o of tx.outputs) {
    const spk = splitScriptPublicKey(o.scriptPublicKey);
    h.u64(BigInt(o.amount)).u16(spk.version).varBytes(hex(spk.script));
    if (version >= 1) {
      h.bool(o.covenant !== undefined);
      if (o.covenant) h.u16(Number(o.covenant.authorizingInput)).bytes(hex(o.covenant.covenantId));
    }
  }
  h.u64(BigInt(tx.lockTime ?? 0))
    .bytes(hex(tx.subnetworkId || NATIVE_SUBNETWORK_ID))
    .u64(BigInt(tx.gas ?? 0))
    .varBytes(flags & EXCLUDE_PAYLOAD ? new Uint8Array(0) : hex(tx.payload ?? ""));
  if (!(flags & EXCLUDE_MASS_COMMIT)) {
    const mass = BigInt(tx.mass ?? 0);
    if (version >= 1 || mass > 0n) h.u64(mass);
  }
}

/** The v0 consensus id (`id_v0`), computed locally. */
export function transactionIdV0(tx: KaspaRpcTransaction): string {
  if (Number(tx.version ?? 0) !== 0) {
    throw txidError("SIMULATOR_TXID_VERSION_MISMATCH", `transactionIdV0 called on a version ${tx.version} transaction`);
  }
  const h = new KaspaHasher("TransactionID");
  writeTransaction(h, tx, EXCLUDE_SIGNATURE_SCRIPT | EXCLUDE_MASS_COMMIT);
  return bytesToHex(h.digest());
}

/**
 * The v1 consensus id computed locally (hashing/tx.rs `id_v1`): keyed blake3 "TransactionV1Id" over the payload digest
 * ("PayloadDigest" of the payload) and the rest digest ("TransactionRest" of the transaction without payload, signature
 * scripts and mass). Used for the coinbase, which the simulator builds itself; checked against the node's ids
 * (test/dag-parity-node-fixture.test.ts).
 */
export function transactionIdV1(tx: KaspaRpcTransaction): string {
  if (Number(tx.version ?? 0) < 1) {
    throw txidError("SIMULATOR_TXID_VERSION_MISMATCH", `transactionIdV1 called on a version ${tx.version} transaction`);
  }
  const payload = new Blake3KeyedHasher("PayloadDigest").bytes(hex(tx.payload ?? "")).digest();
  const rest = new Blake3KeyedHasher("TransactionRest");
  writeTransaction(rest, tx, EXCLUDE_PAYLOAD | EXCLUDE_SIGNATURE_SCRIPT | EXCLUDE_MASS_COMMIT);
  return bytesToHex(new Blake3KeyedHasher("TransactionV1Id").bytes(payload).bytes(rest.digest()).digest());
}

/**
 * The consensus transaction id: v0 computed here, v1 (and later) by the managed kaspa-wasm. Throws
 * SIMULATOR_TXID_V1_UNAVAILABLE (no kaspa-wasm) or SIMULATOR_TXID_INVALID_TRANSACTION; never falls back.
 */
export function transactionId(tx: KaspaRpcTransaction): string {
  if (Number(tx.version ?? 0) === 0) return transactionIdV0(tx);
  return idV1FromWasm(tx, managedWasm());
}

/**
 * The full transaction hash (hashing/tx.rs `hash`: signature scripts, compute budgets and the committed mass included),
 * the leaf of the block's hash merkle root.
 */
export function transactionHash(tx: KaspaRpcTransaction): string {
  const h = new KaspaHasher("TransactionHash");
  writeTransaction(h, tx, 0);
  return bytesToHex(h.digest());
}

/** Test seam: forget the cached kaspa-wasm load result. */
export function resetManagedWasmCacheForTests(): void {
  wasmState = undefined;
}
