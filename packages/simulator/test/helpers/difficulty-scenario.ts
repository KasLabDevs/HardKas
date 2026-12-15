/*
 * The difficulty adjustment scenario (difficulty-node-fixture.test.ts, hermetic, on a recorded node DAG;
 * difficulty.simnet.test.ts, live). One isolated rusty-kaspad v2.1.0 simnet node runs with a small difficulty window
 * (--override-params-file: difficulty_window_size 12, min_difficulty_window_size 4, blockrate.difficulty_sample_rate 2,
 * the rest simnet's), so its DAA (difficulty.rs calculate_difficulty_bits over window.rs's sampled window) acts within a
 * few blocks instead of after 6 000:
 *  1. 10 blocks mined from templates as fast as the RPC allows (faster than the 100 ms target: the target drops);
 *     one template is held back;
 *  2. 40 more, a sibling block (same parents, another coinbase) every third one, so mergesets have more than one block;
 *  3. a 2.5 s pause, then 10 blocks (slower than the target: the target rises again, capped at the maximum);
 *  4. the held template is submitted (a block deep in the past, merged by the next block as a non-DAA block), 5 more;
 *  5. a block from the node's template with its bits changed is refused (UnexpectedDifficulty).
 * Every block's header (bits, DAA score, blue work, timestamp) is recorded with its transactions, in arrival order, with
 * the node's virtual (template bits, DAA score) at the end.
 */
import { rpcTxToSim, type ReplayBlock } from "./node-replay.js";
import { startKaspadNode, type KaspadNode } from "./kaspad-node.js";
import { minerAddress } from "./mempool-scenario.js";
import { DagChain, GENESIS_HASH, UtxoLedger } from "../../src/index.js";
import { execFileSync } from "node:child_process";

export const DIFFICULTY_PARAMS = { difficultyWindowSize: 12, minDifficultyWindowSize: 4, difficultySampleRate: 2 } as const;
/** --override-params-file: simnet's 10 BPS blockrate (bps.rs; simnet's 64 parents) with a small difficulty window. */
export const DIFFICULTY_OVERRIDE_PARAMS = {
  difficulty_window_size: DIFFICULTY_PARAMS.difficultyWindowSize,
  min_difficulty_window_size: DIFFICULTY_PARAMS.minDifficultyWindowSize,
  blockrate: {
    target_time_per_block: 100,
    ghostdag_k: 124,
    past_median_time_sample_rate: 100,
    difficulty_sample_rate: DIFFICULTY_PARAMS.difficultySampleRate,
    max_block_parents: 64,
    mergeset_size_limit: 248,
    merge_depth: 36_000,
    finality_depth: 432_000,
    pruning_depth: 1_080_000,
    coinbase_maturity: 1000
  }
};

export interface DifficultyBlock extends ReplayBlock {
  readonly bits: number;
  readonly daaScore: string;
  readonly blueWork: string;
}
export interface DifficultyRecord {
  readonly genesis: string;
  readonly blocks: DifficultyBlock[];
  readonly virtual: { bits: number; daaScore: string };
  readonly refused: { afterBlocks: number; parents: string[]; timestampMs: number; bits: number; daaScore: string; answer: string; logLine: boolean };
}

const lc = (s: unknown) => String(s).toLowerCase();
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const blueWorkOf = (v: unknown) => (typeof v === "bigint" ? v : BigInt(/^0x/i.test(String(v)) ? String(v) : `0x${String(v) || "0"}`));

async function template(rpc: any, extraData = ""): Promise<any> {
  return (await rpc.getBlockTemplate({ payAddress: minerAddress(), extraData })).block;
}
async function submit(rpc: any, block: any): Promise<string> {
  return JSON.stringify(await rpc.submitBlock({ block, allowNonDAABlocks: true }), (_k, v) => (typeof v === "bigint" ? String(v) : v));
}

/** Runs the scenario on a fresh isolated node; returns the record. */
export async function runDifficultyScenario(k: any): Promise<DifficultyRecord> {
  let node: KaspadNode | undefined;
  try {
    node = await startKaspadNode(k, { label: "difficulty", overrideParams: DIFFICULTY_OVERRIDE_PARAMS });
    const rpc = node.rpc;
    const arrival: string[] = [];
    // a submitted block is known by its hash: the node's sink right after, or (a sibling) the new tip
    const tips = async () => new Set<string>(((await rpc.getBlockDagInfo()).tipHashes ?? []).map(lc));
    const add = async (block: any) => {
      const before = await tips();
      const answer = await submit(rpc, block);
      if (!answer.toLowerCase().includes("success")) throw new Error(`submitBlock: ${answer}`);
      for (let i = 0; i < 50; i++) {
        const now = await tips();
        const fresh = [...now].filter((h) => !before.has(h) && !arrival.includes(h));
        if (fresh.length === 1) {
          arrival.push(fresh[0]!);
          return;
        }
        await settle(50);
      }
      throw new Error("the submitted block did not show up as a new tip");
    };

    let held: any;
    for (let i = 0; i < 10; i++) {
      const t = await template(rpc);
      if (i === 5) held = await template(rpc, "68656c64");
      await add(t);
    }
    for (let i = 0; i < 40; i++) {
      const t = await template(rpc);
      const sibling = i % 3 === 0 ? await template(rpc, "7369626c696e67") : undefined;
      await add(t);
      if (sibling) await add(sibling);
    }
    await settle(2500);
    for (let i = 0; i < 10; i++) await add(await template(rpc));
    await add(held);
    for (let i = 0; i < 5; i++) await add(await template(rpc));

    // a block from the template with other bits
    const t = await template(rpc);
    const bits = Number(t.header.bits) === 0x207fffff ? 0x207ffffe : Number(t.header.bits) + 1;
    const refusedHeader = { parents: t.header.parentsByLevel[0].map(lc), timestampMs: Number(t.header.timestamp), daaScore: String(t.header.daaScore) };
    t.header.bits = bits;
    const answer = await submit(rpc, t);
    await settle(500);
    let logs = "";
    try {
      logs = execFileSync("docker", ["logs", node.name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: any) {
      logs = String(e?.stdout ?? "") + String(e?.stderr ?? "");
    }
    const refused = { afterBlocks: arrival.length, ...refusedHeader, bits, answer, logLine: new RegExp(`difficulty of ${bits} is not the expected value`).test(logs) };

    const last = await template(rpc);
    const info = await rpc.getBlockDagInfo();
    const virtual = { bits: Number(last.header.bits), daaScore: String(info.virtualDaaScore) };

    const blocks: DifficultyBlock[] = [];
    for (const hash of arrival) {
      const b = (await rpc.getBlock({ hash, includeTransactions: true })).block;
      const h = b.header;
      blocks.push({
        hash,
        parents: (h.parentsByLevel?.[0] ?? h.parents?.[0]?.parentHashes ?? []).map(lc),
        timestampMs: Number(h.timestamp),
        transactions: (b.transactions ?? []).map(rpcTxToSim),
        bits: Number(h.bits),
        daaScore: String(h.daaScore),
        blueWork: String(blueWorkOf(h.blueWork))
      });
    }
    const genesis = blocks[0]!.parents[0]!;
    return { genesis, blocks, virtual, refused };
  } finally {
    if (node) await node.stop();
  }
}

/** The bigint-free JSON form of a record (the transactions' bigints as "<n>n"). */
export function difficultyRecordToJson(r: DifficultyRecord): unknown {
  return JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
}
export function difficultyRecordFromJson(j: any): DifficultyRecord {
  return JSON.parse(JSON.stringify(j), (_k, v) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
}

/**
 * Replays the record through a DagChain with the scenario's difficulty parameters, in arrival order, each block with
 * the node's DAA score and bits (submitBlock refuses a block whose DAA score or bits differ from what it computes), and
 * lists every difference with the node: refused blocks, blue work, the virtual's bits and DAA score, and the block the
 * node refused (the simulator must refuse it with UnexpectedDifficulty).
 */
export function compareDifficultyWithSim(
  rec: DifficultyRecord,
  params: { difficultyWindowSize?: number; minDifficultyWindowSize?: number; difficultySampleRate?: number } = DIFFICULTY_PARAMS
): string[] {
  const diffs: string[] = [];
  const dag = new DagChain({ networkId: "simnet", ...params });
  const ledger = new UtxoLedger();
  const map = (h: string) => (h === rec.genesis ? GENESIS_HASH : h);
  rec.blocks.forEach((b, i) => {
    try {
      dag.submitBlock(
        { hash: b.hash, parents: b.parents.map(map), timestampMs: b.timestampMs, transactions: b.transactions, daaScore: BigInt(b.daaScore), bits: b.bits },
        ledger
      );
    } catch (e: any) {
      diffs.push(`block ${i} ${b.hash}: ${e?.code ?? ""} ${e?.message ?? e}`);
      // keep the replay going with the node's block as the simulator computes it
      dag.submitBlock({ hash: b.hash, parents: b.parents.map(map), timestampMs: b.timestampMs, transactions: b.transactions }, ledger);
      return;
    }
    const gd = dag.getGhostdagData(b.hash)!;
    if (String(gd.blueWork) !== b.blueWork) diffs.push(`block ${i} ${b.hash}: blue work ${gd.blueWork} != node ${b.blueWork}`);
    if (rec.refused.afterBlocks === i + 1) {
      let code = "accepted";
      try {
        dag.clone().submitBlock(
          { parents: rec.refused.parents.map(map), timestampMs: rec.refused.timestampMs, transactions: [], minerScriptPublicKey: "", daaScore: BigInt(rec.refused.daaScore), bits: rec.refused.bits },
          ledger.clone()
        );
      } catch (e: any) {
        code = String(e?.code ?? e?.message ?? e);
      }
      if (code !== "UnexpectedDifficulty") diffs.push(`refused block: simulator ${code}, node refused it`);
    }
  });
  if (dag.getVirtualBits() !== rec.virtual.bits) diffs.push(`virtual bits ${dag.getVirtualBits().toString(16)} != node ${rec.virtual.bits.toString(16)}`);
  if (String(dag.getVirtualDaaScore()) !== rec.virtual.daaScore) diffs.push(`virtual DAA score ${dag.getVirtualDaaScore()} != node ${rec.virtual.daaScore}`);
  return diffs;
}
