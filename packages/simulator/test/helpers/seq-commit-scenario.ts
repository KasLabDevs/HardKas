/*
 * The KIP-21 sequencing commitment / OpChainblockSeqCommit scenario (seq-commit-node-fixture.test.ts, hermetic, on a
 * recorded node DAG; seq-commit.simnet.test.ts, live). One isolated rusty-kaspad v2.1.0 simnet node runs with a small
 * finality depth and coinbase maturity (--override-params-file: merge depth 12, finality depth 30, coinbase maturity
 * 100, the rest simnet's), so lanes expire and the inactivity shortcut leaves the genesis within a few hundred blocks:
 *  1. 105 blocks (a coinbase matures), then two blocks on the same parents (a mergeset of two), 3 more;
 *  2. a funding transaction locks coins in P2SH outputs whose redeem scripts call OpChainblockSeqCommit on: a recent
 *     chain block with its commitment (OK), the same block with a wrong commitment, the sibling that is not a chain
 *     block, an unknown hash, a chain block deeper than the finality depth, a 31-byte hash; and in anyone-can-spend
 *     P2SH outputs for the lane transactions; 2 blocks;
 *  3. every vector is spent (the node's verdict and text logged), 2 blocks;
 *  4. two version-1 transactions on user lanes S and T (non-native subnetworks), 2 blocks; 35 blocks (every lane but the
 *     coinbase lane expires); lane S again and a native payment, then two blocks on the same parents (both carry them:
 *     the second's copies are not accepted), 3 blocks;
 *  5. the node's template (its accepted_id_merkle_root is the virtual's commitment).
 * Every block's header commitment, blue score and chain membership are recorded with its transactions, in arrival order.
 */
import { v1StorageMass } from "@hardkas/tx-builder";
import { rpcTxToSim, type ReplayBlock } from "./node-replay.js";
import { startKaspadNode, wasmTransaction, type KaspadNode } from "./kaspad-node.js";
import { buildScenarioTx, minerAddress, MINER_SCRIPT, type ScenarioUtxo } from "./mempool-scenario.js";
import { pushData, p2shScript } from "./consensus-vectors.js";
import { computeTransactionId, DagChain, GENESIS_HASH, Mempool, UtxoLedger, type KaspaRpcTransaction } from "../../src/index.js";

export const SEQ_PARAMS = { mergeDepth: 12, finalityDepth: 30, coinbaseMaturity: 100 } as const;
/** --override-params-file: simnet's 10 BPS blockrate (bps.rs) with small merge depth, finality depth and maturity. */
export const SEQ_OVERRIDE_PARAMS = {
  blockrate: {
    target_time_per_block: 100,
    ghostdag_k: 124,
    past_median_time_sample_rate: 100,
    difficulty_sample_rate: 40,
    max_block_parents: 64,
    mergeset_size_limit: 248,
    merge_depth: SEQ_PARAMS.mergeDepth,
    finality_depth: SEQ_PARAMS.finalityDepth,
    pruning_depth: 1_080_000,
    coinbase_maturity: SEQ_PARAMS.coinbaseMaturity
  }
};

export interface SeqBlock extends ReplayBlock {
  /** The header's accepted_id_merkle_root. */
  readonly aimr: string;
  readonly blueScore: number;
  readonly isChainBlock: boolean;
}
export interface SeqVector {
  readonly tag: string;
  readonly tx: KaspaRpcTransaction;
  readonly ok: boolean;
  /** The node's text, `Rejected transaction <id>: <rule>`. */
  readonly error?: string;
}
export interface SeqRecord {
  readonly genesis: string;
  readonly blocks: SeqBlock[];
  /** The vectors were submitted after this many blocks. */
  readonly vectorsAfterBlocks: number;
  readonly vectors: SeqVector[];
  /** The referenced blocks (labels → hashes), for the report. */
  readonly refs: Record<string, string>;
  readonly lanes: { s: string; t: string };
  readonly template: { afterBlocks: number; aimr: string };
}

const KAS = 100_000_000n;
const LOCK_VALUE = 3n * KAS;
const SPEND_FEE = 20_000_000n;
const FREE_REDEEM = "51";
const FREE_LOCK = p2shScript(FREE_REDEEM);
const LANE_S = "11223344" + "00".repeat(16);
const LANE_T = "deadbeef" + "00".repeat(16);
const lc = (s: unknown) => String(s).toLowerCase();
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const nodeError = (e: any) => String(e?.message ?? e).replace(/^RPC Server \(remote error\) -> /, "");

/** The redeem script of a vector: <block hash> OpChainblockSeqCommit <expected commitment> OpEqual. */
export const seqRedeem = (blockHashHex: string, commitmentHex: string) => pushData(blockHashHex) + "d4" + pushData(commitmentHex) + "87";

const cell = (amount: bigint, script: string) => ({ amountSompi: amount, scriptBytes: script.length / 2, covenantId: false });

/** A spend of a P2SH lock to the miner (version 0, the redeem script pushed). */
function p2shSpend(utxo: ScenarioUtxo, redeem: string): KaspaRpcTransaction {
  return buildScenarioTx({ inputs: [{ utxo, redeem }], outputs: [{ value: utxo.amount - SPEND_FEE, script: MINER_SCRIPT }] });
}

/** A version-1 spend of an anyone-can-spend lock on `subnetworkId` (a user lane), with a payload. */
function laneSpend(utxo: ScenarioUtxo, subnetworkId: string, payload: string): KaspaRpcTransaction {
  const out = utxo.amount - SPEND_FEE;
  return {
    version: 1,
    inputs: [{ previousOutpoint: { transactionId: utxo.txid, index: utxo.index }, signatureScript: pushData(FREE_REDEEM), sequence: 0n, sigOpCount: 0, computeBudget: 1 }],
    outputs: [{ amount: out, scriptPublicKey: { version: 0, scriptPublicKey: MINER_SCRIPT } }],
    lockTime: 0n,
    subnetworkId,
    gas: 0n,
    payload,
    mass: v1StorageMass([cell(utxo.amount, utxo.script)], [cell(out, MINER_SCRIPT)])
  } as KaspaRpcTransaction;
}

/** Runs the scenario on a fresh isolated node; returns the record. */
export async function runSeqScenario(k: any): Promise<SeqRecord> {
  let node: KaspadNode | undefined;
  try {
    node = await startKaspadNode(k, { label: "seqcommit", overrideParams: SEQ_OVERRIDE_PARAMS, borsh: true });
    const rpc = node.rpc;
    const arrival: string[] = [];
    const tips = async () => new Set<string>(((await rpc.getBlockDagInfo()).tipHashes ?? []).map(lc));
    const template = async (extraData = "") => (await rpc.getBlockTemplate({ payAddress: minerAddress(), extraData })).block;
    // a submitted block is known by its hash: the one new tip
    const add = async (block: any) => {
      const before = await tips();
      const answer = JSON.stringify(await rpc.submitBlock({ block, allowNonDAABlocks: true }), (_k, v) => (typeof v === "bigint" ? String(v) : v));
      if (!answer.toLowerCase().includes("success")) throw new Error(`submitBlock: ${answer}`);
      for (let i = 0; i < 50; i++) {
        const fresh = [...(await tips())].filter((h) => !before.has(h) && !arrival.includes(h));
        if (fresh.length === 1) {
          arrival.push(fresh[0]!);
          return fresh[0]!;
        }
        await settle(50);
      }
      throw new Error("the submitted block did not show up as a new tip");
    };
    const mine = async (n: number) => {
      for (let i = 0; i < n; i++) await add(await template());
    };
    const siblings = async () => {
      const a = await template();
      const b = await template("7369626c696e67");
      return [await add(a), await add(b)] as const;
    };
    const header = async (hash: string) => {
      const b = (await rpc.getBlock({ hash, includeTransactions: false })).block;
      return { aimr: lc(b.header.acceptedIdMerkleRoot), isChain: Boolean(b.verboseData?.isChainBlock), blueScore: Number(b.header.blueScore) };
    };
    const submitTx = async (tx: KaspaRpcTransaction): Promise<{ ok: boolean; error?: string }> => {
      try {
        await rpc.submitTransaction({ transaction: wasmTransaction(k, tx), allowOrphan: false });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: nodeError(e) };
      }
    };

    // 1.
    await mine(105);
    const [sibA, sibB] = await siblings();
    await mine(3);
    await settle(300);

    // 2. the referenced blocks
    const recent = arrival[arrival.length - 2]!;
    const recentHeader = await header(recent);
    if (!recentHeader.isChain) throw new Error("the recent block is not a chain block");
    const nonChain = (await header(sibA)).isChain ? sibB : sibA;
    if ((await header(nonChain)).isChain) throw new Error("both siblings are chain blocks");
    const deep = arrival[5]!;
    const deepHeader = await header(deep);
    const flipped = recentHeader.aimr.slice(0, 62) + ((parseInt(recentHeader.aimr.slice(62), 16) ^ 1).toString(16).padStart(2, "0"));
    const vectorSpecs: Array<{ tag: string; redeem: string }> = [
      { tag: "OK", redeem: seqRedeem(recent, recentHeader.aimr) },
      { tag: "WRONG_COMMIT", redeem: seqRedeem(recent, flipped) },
      { tag: "NOT_SELECTED", redeem: seqRedeem(nonChain, recentHeader.aimr) },
      { tag: "UNKNOWN", redeem: seqRedeem("ab".repeat(32), recentHeader.aimr) },
      { tag: "TOO_DEEP", redeem: seqRedeem(deep, deepHeader.aimr) },
      { tag: "SHORT_HASH", redeem: seqRedeem(recent.slice(0, 62), recentHeader.aimr) }
    ];
    const daa = BigInt((await rpc.getBlockDagInfo()).virtualDaaScore);
    const coins = ((await rpc.getUtxosByAddresses({ addresses: [minerAddress()] })).entries ?? [])
      .map((e: any) => {
        const x = e.entry ?? e;
        return {
          txid: lc(x.outpoint?.transactionId ?? e.outpoint?.transactionId),
          index: Number(x.outpoint?.index ?? e.outpoint?.index),
          amount: BigInt(x.amount ?? e.amount),
          script: lc(x.scriptPublicKey?.script ?? e.scriptPublicKey?.script),
          blockDaaScore: BigInt(x.blockDaaScore ?? e.blockDaaScore),
          isCoinbase: Boolean(x.isCoinbase ?? e.isCoinbase)
        } as ScenarioUtxo;
      })
      .filter((u: ScenarioUtxo) => u.isCoinbase && u.blockDaaScore + BigInt(SEQ_PARAMS.coinbaseMaturity) <= daa)
      .sort((a: ScenarioUtxo, b: ScenarioUtxo) => (a.blockDaaScore < b.blockDaaScore ? -1 : a.blockDaaScore > b.blockDaaScore ? 1 : a.txid < b.txid ? -1 : 1));
    const C0 = coins[0];
    if (!C0) throw new Error("no mature coinbase");
    const locks = [...vectorSpecs.map((v) => ({ value: LOCK_VALUE, script: p2shScript(v.redeem) })), ...[0, 1, 2, 3].map(() => ({ value: LOCK_VALUE, script: FREE_LOCK }))];
    const total = locks.reduce((acc, o) => acc + o.value, 0n);
    const fundTx = buildScenarioTx({ inputs: [{ utxo: C0 }], outputs: [...locks, { value: C0.amount - total - 10_000_000n, script: MINER_SCRIPT }] });
    const fund = await submitTx(fundTx);
    if (!fund.ok) throw new Error(`funding transaction refused: ${fund.error}`);
    const fundId = computeTransactionId(fundTx);
    const lockUtxo = (i: number): ScenarioUtxo => ({ txid: fundId, index: i, amount: LOCK_VALUE, script: locks[i]!.script, blockDaaScore: 0n, isCoinbase: false });
    await mine(2);

    // 3. the vectors
    const vectorsAfterBlocks = arrival.length;
    const vectors: SeqVector[] = [];
    for (let i = 0; i < vectorSpecs.length; i++) {
      const tx = p2shSpend(lockUtxo(i), vectorSpecs[i]!.redeem);
      const r = await submitTx(tx);
      vectors.push({ tag: vectorSpecs[i]!.tag, tx, ok: r.ok, ...(r.error !== undefined ? { error: r.error } : {}) });
    }
    if (!vectors[0]!.ok) throw new Error(`the OK vector was refused: ${vectors[0]!.error}`);
    await mine(2);

    // 4. lanes
    const free = (j: number) => lockUtxo(vectorSpecs.length + j);
    for (const [tx, what] of [
      [laneSpend(free(0), LANE_S, "6c616e652d73"), "lane S"],
      [laneSpend(free(1), LANE_T, "6c616e652d74"), "lane T"]
    ] as const) {
      const r = await submitTx(tx);
      if (!r.ok) throw new Error(`${what} transaction refused: ${r.error}`);
    }
    await mine(2);
    await mine(35);
    for (const [tx, what] of [
      [laneSpend(free(2), LANE_S, "6c616e652d7332"), "lane S again"],
      [p2shSpend(free(3), FREE_REDEEM), "native payment"]
    ] as const) {
      const r = await submitTx(tx);
      if (!r.ok) throw new Error(`${what} transaction refused: ${r.error}`);
    }
    await siblings();
    await mine(3);
    await settle(500);

    // 5.
    const last = await template();
    const tpl = { afterBlocks: arrival.length, aimr: lc(last.header.acceptedIdMerkleRoot) };

    const blocks: SeqBlock[] = [];
    for (const hash of arrival) {
      const b = (await rpc.getBlock({ hash, includeTransactions: true })).block;
      const h = b.header;
      blocks.push({
        hash,
        parents: (h.parentsByLevel?.[0] ?? h.parents?.[0]?.parentHashes ?? []).map(lc),
        timestampMs: Number(h.timestamp),
        transactions: (b.transactions ?? []).map(rpcTxToSim),
        aimr: lc(h.acceptedIdMerkleRoot),
        blueScore: Number(h.blueScore),
        isChainBlock: Boolean(b.verboseData?.isChainBlock)
      });
    }
    const genesis = blocks[0]!.parents[0]!;
    return { genesis, blocks, vectorsAfterBlocks, vectors, refs: { recent, nonChain, deep }, lanes: { s: LANE_S, t: LANE_T }, template: tpl };
  } finally {
    if (node) await node.stop();
  }
}

/** The bigint-free JSON form of a record (bigints as "<n>n"). */
export function seqRecordToJson(r: SeqRecord): unknown {
  return JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
}
export function seqRecordFromJson(j: any): SeqRecord {
  return JSON.parse(JSON.stringify(j), (_k, v) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
}

/**
 * Replays the record through a DagChain with the scenario's parameters, in arrival order, each block with the node's
 * header commitment (a chain block whose commitment differs from the simulator's is disqualified: BadAcceptedIDMerkleRoot),
 * and lists every difference with the node: chain membership, the commitment the simulator computed for every node chain
 * block, the vectors' verdicts and texts through the simulator's mempool (OpChainblockSeqCommit from the sink), and the
 * template's commitment. `corruptBlock` replaces one block's header commitment (a control).
 */
export function compareSeqWithSim(
  rec: SeqRecord,
  params: { mergeDepth: number; finalityDepth: number; coinbaseMaturity: number } = SEQ_PARAMS,
  opts: { corruptBlock?: number } = {}
): string[] {
  const diffs: string[] = [];
  const dag = new DagChain({ networkId: "simnet", mergeDepth: params.mergeDepth, finalityDepth: params.finalityDepth });
  const ledger = new UtxoLedger(BigInt(params.coinbaseMaturity));
  const mempool = new Mempool();
  const map = (h: string) => (h === rec.genesis ? GENESIS_HASH : h);
  rec.blocks.forEach((b, i) => {
    const aimr = opts.corruptBlock === i ? b.aimr.slice(0, 62) + (b.aimr.endsWith("00") ? "01" : "00") : b.aimr;
    try {
      dag.submitBlock({ hash: b.hash, parents: b.parents.map(map), timestampMs: b.timestampMs, transactions: b.transactions, acceptedIdMerkleRoot: aimr }, ledger);
    } catch (e: any) {
      diffs.push(`block ${i} ${b.hash}: refused ${e?.code ?? ""} ${e?.message ?? e}`);
      return;
    }
    if (rec.vectorsAfterBlocks === i + 1) {
      for (const v of rec.vectors) {
        const id = computeTransactionId(v.tx);
        const r = mempool.submitTransaction(v.tx, ledger, dag.getVirtualDaaScore(), { pastMedianTimeMs: dag.getPastMedianTimeMs(), seqCommit: dag.seqCommitAccessor(dag.getSink()) });
        const sim = r.ok ? "accepted" : `Rejected transaction ${id}: ${r.error}`;
        const node = v.ok ? "accepted" : String(v.error);
        if (sim !== node) diffs.push(`vector ${v.tag}: simulator "${sim}" != node "${node}"`);
      }
    }
  });
  rec.blocks.forEach((b, i) => {
    if (dag.isChainBlock(b.hash) !== b.isChainBlock) diffs.push(`block ${i} ${b.hash}: chain block ${dag.isChainBlock(b.hash)} != node ${b.isChainBlock}`);
    if (!b.isChainBlock) return;
    const computed = dag.computedSeqCommit(b.hash);
    if (computed !== b.aimr) diffs.push(`block ${i} ${b.hash}: seq commitment ${computed} != node ${b.aimr}`);
  });
  if (rec.template.afterBlocks === rec.blocks.length && dag.getVirtualSeqCommit() !== rec.template.aimr) {
    diffs.push(`template seq commitment ${dag.getVirtualSeqCommit()} != node ${rec.template.aimr}`);
  }
  return diffs;
}
