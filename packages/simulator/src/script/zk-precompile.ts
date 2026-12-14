import { bn254 } from "@noble/curves/bn254";
import { verifyR0Succinct } from "./r0-succinct.js";

/*
 * OpZkPrecompile (0xa6), ported from rusty-kaspa v2.1.0 `crypto/txscript/src/zk_precompiles/` (`mod.rs` parse_tag /
 * verify_zk, `tags.rs` ZkTag costs, `groth16/mod.rs` Groth16Precompile, `fields/mod.rs` Fr) and the arkworks 0.6.0
 * code it calls (ark-serialize compressed encodings, ark-ec short Weierstrass decompression and `check`, ark-groth16
 * `prepare_inputs` / `verify_proof_with_prepared_inputs`). The pairing is @noble/curves' bn254 optimal ate pairing:
 * the precompile only compares e(A,B)·e(ic,-γ)·e(C,-δ) with e(α,β), a yes/no answer any non-degenerate bilinear
 * pairing gives identically.
 *
 * Tag 0x20 (Groth16) is reproduced with the node's stack discipline, metering (14 000 000 script units for the tag,
 * then 250 000 per gamma_abc_g1 element before the elements are read) and error texts. Tag 0x21 (RISC Zero succinct
 * STARK receipts) is charged as the node charges it (25 000 000 script units); its eight stack items are popped here
 * and the verdict comes from rusty-kaspa v2.1.0's own Rust verifier compiled to WebAssembly (r0-succinct.ts); without
 * that module it fails closed with SCRIPT_UNSUPPORTED_OPCODE.
 */

/** ZkTag (`tags.rs`). */
export const ZK_TAG_GROTH16 = 0x20;
export const ZK_TAG_R0_SUCCINCT = 0x21;
/** ZkTag::cost: Gram(1000 * 140) / Gram(1000 * 250), 100 script units per gram. */
export const ZK_GROTH16_COST_SCRIPT_UNITS = 14_000_000n;
export const ZK_R0_SUCCINCT_COST_SCRIPT_UNITS = 25_000_000n;
/** GROTH16_GAMMA_ABC_G1_ELEMENT_SCRIPT_UNITS (`groth16/mod.rs`). */
export const GROTH16_GAMMA_ABC_G1_ELEMENT_SCRIPT_UNITS = 250_000n;
/** FR_BYTES (`fields/mod.rs`). */
export const FR_BYTES = 32;

/** The stack operations the precompile needs (the engine's `Stack`). */
export interface ZkStack {
  pop(): Uint8Array;
  popRaw(n: number): Uint8Array[];
  popI32s(n: number): bigint[];
}

/** A failure the precompile reports; `kind` picks the TxScriptError it becomes. */
export class ZkPrecompileError extends Error {
  constructor(
    readonly kind: "zk-integrity" | "unsupported",
    readonly detail: string
  ) {
    super(detail);
    this.name = "ZkPrecompileError";
  }
}

const { Fp, Fp2, Fp12, Fr } = bn254.fields;
const Q = Fp.ORDER;
const R = Fr.ORDER;
const G1 = bn254.G1.ProjectivePoint;
const G2 = bn254.G2.ProjectivePoint;
type G1Point = InstanceType<typeof G1>;
type G2Point = InstanceType<typeof G2>;
type Fp2T = { c0: bigint; c1: bigint };

// ark_serialize::SerializationError Display (ark-serialize 0.6.0 `error.rs`).
const INVALID_DATA = "the input buffer contained invalid data";
const UNEXPECTED_FLAGS = "the call expects empty flags";
/** IoError(err) is printed with `{err:?}`; reading past the end of a `&[u8]` is std's READ_EXACT_EOF. */
const UNEXPECTED_EOF = 'I/O error: Error { kind: UnexpectedEof, message: "failed to fill whole buffer" }';

/** A SerializationError (its Display text). */
class ArkError extends Error {
  constructor(readonly display: string) {
    super(display);
  }
}
/** A Groth16Error (its Display text). */
class Groth16Failure extends Error {
  constructor(readonly display: string) {
    super(display);
  }
}

/** A `&[u8]` reader: a short `read_exact` consumes what is left and fails. */
class Reader {
  private pos = 0;
  constructor(private readonly bytes: Uint8Array) {}
  read(n: number): Uint8Array {
    if (this.bytes.length - this.pos < n) {
      this.pos = this.bytes.length;
      throw new ArkError(UNEXPECTED_EOF);
    }
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  isEmpty(): boolean {
    return this.pos >= this.bytes.length;
  }
}

function leToBigint(bytes: Uint8Array): bigint {
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]!);
  return v;
}

type SwFlag = "positive" | "negative" | "infinity";

/**
 * Fp::deserialize_with_flags (ark-ff `fp/mod.rs`): 32 bytes little endian, the flag bits in the top of the last byte
 * (SWFlags: bit 7 = y negative, bit 6 = infinity, both = UnexpectedFlags; EmptyFlags strips nothing), then the integer
 * must be below the modulus (InvalidData).
 */
function readFp(r: Reader, withFlags: boolean): { value: bigint; flag: SwFlag } {
  const bytes = Uint8Array.from(r.read(32));
  let flag: SwFlag = "positive";
  if (withFlags) {
    const last = bytes[31]!;
    const negative = (last >> 7) & 1;
    const infinity = (last >> 6) & 1;
    if (negative && infinity) throw new ArkError(UNEXPECTED_FLAGS);
    flag = infinity ? "infinity" : negative ? "negative" : "positive";
    bytes[31] = last & 0x3f;
  }
  const value = leToBigint(bytes);
  if (value >= Q) throw new ArkError(INVALID_DATA);
  return { value, flag };
}

/** Fp2 order (ark-ff QuadExtField: c1 first, then c0; each by its canonical integer). */
function fp2Less(a: Fp2T, b: Fp2T): boolean {
  return a.c1 !== b.c1 ? a.c1 < b.c1 : a.c0 < b.c0;
}

/** G1Affine compressed (`short_weierstrass/mod.rs` deserialize_with_mode, Compress::Yes). G1 = E(Fq): always valid. */
function readG1(r: Reader): G1Point {
  const { value: x, flag } = readFp(r, true);
  if (flag === "infinity") return G1.ZERO;
  const rhs = Fp.add(Fp.mul(Fp.sqr(x), x), bn254.G1.CURVE.b);
  let y: bigint;
  try {
    y = Fp.sqrt(rhs);
  } catch {
    throw new ArkError(INVALID_DATA);
  }
  if (Fp.sqr(y) !== rhs) throw new ArkError(INVALID_DATA);
  const negY = Fp.neg(y);
  // get_ys_from_x_unchecked: (smaller, larger); YIsPositive takes the smaller.
  const [small, large] = y < negY ? [y, negY] : [negY, y];
  return G1.fromAffine({ x, y: flag === "positive" ? small : large });
}

/** G2Affine compressed; with Validate::Yes the point must be in the prime-order subgroup (`check`, InvalidData). */
function readG2(r: Reader): G2Point {
  const { value: c0 } = readFp(r, false);
  const { value: c1, flag } = readFp(r, true);
  if (flag === "infinity") return G2.ZERO;
  const x: Fp2T = { c0, c1 };
  const rhs = Fp2.add(Fp2.mul(Fp2.sqr(x), x), bn254.G2.CURVE.b);
  let y: Fp2T;
  try {
    y = Fp2.sqrt(rhs) as Fp2T;
  } catch {
    throw new ArkError(INVALID_DATA);
  }
  if (!Fp2.eql(Fp2.sqr(y), rhs)) throw new ArkError(INVALID_DATA);
  const negY = Fp2.neg(y) as Fp2T;
  const [small, large] = fp2Less(y, negY) ? [y, negY] : [negY, y];
  const point = G2.fromAffine({ x, y: flag === "positive" ? small : large });
  // ark-bn254 g2.rs checks [p]P == [6X^2]P (eprint 2022/352 §4.3), which holds exactly for the order-r subgroup.
  if (!point.isTorsionFree()) throw new ArkError(INVALID_DATA);
  return point;
}

/** Fr from a stack item (`fields/mod.rs` TryFrom<&[u8]>): exactly 32 bytes, little endian, below the group order. */
function frFromItem(item: Uint8Array): bigint {
  if (item.length !== FR_BYTES) throw new ZkPrecompileError("zk-integrity", `Invalid Fr length: expected 32 bytes, got ${item.length}`);
  const v = leToBigint(item);
  if (v >= R) throw new ZkPrecompileError("zk-integrity", `ARK serialization error: ${INVALID_DATA}`);
  return v;
}

/** parse_tag (`zk_precompiles/mod.rs`): one byte; errors are ZkIntegrity. */
export function parseZkTag(stack: ZkStack): number {
  const bytes = stack.pop();
  if (bytes.length === 0) throw new ZkPrecompileError("zk-integrity", "Tag byte is missing");
  if (bytes.length !== 1) throw new ZkPrecompileError("zk-integrity", `Tag byte length ${bytes.length} is invalid`);
  const tag = bytes[0]!;
  if (tag !== ZK_TAG_GROTH16 && tag !== ZK_TAG_R0_SUCCINCT) throw new ZkPrecompileError("zk-integrity", `Unknown tag: ${tag}`);
  return tag;
}

export function zkTagCost(tag: number): bigint {
  return tag === ZK_TAG_GROTH16 ? ZK_GROTH16_COST_SCRIPT_UNITS : ZK_R0_SUCCINCT_COST_SCRIPT_UNITS;
}

/**
 * verify_zk for a parsed tag. `consume` charges script units on the engine's meter and throws its own
 * ExceededCommittedScriptUnits error; `txScriptDetail` gives the Display text of an engine error (a TxScriptError
 * raised inside the precompile becomes Groth16Error::FromTxScript, "Kaspa txscript error: …").
 */
export function verifyZk(
  tag: number,
  stack: ZkStack,
  consume: (units: bigint) => void,
  txScriptDetail: (e: unknown) => string | undefined
): void {
  if (tag === ZK_TAG_R0_SUCCINCT) {
    r0SuccinctVerify(stack, txScriptDetail);
    return;
  }
  try {
    groth16Verify(stack, consume, txScriptDetail);
  } catch (e) {
    if (e instanceof Groth16Failure) throw new ZkPrecompileError("zk-integrity", e.display);
    throw e;
  }
}

/**
 * R0SuccinctPrecompile::verify_zk (`risc0/mod.rs`): `dstack.pop_raw::<8>()` (a stack error becomes
 * R0Error::TxScript, "Txscript error: …"), then upstream's own verifier (r0-succinct.ts, WebAssembly); its R0Error
 * text is the ZkIntegrity detail. The meter is not touched (the tag's cost was charged before).
 */
function r0SuccinctVerify(stack: ZkStack, txScriptDetail: (e: unknown) => string | undefined): void {
  let items: Uint8Array[];
  try {
    items = stack.popRaw(8);
  } catch (e) {
    const detail = txScriptDetail(e);
    if (detail !== undefined) throw new ZkPrecompileError("zk-integrity", `Txscript error: ${detail}`);
    throw e;
  }
  const verdict = verifyR0Succinct(items);
  if (verdict.ok) return;
  if ("unavailable" in verdict) {
    throw new ZkPrecompileError(
      "unsupported",
      verdict.reason === undefined
        ? "OpZkPrecompile with tag 0x21 (RISC Zero succinct receipt): the verifier module wasm/risc0-succinct-verifier.wasm is missing from @hardkas/simulator"
        : `OpZkPrecompile with tag 0x21 (RISC Zero succinct receipt): the verifier module wasm/risc0-succinct-verifier.wasm of @hardkas/simulator could not be loaded (${verdict.reason})`
    );
  }
  throw new ZkPrecompileError("zk-integrity", verdict.error);
}

/** Groth16Precompile::verify_zk (`groth16/mod.rs`). */
function groth16Verify(stack: ZkStack, consume: (units: bigint) => void, txScriptDetail: (e: unknown) => string | undefined): void {
  // Engine errors raised here are Groth16Error::FromTxScript.
  const fromTxScript = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof ZkPrecompileError) throw new Groth16Failure(`Kaspa txscript error: ZK Integrity: ${e.detail}`);
      if (e instanceof ZkIndexError) throw new Groth16Failure(`Kaspa txscript error: ${e.message}`);
      const detail = txScriptDetail(e);
      if (detail !== undefined) throw new Groth16Failure(`Kaspa txscript error: ${detail}`);
      throw e;
    }
  };
  const ark = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof ArkError) throw new Groth16Failure(`ARK serialization error: ${e.display}`);
      throw e;
    }
  };

  const [vkBytes] = fromTxScript(() => stack.popRaw(1));
  const [proofBytes] = fromTxScript(() => stack.popRaw(1));
  const [nRaw] = fromTxScript(() => stack.popI32s(1));
  const nInputs = fromTxScript(() => {
    if (nRaw! < 0n) throw new ZkIndexError(nRaw!);
    return Number(nRaw!);
  });
  const inputs: bigint[] = [];
  for (let i = 0; i < nInputs; i++) {
    const [item] = fromTxScript(() => stack.popRaw(1));
    inputs.push(fromTxScript(() => frFromItem(item!)));
  }

  // deserialize_verifying_key_with_metering
  const r = new Reader(vkBytes!);
  const alpha = ark(() => readG1(r));
  const beta = ark(() => readG2(r));
  const gamma = ark(() => readG2(r));
  const delta = ark(() => readG2(r));
  const count = ark(() => leToBigint(r.read(8)));
  if (count === 0n) throw new Groth16Failure("Groth16 verifying key has empty gamma_abc_g1");
  if (BigInt(inputs.length) + 1n !== count) throw new Groth16Failure("ARK R1CS error: predicate arity doesn't match input");
  const cost = count * GROTH16_GAMMA_ABC_G1_ELEMENT_SCRIPT_UNITS;
  fromTxScript(() => consume(cost > (1n << 64n) - 1n ? (1n << 64n) - 1n : cost));
  const gammaAbc: G1Point[] = [];
  for (let i = 0; i <= inputs.length; i++) gammaAbc.push(ark(() => readG1(r)));
  if (!r.isEmpty()) throw new Groth16Failure("Groth16 verifying key has trailing bytes");

  // prepare_verifying_key: e(α, β) (identity points contribute 1, as ark's Miller loop skips them).
  const alphaBeta = pairingProduct([[alpha, beta]]);

  // Proof::deserialize_compressed: a (G1), b (G2, validated), c (G1); then no trailing bytes.
  const pr = new Reader(proofBytes!);
  const a = ark(() => readG1(pr));
  const b = ark(() => readG2(pr));
  const c = ark(() => readG1(pr));
  if (!pr.isEmpty()) throw new Groth16Failure("Groth16 proof has trailing bytes");

  // prepare_inputs: gamma_abc[0] + Σ input_i · gamma_abc[i + 1]
  let ic = gammaAbc[0]!;
  for (let i = 0; i < inputs.length; i++) ic = ic.add(gammaAbc[i + 1]!.multiplyUnsafe(inputs[i]!));

  const lhs = pairingProduct([
    [a, b],
    [ic, gamma.negate()],
    [c, delta.negate()]
  ]);
  if (!Fp12.eql(lhs, alphaBeta)) throw new Groth16Failure("Groth16 verification failed");
}

/** TxScriptError::InvalidIndex from i32_to_usize, as an engine error. */
export class ZkIndexError extends Error {
  constructor(readonly value: bigint) {
    super(`${value} cannot be used as an array index`);
  }
}

function pairingProduct(pairs: Array<[G1Point, G2Point]>) {
  const live = pairs.filter(([p, q]) => !p.equals(G1.ZERO) && !q.equals(G2.ZERO)).map(([g1, g2]) => ({ g1, g2 }));
  return live.length === 0 ? Fp12.ONE : bn254.pairingBatch(live);
}
