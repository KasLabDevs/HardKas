/*
 * The mempool scenario of the mempool-rules suites (mempool-rules-node-fixture.test.ts, hermetic, against the recorded
 * log of rusty-kaspad v2.1.0; mempool-rules.simnet.test.ts, live, against an isolated node started with --unsaferpc).
 * One sequence of operations runs on a target (the node over RPC, or the simulator in process); each operation is
 * logged with ids replaced by labels, so two targets' logs compare as plain JSON:
 *  - submissions: accepted, or the node's exact rejection text (`Rejected transaction <id>: <rule>`): duplicate, double
 *    spend, replace by fee (accepted, equal and lower feerate, no double spend, two double spends, orphan), orphans
 *    (disallowed, duplicate, double spend, unorphaning, full pool of 500), standardness (output class and version, 16
 *    P2SH sig ops, minimum relay fee), storage mass (a 599-sompi output), immature coinbase, spend too high, sequence lock,
 *    lock time, duplicate inputs, bad and empty signatures, already accepted transactions;
 *  - mempool entries (sorted: the node's order is its hash map's), fee estimates and their verbose form (exact floats),
 *    block template candidates (by their inputs).
 * Transactions are signed by the simulator's own signer; transaction ids do not cover signature scripts, so the logs do
 * not depend on the signature bytes.
 */
import { v1StorageMass } from "@hardkas/tx-builder";
import { createKaspaSimulator, computeTransactionId, signInputForAccount, encodeKaspaAddress, type KaspaRpcTransaction } from "../../src/index.js";
import { KEYS, pushData, p2pkScript, p2shScript } from "./consensus-vectors.js";

const KAS = 100_000_000n;
const V = 3n * KAS;

export interface ScenarioUtxo {
  txid: string;
  index: number;
  amount: bigint;
  script: string;
  blockDaaScore: bigint;
  isCoinbase: boolean;
}
interface InSpec {
  utxo: ScenarioUtxo;
  redeem?: string;
  sequence?: bigint;
  sigOpCount?: number;
}
interface OutSpec {
  value: bigint;
  script: string;
  version?: number;
}
interface TxSpec {
  inputs: InSpec[];
  outputs: OutSpec[];
  lockTime?: bigint;
  payload?: string;
}

/** One side of the comparison. Errors are thrown with the node's text, transport prefixes removed. */
export interface MempoolTarget {
  readonly name: string;
  submit(tx: KaspaRpcTransaction, allowOrphan: boolean): Promise<string>;
  replace(tx: KaspaRpcTransaction): Promise<{ id: string; replaced: string }>;
  entries(): Promise<Array<{ id: string; fee: string; isOrphan: boolean }>>;
  fee(): Promise<unknown>;
  feeX(): Promise<unknown>;
  /** The template's non-coinbase transactions, as lists of "txid:index" inputs. */
  template(): Promise<string[][]>;
  mine(n: number): Promise<void>;
  /** The UTXOs of the scenario's miner address. */
  utxos(): Promise<ScenarioUtxo[]>;
  daa(): Promise<bigint>;
  close(): Promise<void>;
}

export const MINER_SCRIPT = p2pkScript(KEYS.miner.xonly);
export const minerAddress = () => encodeKaspaAddress("kaspasim", 0, Buffer.from(KEYS.miner.xonly, "hex"));
const minerSigner = { name: "miner", address: "", publicKey: KEYS.miner.xonly, privateKey: KEYS.miner.priv, scriptPublicKey: MINER_SCRIPT };

/** Replaces an input's signature script (the RPC transaction type is read-only). */
const setSignatureScript = (tx: KaspaRpcTransaction, n: number, script: string) => {
  (tx.inputs[n] as { signatureScript: string }).signatureScript = script;
};

/** The transaction of a spec, signed (P2PK miner inputs) or with its redeem script pushed (P2SH inputs). */
export function buildScenarioTx(spec: TxSpec): KaspaRpcTransaction {
  const cell = (amount: bigint, script: string) => ({ amountSompi: amount, scriptBytes: script.length / 2, covenantId: false });
  let mass = 0n;
  try {
    mass = v1StorageMass(spec.inputs.map((i) => cell(i.utxo.amount, i.utxo.script)), spec.outputs.map((o) => cell(o.value, o.script))) ?? 0n;
  } catch {
    mass = 0n;
  }
  const tx: KaspaRpcTransaction = {
    version: 0,
    inputs: spec.inputs.map((i) => ({
      previousOutpoint: { transactionId: i.utxo.txid, index: i.utxo.index },
      signatureScript: "",
      sequence: i.sequence ?? 0n,
      sigOpCount: i.sigOpCount ?? 1
    })),
    outputs: spec.outputs.map((o) => ({ amount: o.value, scriptPublicKey: { version: o.version ?? 0, scriptPublicKey: o.script } })),
    lockTime: spec.lockTime ?? 0n,
    subnetworkId: "00".repeat(20),
    gas: 0n,
    payload: spec.payload ?? "",
    mass
  };
  spec.inputs.forEach((i, n) => {
    if (i.redeem !== undefined) setSignatureScript(tx, n, pushData(i.redeem));
    else if (i.utxo.script === MINER_SCRIPT) {
      signInputForAccount(minerSigner, tx, n, { amount: i.utxo.amount, scriptPublicKey: { version: 0, script: i.utxo.script } });
    }
  });
  return tx;
}

/** The simulator as a target: an in-process node, `--unsaferpc` or not, with a fixed clock. */
export function simMempoolTarget(unsafeRpc: boolean): MempoolTarget {
  let clock = 1_700_000_000_000;
  const sim = createKaspaSimulator({ networkId: "simnet", automine: false, unsafeRpc, clock: () => (clock += 100) });
  const rpc: any = sim.rpc;
  const inputsOf = (t: KaspaRpcTransaction) => t.inputs.map((i) => `${i.previousOutpoint.transactionId.toLowerCase()}:${i.previousOutpoint.index}`);
  return {
    name: "simulator",
    async submit(tx, allowOrphan) {
      return String((await rpc.submitTransaction({ transaction: tx, allowOrphan })).transactionId);
    },
    async replace(tx) {
      const r = await rpc.submitTransactionReplacement({ transaction: tx });
      return { id: String(r.transactionId), replaced: computeTransactionId(r.replacedTransaction) };
    },
    async entries() {
      const r = await rpc.getMempoolEntries({ includeOrphanPool: true, filterTransactionPool: false });
      return r.mempoolEntries.map((e: any) => ({ id: computeTransactionId(e.transaction), fee: String(e.fee), isOrphan: Boolean(e.is_orphan) }));
    },
    async fee() {
      return (await rpc.getFeeEstimate()).estimate;
    },
    async feeX() {
      return await rpc.getFeeEstimateExperimental({ verbose: true });
    },
    async template() {
      return (await rpc.getBlockTemplate()).block.transactions.map(inputsOf);
    },
    async mine(n) {
      sim.mine(n, minerAddress(), MINER_SCRIPT);
    },
    async utxos() {
      return (await rpc.getUtxosByAddress(minerAddress())).map((u: any) => ({
        txid: String(u.outpoint.transactionId),
        index: Number(u.outpoint.index),
        amount: BigInt(u.amountSompi),
        script: String(u.scriptPublicKey).replace(/^0000/, ""),
        blockDaaScore: BigInt(u.blockDaaScore),
        isCoinbase: Boolean(u.isCoinbase)
      }));
    },
    async daa() {
      return BigInt((await rpc.getVirtualDaaScore()).virtualDaaScore);
    },
    close: async () => sim.close()
  };
}

/** Plain JSON for the log: bigints as strings. */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * Runs the scenario on `target` (an --unsaferpc node) and, for the last vector, on a fresh target without unsafe RPC.
 * Returns the log.
 */
export async function runMempoolScenario(target: MempoolTarget, safeTarget: () => Promise<MempoolTarget>): Promise<unknown[]> {
  const ids: Record<string, string> = {};
  const log: unknown[] = [];
  const norm = (s: string) => {
    let out = s;
    for (const [label, id] of Object.entries(ids)) out = out.split(id).join(`<${label}>`);
    return out;
  };
  const submit = async (t: MempoolTarget, tag: string, spec: TxSpec, opts: { replace?: boolean; allowOrphan?: boolean; mutate?: (tx: KaspaRpcTransaction) => void } = {}) => {
    const tx = buildScenarioTx(spec);
    opts.mutate?.(tx);
    const id = computeTransactionId(tx);
    ids[tag] = id;
    let rec: Record<string, unknown>;
    try {
      if (opts.replace) {
        const r = await t.replace(tx);
        rec = { tag, op: "replace", ok: true, id: norm(r.id.toLowerCase()), replaced: norm(r.replaced.toLowerCase()) };
      } else {
        rec = { tag, op: "submit", ok: true, id: norm((await t.submit(tx, opts.allowOrphan ?? false)).toLowerCase()) };
      }
    } catch (e: any) {
      rec = { tag, op: opts.replace ? "replace" : "submit", ok: false, error: norm(String(e?.message ?? e)) };
    }
    log.push(rec);
    return { id, ok: rec.ok as boolean };
  };
  const entries = async (tag: string) => {
    const list = (await target.entries()).map((x) => ({ ...x, id: norm(x.id) })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    log.push({ tag, op: "entries", list });
  };
  const fee = async (tag: string) => log.push({ tag, op: "fee", v: plain(await target.fee()) });
  const feeX = async (tag: string) => log.push({ tag, op: "feeX", v: plain(await target.feeX()) });
  const template = async (tag: string) => log.push({ tag, op: "template", inputs: (await target.template()).map((ins) => ins.map(norm)) });

  // 1010 blocks: about ten mature coinbases at coinbase maturity 1000
  await target.mine(1010);
  const daa = await target.daa();
  const all = await target.utxos();
  const byDaa = (a: ScenarioUtxo, b: ScenarioUtxo) => (a.blockDaaScore < b.blockDaaScore ? -1 : a.blockDaaScore > b.blockDaaScore ? 1 : a.txid < b.txid ? -1 : 1);
  const mature = all.filter((u) => u.isCoinbase && u.blockDaaScore + 1000n <= daa).sort(byDaa);
  const immature = all.filter((u) => u.isCoinbase && u.blockDaaScore + 1000n > daa + 5n).sort(byDaa)[0]!;
  const C0 = mature[0]!;
  ids["C0"] = C0.txid;
  ids["IMM"] = immature.txid;
  log.push({ tag: "setup", op: "setup", daa: String(daa), mature: mature.length, c0: { amount: String(C0.amount), daa: String(C0.blockDaaScore) }, imm: String(immature.blockDaaScore) });

  const redeem16 = Array.from({ length: 16 }, () => `0020${KEYS.attacker.xonly}ac75`).join("") + "51";
  const fundOuts = [
    ...Array.from({ length: 14 }, () => ({ value: V, script: MINER_SCRIPT })),
    { value: V, script: p2shScript(redeem16) },
    { value: V, script: p2shScript("51") }
  ];
  const fundTotal = fundOuts.reduce((s, o) => s + o.value, 0n);
  const fund = await submit(target, "FUND", { inputs: [{ utxo: C0 }], outputs: [...fundOuts, { value: C0.amount - fundTotal - 10_000_000n, script: MINER_SCRIPT }] });
  if (!fund.ok) throw new Error(`funding transaction refused: ${JSON.stringify(log[log.length - 1])}`);
  await target.mine(2);
  const U: ScenarioUtxo[] = fundOuts.map((o, i) => ({ txid: fund.id, index: i, amount: o.value, script: o.script, blockDaaScore: 0n, isCoinbase: false }));
  const P2SH16 = U[14]!;
  const P2SHT = U[15]!;
  const other = p2pkScript(KEYS.recipient.xonly);
  const pay = (u: ScenarioUtxo, f: bigint, script = MINER_SCRIPT): TxSpec => ({ inputs: [{ utxo: u }], outputs: [{ value: u.amount - f, script }] });
  const fake = (n: number): ScenarioUtxo => ({ txid: n.toString(16).padStart(64, "f"), index: 0, amount: V, script: MINER_SCRIPT, blockDaaScore: 0n, isCoinbase: false });

  await entries("E0");
  await fee("FEE0");
  await feeX("FEEX0");

  await submit(target, "A", pay(U[0]!, 3_000_000n));
  await submit(target, "A_dup", pay(U[0]!, 3_000_000n));
  await submit(target, "B_submit", pay(U[0]!, 4_000_000n));
  await submit(target, "B", pay(U[0]!, 4_000_000n), { replace: true });
  await submit(target, "C_eq", pay(U[0]!, 4_000_000n, other), { replace: true });
  await submit(target, "C_low", pay(U[0]!, 3_500_000n, other), { replace: true });
  await submit(target, "D_nods", pay(U[1]!, 4_000_000n), { replace: true });
  await submit(target, "E1", pay(U[2]!, 3_000_000n));
  await submit(target, "E2", pay(U[3]!, 3_000_000n));
  await submit(target, "F_two", { inputs: [{ utxo: U[2]! }, { utxo: U[3]! }], outputs: [{ value: 2n * V - 50_000_000n, script: MINER_SCRIPT }] }, { replace: true });
  await submit(target, "G_missing_rbf", pay(fake(1), 3_000_000n), { replace: true });
  await submit(target, "H_missing", pay(fake(2), 3_000_000n));
  await submit(target, "NS_out", pay(U[4]!, 3_000_000n, "51"));
  await submit(target, "SPKV1", { inputs: [{ utxo: U[4]! }], outputs: [{ value: U[4]!.amount - 3_000_000n, script: MINER_SCRIPT, version: 1 }] });
  await submit(target, "SIG16", { inputs: [{ utxo: P2SH16, redeem: redeem16, sigOpCount: 16 }], outputs: [{ value: P2SH16.amount - 30_000_000n, script: MINER_SCRIPT }] });
  await submit(target, "P2SH_TRUE", { inputs: [{ utxo: P2SHT, redeem: "51" }], outputs: [{ value: P2SHT.amount - 3_000_000n, script: MINER_SCRIPT }] });
  await submit(target, "DUST599", { inputs: [{ utxo: U[4]! }], outputs: [{ value: 599n, script: MINER_SCRIPT }, { value: U[4]!.amount - 599n - 3_000_000n, script: MINER_SCRIPT }] });
  await submit(target, "LOWFEE", pay(U[5]!, 100n));
  await submit(target, "ZEROFEE", pay(U[5]!, 0n));
  await submit(target, "IMMATURE", pay(immature, 3_000_000n));
  await submit(target, "SPEND_TOO_HIGH", { inputs: [{ utxo: U[5]! }], outputs: [{ value: U[5]!.amount + 1n, script: MINER_SCRIPT }] });
  await submit(target, "SEQLOCK", { inputs: [{ utxo: U[5]!, sequence: 1000n }], outputs: [{ value: U[5]!.amount - 3_000_000n, script: MINER_SCRIPT }] });
  await submit(target, "NOTFINAL", { inputs: [{ utxo: U[5]! }], outputs: [{ value: U[5]!.amount - 3_000_000n, script: MINER_SCRIPT }], lockTime: 1_000_000n });
  await submit(target, "DUP_INPUTS", { inputs: [{ utxo: U[5]! }, { utxo: U[5]! }], outputs: [{ value: U[5]!.amount - 3_000_000n, script: MINER_SCRIPT }] });
  await submit(target, "BADSIG", pay(U[5]!, 3_000_000n), {
    mutate: (tx) => {
      const sig = tx.inputs[0]!.signatureScript;
      setSignatureScript(tx, 0, sig.slice(0, 10) + (sig[10] === "0" ? "1" : "0") + sig.slice(11));
    }
  });
  await submit(target, "EMPTYSIG", pay(U[5]!, 3_000_000n), { mutate: (tx) => setSignatureScript(tx, 0, "") });
  await submit(target, "SIGOP2", { inputs: [{ utxo: U[5]!, sigOpCount: 2 }], outputs: [{ value: U[5]!.amount - 3_000_000n, script: MINER_SCRIPT }] });
  // mempool limits in isolation are the block's (check_transaction_limits.rs): compute 500 000, transient 1 000 000; a
  // compute mass of about 150 000 is accepted (no 100 000 standard bound: that one is kaspa-wasm's wallet generator's)
  const payloadTx = (bytes: number, f: bigint): TxSpec => ({ ...pay(U[13]!, f), payload: "ab".repeat(bytes) });
  await submit(target, "MASS_COMPUTE", payloadTx(510_000, 60_000_000n));
  await submit(target, "MASS_TRANSIENT", payloadTx(260_000, 30_000_000n));
  // the fee floor of a large transaction is its normalized transient mass (4 grams per byte, scaled by 1/2)
  await submit(target, "MASS_150K_LOWFEE", payloadTx(150_000, 20_000_000n));
  await submit(target, "MASS_150K", payloadTx(150_000, 31_000_000n));
  await submit(target, "E1_child", { inputs: [{ utxo: { txid: ids["E1"]!, index: 0, amount: V - 3_000_000n, script: MINER_SCRIPT, blockDaaScore: 0n, isCoinbase: false } }], outputs: [{ value: V - 6_000_000n, script: MINER_SCRIPT }] });
  await entries("E1");
  await submit(target, "E1_repl", pay(U[2]!, 5_000_000n, other), { replace: true });
  await entries("E2");
  await submit(target, "DS_plus_missing", { inputs: [{ utxo: U[3]! }, { utxo: fake(3) }], outputs: [{ value: V, script: MINER_SCRIPT }] });
  await submit(target, "RBF_orphan", { inputs: [{ utxo: U[3]! }, { utxo: fake(4) }], outputs: [{ value: V, script: MINER_SCRIPT }] }, { replace: true });

  await submit(target, "V6", pay(U[6]!, 2_000_000n));
  await submit(target, "V7", pay(U[7]!, 9_000_000n));
  await submit(target, "V8", pay(U[8]!, 30_000_000n));
  await submit(target, "V10", { inputs: [{ utxo: U[10]! }], outputs: [{ value: KAS, script: MINER_SCRIPT }, { value: U[10]!.amount - KAS - 5_000_000n, script: other }] });
  await submit(target, "V11", { inputs: [{ utxo: U[11]! }, { utxo: U[12]! }], outputs: [{ value: 2n * V - 7_000_000n, script: MINER_SCRIPT }] });
  await fee("FEE1");
  await feeX("FEEX1");
  await template("TPL1");
  await entries("E3");

  const P: TxSpec = { inputs: [{ utxo: U[9]! }], outputs: [{ value: V - 3_000_000n, script: MINER_SCRIPT }] };
  ids["P"] = computeTransactionId(buildScenarioTx(P));
  const pOut: ScenarioUtxo = { txid: ids["P"]!, index: 0, amount: V - 3_000_000n, script: MINER_SCRIPT, blockDaaScore: 0n, isCoinbase: false };
  await submit(target, "Q", pay(pOut, 3_000_000n), { allowOrphan: true });
  await submit(target, "Q_dup", pay(pOut, 3_000_000n), { allowOrphan: true });
  await submit(target, "Q2", pay(pOut, 4_000_000n, other), { allowOrphan: true });
  await entries("O1");
  await fee("FEE2");
  await submit(target, "P", P);
  await entries("O2");
  await template("TPL2");
  await submit(target, "R", pay(fake(5), 3_000_000n), { allowOrphan: true });
  await target.mine(1);
  await entries("O3a");
  await template("TPL3");
  await target.mine(2);
  await entries("O3");
  await submit(target, "A_after_mined", pay(U[0]!, 4_000_000n));
  await submit(target, "P_after_mined", P);
  await fee("FEE3");
  await feeX("FEEX3");
  // R is one orphan: 499 more fill the pool (500), then one more is refused
  for (let i = 0; i < 499; i++) {
    try {
      await target.submit(buildScenarioTx(pay(fake(1000 + i), 3_000_000n)), true);
    } catch (e: any) {
      log.push({ tag: "fill", op: "fill-failed", i, error: norm(String(e?.message ?? e)) });
      break;
    }
  }
  await submit(target, "ORPHAN_FULL", pay(fake(9999), 3_000_000n), { allowOrphan: true });

  const safe = await safeTarget();
  try {
    await submit(safe, "SAFE_orphan", pay(fake(6), 3_000_000n), { allowOrphan: true });
  } finally {
    await safe.close();
  }
  return log;
}
