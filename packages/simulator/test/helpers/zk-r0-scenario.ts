/*
 * The OpZkPrecompile tag 0x21 scenario (RISC Zero succinct receipts): zk-r0-node-fixture.test.ts (hermetic, against
 * the recorded log of rusty-kaspad v2.1.0) and zk-r0.simnet.test.ts (live). Coins are locked in P2SH outputs whose
 * redeem script is the opcode alone (`a6`, as in zk-scenario.ts); each spend pushes the eight items in the order
 * rusty-kaspa's R0Fields::script pushes them (claim, control index, control inclusion proof digests, seal, journal,
 * image id, control id, hash function id), then the tag. The receipt is rusty-kaspa v2.1.0's own test vector
 * (crypto/txscript/src/zk_precompiles/tests/data, copied to test/fixtures/risc0-succinct). Vectors: valid spends
 * (version 1 and version 0 at the exact script-unit boundary), the metering failures, the stack, every
 * parse error, the bindings (claim, image id, journal, control id, control index, control proof) and corrupted seals.
 * Each submission is logged with the node's exact verdict and text; then the template, mined blocks and payouts.
 */
import fs from "node:fs";
import path from "node:path";
import { computeTransactionId, type KaspaRpcTransaction } from "../../src/index.js";
import { buildScenarioTx, MINER_SCRIPT, type MempoolTarget, type ScenarioUtxo } from "./mempool-scenario.js";
import { v1StorageMass } from "@hardkas/tx-builder";
import { ZK_LOCK, ZK_REDEEM } from "./zk-scenario.js";

const KAS = 100_000_000n;
const LOCK_VALUE = KAS;
/** A receipt spend is ~223 kB: its compute mass (~480 000) needs a fee of ~0.48 KAS at the minimum relay fee. */
const SPEND_FEE = 60_000_000n;

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "fixtures", "risc0-succinct");
const load = (name: string) => fs.readFileSync(path.join(FIXTURES, `succinct.${name}.hex`), "utf8").trim().toLowerCase();

export interface R0Fields {
  claim: string;
  controlIndex: string;
  controlDigests: string;
  seal: string;
  journal: string;
  imageId: string;
  controlId: string;
  hashfn: string;
}

export function r0Fixture(): R0Fields {
  return {
    claim: load("claim"),
    controlIndex: load("control_index"),
    controlDigests: load("control_digests"),
    seal: load("seal"),
    journal: load("journal"),
    imageId: load("image"),
    controlId: load("control_id"),
    hashfn: load("hashfn")
  };
}

/** A data push with the smallest opcode (OP_DATA_n, PUSHDATA1/2/4). */
export function push(hex: string): string {
  const n = hex.length / 2;
  const le = (v: number, bytes: number) => {
    let s = "";
    for (let i = 0; i < bytes; i++) s += ((v >>> (8 * i)) & 0xff).toString(16).padStart(2, "0");
    return s;
  };
  if (n === 0) return "00";
  if (n <= 75) return le(n, 1) + hex;
  if (n <= 0xff) return "4c" + le(n, 1) + hex;
  if (n <= 0xffff) return "4d" + le(n, 2) + hex;
  return "4e" + le(n, 4) + hex;
}

const ORDER: Array<keyof R0Fields> = ["claim", "controlIndex", "controlDigests", "seal", "journal", "imageId", "controlId", "hashfn"];

/** The signature script: [belowâ€¦], the eight items (or the top `topItems` of them), the tag, the redeem script. */
export function r0SignatureScript(f: R0Fields, opts: { tag?: string; below?: string[]; topItems?: number } = {}): string {
  const items = ORDER.map((k) => f[k]);
  const used = opts.topItems !== undefined ? items.slice(items.length - opts.topItems) : items;
  return [...(opts.below ?? []), ...used, opts.tag ?? "21"].map(push).join("") + push(ZK_REDEEM);
}

const flip = (hex: string, index: number, mask = 1) =>
  hex.slice(0, index * 2) + (parseInt(hex.slice(index * 2, index * 2 + 2), 16) ^ mask).toString(16).padStart(2, "0") + hex.slice(index * 2 + 2);
const wordLe = (v: number) => [0, 8, 16, 24].map((s) => ((v >>> s) & 0xff).toString(16).padStart(2, "0")).join("");
const setWord = (hex: string, index: number, v: number) => hex.slice(0, index * 8) + wordLe(v) + hex.slice(index * 8 + 8);
/** BabyBear modulus (risc0_zkp::field::baby_bear::P). */
const BABY_BEAR_P = 0x78000001;

/**
 * The vectors. Script units: the tag costs 25 000 000; the budgets were set from the node's own
 * "used=â€¦, limit=â€¦" texts (see the recorded log).
 */
export function r0Vectors(): Array<{ tag: string; script: string; budget?: number; v0SigOps?: number }> {
  const F = r0Fixture();
  const s = (mut: (f: R0Fields) => void = () => {}, opts: { tag?: string; below?: string[]; topItems?: number } = {}) => {
    const f = { ...F };
    mut(f);
    return r0SignatureScript(f, opts);
  };
  const ok = 2600;
  return [
    { tag: "OK", script: s(), budget: ok },
    { tag: "OK_BUDGET_EDGE", script: s(), budget: R0_EDGE_BUDGET },
    { tag: "BUDGET_EDGE_LOW", script: s(), budget: R0_EDGE_BUDGET - 1 },
    { tag: "V0_SIGOPS_EDGE", script: s(), v0SigOps: 250 },
    { tag: "V0_SIGOPS_LOW", script: s(), v0SigOps: 249 },
    { tag: "EXTRA_ITEM", script: s(undefined, { below: ["01"] }), budget: ok },
    { tag: "STACK_SHORT", script: s(undefined, { topItems: 7 }), budget: ok },
    { tag: "CLAIM_LEN", script: s((f) => (f.claim = f.claim.slice(0, -2))), budget: ok },
    { tag: "JOURNAL_LEN", script: s((f) => (f.journal = f.journal.slice(0, -2))), budget: ok },
    { tag: "IMAGE_LEN", script: s((f) => (f.imageId = f.imageId.slice(0, -2))), budget: ok },
    { tag: "CONTROL_ID_LEN", script: s((f) => (f.controlId = f.controlId.slice(0, -2))), budget: ok },
    { tag: "HASHFN_EMPTY", script: s((f) => (f.hashfn = "")), budget: ok },
    { tag: "HASHFN_LONG", script: s((f) => (f.hashfn = f.hashfn + "00")), budget: ok },
    { tag: "HASHFN_UNKNOWN", script: s((f) => (f.hashfn = "03")), budget: ok },
    { tag: "HASHFN_BLAKE2B", script: s((f) => (f.hashfn = "00")), budget: ok },
    { tag: "HASHFN_SHA256", script: s((f) => (f.hashfn = "02")), budget: ok },
    { tag: "SEAL_UNALIGNED", script: s((f) => (f.seal = f.seal + "00")), budget: ok },
    { tag: "CONTROL_INDEX_LEN", script: s((f) => (f.controlIndex = f.controlIndex.slice(0, -2))), budget: ok },
    { tag: "CONTROL_DIGESTS_LEN", script: s((f) => (f.controlDigests = f.controlDigests + "00")), budget: ok },
    { tag: "CONTROL_PROOF_LONG", script: s((f) => (f.controlDigests = f.controlDigests + "00".repeat(32))), budget: ok },
    { tag: "CLAIM_WRONG", script: s((f) => (f.claim = flip(f.claim, 0))), budget: ok },
    { tag: "IMAGE_WRONG", script: s((f) => (f.imageId = flip(f.imageId, 0))), budget: ok },
    { tag: "JOURNAL_WRONG", script: s((f) => (f.journal = flip(f.journal, 0))), budget: ok },
    { tag: "CONTROL_ID_WRONG", script: s((f) => (f.controlId = flip(f.controlId, 0))), budget: ok },
    { tag: "CONTROL_INDEX_WRONG", script: s((f) => (f.controlIndex = flip(f.controlIndex, 0))), budget: ok },
    { tag: "CONTROL_PROOF_SHORT", script: s((f) => (f.controlDigests = f.controlDigests.slice(0, -64))), budget: ok },
    { tag: "SEAL_EMPTY", script: s((f) => (f.seal = "")), budget: ok },
    { tag: "SEAL_HALF", script: s((f) => (f.seal = f.seal.slice(0, Math.floor(f.seal.length / 16) * 8))), budget: ok },
    { tag: "SEAL_TRAILING_WORD", script: s((f) => (f.seal = f.seal + "00000000")), budget: ok },
    { tag: "SEAL_OUTPUT_AT_MODULUS", script: s((f) => (f.seal = setWord(f.seal, 0, BABY_BEAR_P))), budget: ok },
    { tag: "SEAL_CORRUPT_MIDDLE", script: s((f) => (f.seal = flip(f.seal, Math.floor(f.seal.length / 4) & ~3))), budget: ok },
    { tag: "SEAL_CORRUPT_LAST", script: s((f) => (f.seal = flip(f.seal, f.seal.length / 2 - 4))), budget: ok }
  ];
}

/**
 * The smallest compute budget the valid receipt passes with: it uses 25 000 035 script units (the tag and the opcodes),
 * a budget b commits b·10 000 + 9 999. Version 0: 250 sig ops commit 25 009 999 (V0_SIGOPS_EDGE), 249 do not.
 */
export const R0_EDGE_BUDGET = 2500;

/** A spend of one ZK lock to the miner (zk-scenario.ts zkSpend with a larger fee). */
function r0Spend(utxo: ScenarioUtxo, signatureScript: string, opts: { budget?: number; v0SigOps?: number }): KaspaRpcTransaction {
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
        ...(v0 ? { sigOpCount: opts.v0SigOps } : { sigOpCount: 0, computeBudget: opts.budget })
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

/** Runs the scenario on `target`; returns the log (ids replaced by labels). */
export async function runZkR0Scenario(target: MempoolTarget): Promise<unknown[]> {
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
  const vectors = r0Vectors();
  const locks = vectors.map(() => ({ value: LOCK_VALUE, script: ZK_LOCK }));
  const total = locks.reduce((acc, o) => acc + o.value, 0n);
  const fund = await submit("FUND", buildScenarioTx({ inputs: [{ utxo: C0 }], outputs: [...locks, { value: C0.amount - total - 10_000_000n, script: MINER_SCRIPT }] }));
  if (!fund.ok) throw new Error(`funding transaction refused: ${JSON.stringify(log[log.length - 1])}`);
  await target.mine(2);

  const accepted: string[] = [];
  for (let i = 0; i < vectors.length; i++) {
    const v = vectors[i]!;
    const utxo: ScenarioUtxo = { txid: fund.id, index: i, amount: LOCK_VALUE, script: ZK_LOCK, blockDaaScore: 0n, isCoinbase: false };
    const r = await submit(v.tag, r0Spend(utxo, v.script, v));
    if (r.ok) accepted.push(v.tag);
  }
  const sortIds = (list: string[][]) => list.map((ins) => ins.map(norm)).sort((a, b) => (a.join() < b.join() ? -1 : 1));
  // One receipt spend fills a block (transient mass ~891 000 of 1 000 000), and the node samples the template among
  // equal candidates at random: the log keeps how many spends the template holds and that they are pool entries.
  const entryIds = new Set((await target.entries()).map((e) => norm(e.id)));
  const template = sortIds(await target.template());
  const spendOf = (input: string) => Object.entries(ids).find(([label]) => input === `<FUND>:${vectors.findIndex((v) => v.tag === label)}`)?.[0];
  log.push({ tag: "TEMPLATE", count: template.length, fromPool: template.every((ins) => ins.length === 1 && entryIds.has(`<${spendOf(ins[0]!)}>`)) });
  log.push({ tag: "ENTRIES", ids: (await target.entries()).map((e) => norm(e.id)).sort() });
  for (let b = 0; b < accepted.length + 1; b++) await target.mine(1);
  log.push({ tag: "ENTRIES_AFTER", ids: (await target.entries()).map((e) => norm(e.id)).sort() });
  const utxoTxids = new Set((await target.utxos()).map((u) => u.txid.toLowerCase()));
  log.push({ tag: "PAID", accepted, paid: accepted.filter((t) => utxoTxids.has(ids[t]!.toLowerCase())) });
  return log;
}
