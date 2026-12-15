/*
 * The OpZkPrecompile scenario (zk-precompile-node-fixture.test.ts, hermetic, against the recorded log of rusty-kaspad
 * v2.1.0; zk-precompile.simnet.test.ts, live). Coins are locked in P2SH outputs whose redeem script is the opcode
 * alone (`a6`); each spend pushes the precompile's stack (public inputs, their count, proof, verifying key, tag) in
 * its signature script, so one lock serves every vector. The Groth16 data is rusty-kaspa's own test vector
 * (`crypto/txscript/src/zk_precompiles/tests/helpers.rs` load_groth_fields: a RISC Zero Groth16 receipt, 5 public
 * inputs). Vectors: valid spends (version 1 with the exact script-unit boundary, version 0 with sig-op units), the
 * metering failures, every tag error, and malformed or wrong proofs, keys and public inputs (flags, coordinates not
 * below the modulus, x without a square root, G2 outside the subgroup, points at infinity, trailing and missing bytes,
 * arity). Each submission is logged with the node's exact verdict and text; then the template, a mined block and the
 * spends' outputs.
 */
import { bn254 } from "@noble/curves/bn254";
import { v1StorageMass } from "@hardkas/tx-builder";
import { computeTransactionId, type KaspaRpcTransaction } from "../../src/index.js";
import { pushData, p2shScript } from "./consensus-vectors.js";
import { buildScenarioTx, MINER_SCRIPT, type MempoolTarget, type ScenarioUtxo } from "./mempool-scenario.js";

const KAS = 100_000_000n;
const LOCK_VALUE = KAS;
const SPEND_FEE = 20_000_000n;
export const ZK_REDEEM = "a6";
export const ZK_LOCK = p2shScript(ZK_REDEEM);

// rusty-kaspa v2.1.0 zk_precompiles/tests/helpers.rs load_groth_fields
export const GROTH16_VK =
  "e2f26dbea299f5223b646cb1fb33eadb059d9407559d7441dfd902e3a79a4d2dabb73dc17fbc13021e2471e0c08bd67d8401f52b73d6d07483794cad4778180e0c06f33bbc4c79a9cadef253a68084d382f17788f885c9afd176f7cb2f036789edf692d95cbdde46ddda5ef7d422436779445c5e66006a42761e1f12efde0018c212f3aeb785e49712e7a9353349aaf1255dfb31b7bf60723a480d9293938e1933033e7fea1f40604eaacf699d4be9aacc577054a0db22d9129a1728ff85a01a1c3af829b62bf4914c0bcf2c81a4bd577190eff5f194ee9bac95faefd53cb0030600000000000000e43bdc655d0f9d730535554d9caa611ddd152c081a06a932a8e1d5dc259aac123f42a188f683d869873ccc4c119442e57b056e03e2fa92f2028c97bc20b9078747c30f85444697fdf436e348711c011115963f855197243e4b39e6cbe236ca8ba7f2042e11f9255afbb6c6e2c3accb88e401f2aac21c097c92b3fbdb99f98a9b0dcd6c075ada6ed0ddfece1d4a2d005f61a7d5df0b75c18a5b2374d64e495fab93d4c4b1200394d5253cce2f25a59b862ee8e4cd43686603faa09d5d0d3c1c8f";
export const GROTH16_PROOF =
  "570253c0c483a1b16460118e63c155f3684e784ae7d97e8fc3f544128b37fe15075eab5ac31150c8a44253d8525971241bbd7227fcefbae2db4ae71675c56a2e0eb9235136b15ab72f16e707832f3d6ae5b0ba7cca53ae17cb52b3201919eb9d908c16297abd90aa7e00267bc21a9a78116e717d4d76edd44e21cca17e3d592d";
export const GROTH16_INPUTS = [
  "a54dc85ac99f851c92d7c96d7318af4100000000000000000000000000000000",
  "dbe7c0194edfcc37eb4d422a998c1f5600000000000000000000000000000000",
  "a95ac0b37bfedcd8136e6c1143086bf500000000000000000000000000000000",
  "d223ffcb21c6ffcb7c8f60392ca49dde00000000000000000000000000000000",
  "c07a65145c3cb48b6101962ea607a4dd93c753bb26975cb47feb00d3666e4404"
];

const le32 = (v: bigint) => {
  let s = "";
  for (let i = 0; i < 32; i++) s += Number((v >> BigInt(8 * i)) & 0xffn).toString(16).padStart(2, "0");
  return s;
};
const setByte = (hex: string, index: number, f: (b: number) => number) =>
  hex.slice(0, index * 2) + f(parseInt(hex.slice(index * 2, index * 2 + 2), 16)).toString(16).padStart(2, "0") + hex.slice(index * 2 + 2);
const splice = (hex: string, index: number, bytes: string) => hex.slice(0, index * 2) + bytes + hex.slice(index * 2 + bytes.length);

const { Fp, Fp2 } = bn254.fields;
/** The smallest x ≥ 1 whose x³ + 3 has no square root in Fq (no G1 point). */
function g1XWithoutPoint(): bigint {
  for (let x = 1n; ; x++) {
    const rhs = Fp.add(Fp.mul(Fp.sqr(x), x), 3n);
    try {
      if (Fp.sqr(Fp.sqrt(rhs)) === rhs) continue;
    } catch {
      // no root
    }
    return x;
  }
}
/** The compressed encoding of the first twist point (x = c0 + 0·u, c0 = 1, 2, …) outside the order-r subgroup. */
function g2OutsideSubgroup(): string {
  const G2 = bn254.G2.ProjectivePoint;
  for (let c0 = 1n; ; c0++) {
    const x = { c0, c1: 0n };
    const rhs = Fp2.add(Fp2.mul(Fp2.sqr(x), x), bn254.G2.CURVE.b);
    let y;
    try {
      y = Fp2.sqrt(rhs);
    } catch {
      continue;
    }
    if (!Fp2.eql(Fp2.sqr(y), rhs)) continue;
    if (G2.fromAffine({ x, y }).isTorsionFree()) continue;
    return le32(c0) + le32(0n); // y sign bit clear: the smaller root
  }
}

/** A minimal push of a script number (OP_0, OP_1NEGATE, OP_1..OP_16, or data). */
function pushNum(n: number): string {
  if (n === 0) return "00";
  if (n === -1) return "4f";
  if (n >= 1 && n <= 16) return (0x50 + n).toString(16);
  const neg = n < 0;
  let m = Math.abs(n);
  const bytes: number[] = [];
  while (m > 0) {
    bytes.push(m & 0xff);
    m >>= 8;
  }
  if (bytes[bytes.length - 1]! & 0x80) bytes.push(0);
  if (neg) bytes[bytes.length - 1]! |= 0x80;
  return pushData(bytes.map((b) => b.toString(16).padStart(2, "0")).join(""));
}

interface ZkStackSpec {
  inputs?: string[];
  count?: number;
  proof?: string;
  vk?: string;
  /** hex of the tag item; undefined pushes nothing at all (an empty stack for the opcode). */
  tag?: string;
  /** Items pushed below everything else. */
  below?: string[];
  /** Push only the first n items of [inputs…, count, proof, vk, tag] counted from the top (tag first). */
  topItems?: number;
}

/** The signature script: the precompile's stack (deepest first) and the redeem script. */
export function zkSignatureScript(s: ZkStackSpec): string {
  const inputs = s.inputs ?? GROTH16_INPUTS;
  const items: string[] = [...(s.below ?? []).map(pushData)];
  const stack = [...[...inputs].reverse().map(pushData), pushNum(s.count ?? inputs.length), pushData(s.proof ?? GROTH16_PROOF), pushData(s.vk ?? GROTH16_VK)];
  if (s.tag !== undefined) stack.push(pushData(s.tag));
  items.push(...(s.topItems !== undefined ? stack.slice(stack.length - s.topItems) : stack));
  return items.join("") + pushData(ZK_REDEEM);
}

/** A spend of one ZK lock to the miner: version 1 with a compute budget, or version 0 with a sig-op count. */
export function zkSpend(utxo: ScenarioUtxo, signatureScript: string, opts: { budget?: number; v0SigOps?: number }): KaspaRpcTransaction {
  const outValue = utxo.amount - SPEND_FEE;
  const cell = (amount: bigint, script: string) => ({ amountSompi: amount, scriptBytes: script.length / 2, covenantId: false });
  const v0 = opts.v0SigOps !== undefined;
  return {
    version: v0 ? 0 : 1,
    inputs: [
      {
        previousOutpoint: { transactionId: utxo.txid, index: utxo.index },
        signatureScript,
        sequence: 0n,
        ...(v0 ? { sigOpCount: opts.v0SigOps } : { sigOpCount: 0, computeBudget: opts.budget ?? 1600 })
      }
    ],
    outputs: [{ amount: outValue, scriptPublicKey: { version: 0, scriptPublicKey: MINER_SCRIPT } }],
    lockTime: 0n,
    subnetworkId: "00".repeat(20),
    gas: 0n,
    payload: "",
    mass: v1StorageMass([cell(utxo.amount, utxo.script)], [cell(outValue, MINER_SCRIPT)])
  } as KaspaRpcTransaction;
}

const R_LE = le32(bn254.fields.Fr.ORDER);
const Q_LE = le32(Fp.ORDER);
/** Offsets in the compressed verifying key: alpha (G1) 0, beta 32, gamma 96, delta 160 (G2), count 224, gamma_abc 232. */
const VK_COUNT = 224;

/** The vectors: tag, the precompile's stack and the transaction's units. */
export function zkVectors(): Array<{ tag: string; script: string; budget?: number; v0SigOps?: number }> {
  const P = GROTH16_PROOF;
  const noRootX = le32(g1XWithoutPoint());
  const badG2 = g2OutsideSubgroup();
  const s = (spec: ZkStackSpec) => zkSignatureScript({ tag: "20", ...spec });
  return [
    { tag: "OK", script: s({}), budget: 1600 },
    { tag: "OK_BUDGET_EDGE", script: s({}), budget: 1550 },
    { tag: "BUDGET_EDGE_LOW", script: s({}), budget: 1549 },
    { tag: "BUDGET_TAG", script: s({}), budget: 1399 },
    { tag: "V0_SIGOPS", script: s({}), v0SigOps: 160 },
    { tag: "V0_SIGOPS_LOW", script: s({}), v0SigOps: 154 },
    { tag: "EXTRA_ITEM", script: s({ below: ["01"] }), budget: 1600 },
    { tag: "TAG_UNKNOWN", script: s({ tag: "22" }), budget: 1600 },
    { tag: "TAG_EMPTY", script: s({ tag: "" }), budget: 1600 },
    { tag: "TAG_TWO_BYTES", script: s({ tag: "2000" }), budget: 1600 },
    { tag: "TAG_NONE", script: zkSignatureScript({ topItems: 0 }), budget: 1600 },
    { tag: "R0_BUDGET", script: s({ tag: "21" }), budget: 2000 },
    { tag: "STACK_SHORT", script: s({ topItems: 2 }), budget: 1600 },
    { tag: "COUNT_NEG", script: s({ count: -1 }), budget: 1600 },
    { tag: "COUNT_OVER", script: s({ count: 7 }), budget: 1600 },
    { tag: "ARITY", script: s({ inputs: GROTH16_INPUTS.slice(1) }), budget: 1600 },
    { tag: "FR_LEN", script: s({ inputs: [GROTH16_INPUTS[0]!.slice(2), ...GROTH16_INPUTS.slice(1)] }), budget: 1600 },
    { tag: "FR_RANGE", script: s({ inputs: [R_LE, ...GROTH16_INPUTS.slice(1)] }), budget: 1600 },
    { tag: "INPUT_WRONG", script: s({ inputs: [setByte(GROTH16_INPUTS[0]!, 0, (b) => b ^ 1), ...GROTH16_INPUTS.slice(1)] }), budget: 1600 },
    { tag: "PROOF_A_FLIP", script: s({ proof: setByte(P, 5, (b) => b ^ 1) }), budget: 1600 },
    { tag: "PROOF_B_NEG", script: s({ proof: setByte(P, 95, (b) => b ^ 0x80) }), budget: 1600 },
    { tag: "PROOF_A_FLAGS", script: s({ proof: setByte(P, 31, (b) => b | 0xc0) }), budget: 1600 },
    { tag: "PROOF_A_X_Q", script: s({ proof: splice(P, 0, Q_LE) }), budget: 1600 },
    { tag: "PROOF_A_NO_ROOT", script: s({ proof: splice(P, 0, noRootX) }), budget: 1600 },
    { tag: "PROOF_A_INFINITY", script: s({ proof: splice(P, 0, le32(0n).slice(0, 62) + "40") }), budget: 1600 },
    { tag: "PROOF_A_INFINITY_X", script: s({ proof: splice(P, 0, le32(1n).slice(0, 62) + "40") }), budget: 1600 },
    { tag: "PROOF_B_SUBGROUP", script: s({ proof: splice(P, 32, badG2) }), budget: 1600 },
    { tag: "PROOF_C0_RANGE", script: s({ proof: splice(P, 32, Q_LE) }), budget: 1600 },
    { tag: "PROOF_TRAILING", script: s({ proof: P + "cd" }), budget: 1600 },
    { tag: "PROOF_SHORT", script: s({ proof: P.slice(0, 200) }), budget: 1600 },
    { tag: "VK_TRAILING", script: s({ vk: GROTH16_VK + "ab" }), budget: 1600 },
    { tag: "VK_SHORT", script: s({ vk: GROTH16_VK.slice(0, (VK_COUNT + 4) * 2) }), budget: 1600 },
    { tag: "VK_EMPTY_GAMMA", script: s({ vk: splice(GROTH16_VK, VK_COUNT, "0000000000000000") }), budget: 1600 },
    { tag: "VK_BETA_SUBGROUP", script: s({ vk: splice(GROTH16_VK, 32, badG2) }), budget: 1600 }
  ];
}

/** Runs the scenario on `target`; returns the log (ids replaced by labels). */
export async function runZkScenario(target: MempoolTarget): Promise<unknown[]> {
  const ids: Record<string, string> = {};
  const log: unknown[] = [];
  const norm = (x: string) => {
    let out = x;
    for (const [label, id] of Object.entries(ids)) out = out.split(id).join(`<${label}>`);
    return out;
  };
  const submit = async (tag: string, tx: KaspaRpcTransaction) => {
    const id = computeTransactionId(tx);
    ids[tag] = id;
    let rec: Record<string, unknown>;
    try {
      rec = { tag, ok: true, id: norm((await target.submit(tx, false)).toLowerCase()) };
    } catch (e: any) {
      rec = { tag, ok: false, error: norm(String(e?.message ?? e)) };
    }
    log.push(rec);
    return { id, ok: rec.ok as boolean };
  };

  await target.mine(1010);
  const daa = await target.daa();
  const mature = (await target.utxos())
    .filter((u) => u.isCoinbase && u.blockDaaScore + 1000n <= daa)
    .sort((a, b) => (a.blockDaaScore < b.blockDaaScore ? -1 : a.blockDaaScore > b.blockDaaScore ? 1 : a.txid < b.txid ? -1 : 1));
  const C0 = mature[0]!;
  const vectors = zkVectors();
  const locks = vectors.map(() => ({ value: LOCK_VALUE, script: ZK_LOCK }));
  const total = locks.reduce((acc, o) => acc + o.value, 0n);
  const fund = await submit("FUND", buildScenarioTx({ inputs: [{ utxo: C0 }], outputs: [...locks, { value: C0.amount - total - 10_000_000n, script: MINER_SCRIPT }] }));
  if (!fund.ok) throw new Error(`funding transaction refused: ${JSON.stringify(log[log.length - 1])}`);
  await target.mine(2);

  const accepted: string[] = [];
  for (let i = 0; i < vectors.length; i++) {
    const v = vectors[i]!;
    const utxo: ScenarioUtxo = { txid: fund.id, index: i, amount: LOCK_VALUE, script: ZK_LOCK, blockDaaScore: 0n, isCoinbase: false };
    const r = await submit(v.tag, zkSpend(utxo, v.script, v));
    if (r.ok) accepted.push(v.tag);
  }
  const sortIds = (list: string[][]) => list.map((ins) => ins.map(norm)).sort((a, b) => (a.join() < b.join() ? -1 : 1));
  log.push({ tag: "TEMPLATE", inputs: sortIds(await target.template()) });
  log.push({ tag: "ENTRIES", ids: (await target.entries()).map((e) => norm(e.id)).sort() });
  await target.mine(2);
  log.push({ tag: "ENTRIES_AFTER", ids: (await target.entries()).map((e) => norm(e.id)).sort() });
  const utxoTxids = new Set((await target.utxos()).map((u) => u.txid.toLowerCase()));
  log.push({ tag: "PAID", accepted, paid: accepted.filter((t) => utxoTxids.has(ids[t]!.toLowerCase())) });
  return log;
}
