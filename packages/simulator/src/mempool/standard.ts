/*
 * Mempool standardness, ported from rusty-kaspa v2.1.0:
 *  - crypto/txscript/src/script_class.rs `ScriptClass::from_script` (PubKey, PubKeyECDSA, ScriptHash, NonStandard);
 *  - crypto/txscript/src/lib.rs `p2sh_sig_scanner` (signature operations of a P2SH redeem script, from-stack variants and
 *    multisig key counts included; a malformed script counts 0);
 *  - mining/src/mempool/check_transaction_standard.rs `MAX_STANDARD_P2SH_SIG_OPS` = 15.
 * The node applies them to every RPC submission (kaspad passes `relay_non_std_transactions = false`, daemon.rs).
 */

/** crypto/txscript MAX_SCRIPT_PUBLIC_KEY_VERSION. */
export const MAX_SCRIPT_PUBLIC_KEY_VERSION = 0;
/** check_transaction_standard.rs MAX_STANDARD_P2SH_SIG_OPS. */
export const MAX_STANDARD_P2SH_SIG_OPS = 15;
/** txscript MAX_PUB_KEYS_PER_MUTLTISIG. */
const MAX_PUB_KEYS_PER_MULTISIG = 20;

export type ScriptClass = "PubKey" | "PubKeyECDSA" | "ScriptHash" | "NonStandard";

const OP_DATA32 = 0x20;
const OP_DATA33 = 0x21;
const OP_CHECKSIG = 0xac;
const OP_CHECKSIG_ECDSA = 0xab;
const OP_BLAKE2B = 0xaa;
const OP_EQUAL = 0x87;
const OP_PUSHDATA1 = 0x4c;
const OP_PUSHDATA2 = 0x4d;
const OP_PUSHDATA4 = 0x4e;
const OP_1 = 0x51;
const OP_16 = 0x60;
const OP_CHECKSIGVERIFY = 0xad;
const OP_CHECKMULTISIG = 0xae;
const OP_CHECKMULTISIGVERIFY = 0xaf;
const OP_CHECKMULTISIG_ECDSA = 0xa9;
const OP_CHECKSIG_FROM_STACK = 0xd7;
const OP_CHECKSIG_FROM_STACK_ECDSA = 0xd8;

function bytes(hex: string): Uint8Array {
  const clean = String(hex ?? "").replace(/^0x/, "").toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) return new Uint8Array(0);
  return Uint8Array.from(Buffer.from(clean, "hex"));
}

const isP2pk = (s: Uint8Array) => s.length === 34 && s[0] === OP_DATA32 && s[33] === OP_CHECKSIG;
const isP2pkEcdsa = (s: Uint8Array) => s.length === 35 && s[0] === OP_DATA33 && s[34] === OP_CHECKSIG_ECDSA;
const isP2sh = (s: Uint8Array) => s.length === 35 && s[0] === OP_BLAKE2B && s[1] === OP_DATA32 && s[34] === OP_EQUAL;

/** script_class.rs `ScriptClass::from_script`. */
export function scriptClass(version: number, scriptHex: string): ScriptClass {
  if (Number(version) !== MAX_SCRIPT_PUBLIC_KEY_VERSION) return "NonStandard";
  const s = bytes(scriptHex);
  if (isP2pk(s)) return "PubKey";
  if (isP2pkEcdsa(s)) return "PubKeyECDSA";
  if (isP2sh(s)) return "ScriptHash";
  return "NonStandard";
}

/** One parsed opcode: its value and, for a push, its data. `undefined` when the script is malformed. */
function parse(script: Uint8Array): Array<{ op: number; data: Uint8Array }> | undefined {
  const out: Array<{ op: number; data: Uint8Array }> = [];
  let pc = 0;
  while (pc < script.length) {
    const op = script[pc]!;
    let len = 0;
    let start = pc + 1;
    if (op >= 0x01 && op <= 0x4b) len = op;
    else if (op === OP_PUSHDATA1) {
      if (start + 1 > script.length) return undefined;
      len = script[start]!;
      start += 1;
    } else if (op === OP_PUSHDATA2) {
      if (start + 2 > script.length) return undefined;
      len = script[start]! | (script[start + 1]! << 8);
      start += 2;
    } else if (op === OP_PUSHDATA4) {
      if (start + 4 > script.length) return undefined;
      len = (script[start]! | (script[start + 1]! << 8) | (script[start + 2]! << 16)) + script[start + 3]! * 0x1000000;
      start += 4;
    }
    if (start + len > script.length) return undefined;
    out.push({ op, data: script.subarray(start, start + len) });
    pc = start + len;
  }
  return out;
}

/** data_stack.rs `deserialize_i64` (sign-magnitude little endian, at most 8 bytes, minimality not required). */
function deserializeI64(v: Uint8Array): bigint | undefined {
  if (v.length > 8) return undefined;
  if (v.length === 0) return 0n;
  const msb = v[v.length - 1]!;
  let acc = BigInt(msb & 0x7f);
  for (let i = v.length - 2; i >= 0; i--) acc = (acc << 8n) + BigInt(v[i]!);
  return msb & 0x80 ? -acc : acc;
}

/** lib.rs `p2sh_sig_scanner`: 0 unless the spent script is P2SH. */
export function p2shSigScanner(signatureScriptHex: string, spkVersion: number, spkScriptHex: string): number {
  if (!isP2sh(bytes(spkScriptHex))) return 0;
  void spkVersion;
  const sigOps = parse(bytes(signatureScriptHex));
  if (!sigOps || sigOps.length === 0) return 0;
  const redeem = sigOps[sigOps.length - 1]!.data;
  const ops = parse(redeem);
  if (!ops) return 0;
  let sigops = 0;
  let prevMultisigCount: number | undefined;
  for (const { op, data } of ops) {
    const multisigCount = prevMultisigCount;
    prevMultisigCount = undefined;
    if (
      op === OP_CHECKSIG ||
      op === OP_CHECKSIGVERIFY ||
      op === OP_CHECKSIG_ECDSA ||
      op === OP_CHECKSIG_FROM_STACK ||
      op === OP_CHECKSIG_FROM_STACK_ECDSA
    ) {
      sigops += 1;
    } else if (op === OP_CHECKMULTISIG || op === OP_CHECKMULTISIGVERIFY || op === OP_CHECKMULTISIG_ECDSA) {
      sigops += multisigCount ?? MAX_PUB_KEYS_PER_MULTISIG;
    } else if (op >= OP_1 && op <= OP_16) {
      prevMultisigCount = op - OP_1 + 1;
    } else if (op <= OP_PUSHDATA4) {
      const n = deserializeI64(data);
      prevMultisigCount = n !== undefined && n >= 1n && n <= BigInt(MAX_PUB_KEYS_PER_MULTISIG) ? Number(n) : undefined;
    }
  }
  return sigops;
}
