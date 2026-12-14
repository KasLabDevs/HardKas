import { describe, it, expect } from "vitest";
import {
  DagChain,
  GENESIS_HASH,
  UtxoLedger,
  Mempool,
  CONSENSUS_MERGESET_SIZE_LIMIT,
  SIMNET_MAX_BLOCK_PARENTS,
  maxBlockParents,
  createDefaultDevAccounts
} from "../src/index.js";

/*
 * Header rules a block is checked against before it is added (pre_ghostdag_validation.rs check_parents_limit /
 * check_parents_exist / check_parents_incest, post_pow_validation.rs check_mergeset_size_limit) and the virtual's
 * parent selection within those limits (pick_virtual_parents: at most max_block_parents parents, mergeset within
 * mergeset_size_limit). Simnet: 64 parents (params.rs SIMNET_PARAMS), mergeset 248 (10 BPS); 40 parallel tips merged by
 * one template are observed live in exp4 (fixture rusty-kaspad-v2.1.0-simnet-acceptance.json, facts.wide).
 */

const miner = createDefaultDevAccounts("simnet").miner;

function fresh() {
  return { dag: new DagChain({ networkId: "simnet" }), ledger: new UtxoLedger() };
}
/** The parent GHOSTDAG selects: the highest blue work, then the highest hash. */
function selectedFirst(dag: DagChain, parents: string[]): string[] {
  const key = (h: string) => dag.getGhostdagData(h)?.blueWork ?? 0n;
  const sp = [...parents].sort((a, b) => (key(a) !== key(b) ? (key(a) > key(b) ? -1 : 1) : a > b ? -1 : 1))[0];
  return sp === undefined ? parents : [sp, ...parents.filter((p) => p !== sp)];
}
/** A block as a miner builds it: selected parent first (else WrongSelectedParentOrder disqualifies it). */
function add(dag: DagChain, ledger: UtxoLedger, parents: string[], order: "selected-first" | "as-given" = "selected-first"): string {
  const ps = order === "selected-first" ? selectedFirst(dag, parents) : parents;
  return dag.submitBlock({ parents: ps, transactions: [], minerScriptPublicKey: miner.scriptPublicKey, minerAddress: miner.address }, ledger).header.hash;
}
function siblings(dag: DagChain, ledger: UtxoLedger, n: number, parent = GENESIS_HASH): string[] {
  return Array.from({ length: n }, () => add(dag, ledger, [parent]));
}
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return "ok";
};

describe("block header rules on parents and mergeset (rusty-kaspa v2.1.0)", () => {
  it("max block parents per network: simnet 64, the others 16", () => {
    expect(SIMNET_MAX_BLOCK_PARENTS).toBe(64);
    expect(maxBlockParents("simnet")).toBe(64);
    expect(maxBlockParents("testnet-10")).toBe(16);
    expect(CONSENSUS_MERGESET_SIZE_LIMIT).toBe(248);
  });

  it("NoParents, MissingParents, InvalidParentsRelation (an ancestor or a repeated parent) are refused and change nothing", () => {
    const { dag, ledger } = fresh();
    const a = add(dag, ledger, [GENESIS_HASH]);
    const before = dag.getAllBlocks().length;
    expect(code(() => add(dag, ledger, []))).toBe("NoParents");
    expect(code(() => add(dag, ledger, ["ab".repeat(32)]))).toBe("MissingParents");
    expect(code(() => add(dag, ledger, [a, GENESIS_HASH], "as-given"))).toBe("InvalidParentsRelation");
    expect(code(() => add(dag, ledger, [a, a], "as-given"))).toBe("InvalidParentsRelation");
    expect(dag.getAllBlocks()).toHaveLength(before);
    expect(dag.getSink()).toBe(a);
  });

  it("TooManyParents: 64 parents are accepted on simnet, 65 are refused", () => {
    const { dag, ledger } = fresh();
    const tips = siblings(dag, ledger, 65);
    expect(code(() => add(dag, ledger, tips))).toBe("TooManyParents");
    expect(code(() => add(dag, ledger, tips.slice(0, 64)))).toBe("ok");
  });

  it("MergeSetTooBig: a block whose mergeset exceeds 248 is refused; the virtual's parents keep it within the limit", () => {
    const { dag, ledger } = fresh();
    // six groups of 50 siblings, each merged by one block: a block on the six mergers merges 5 × 51 = 255 blocks
    const mergers = Array.from({ length: 6 }, () => add(dag, ledger, siblings(dag, ledger, 50)));
    expect(code(() => add(dag, ledger, mergers))).toBe("MergeSetTooBig");
    expect(code(() => add(dag, ledger, mergers.slice(0, 4)))).toBe("ok");

    // the same DAG seen by the virtual (pick_virtual_parents): the sink (mergeset 1), then four mergers (+51 each: 205);
    // the sixth merger does not fit the remaining budget of 43, so mergeset_increase rejects it with the block where
    // the budget ran out (one of its siblings) as the new candidate, which fits (+1): 6 parents, mergeset 206, and a
    // block mined on the virtual is valid
    const { dag: wide, ledger: wl } = fresh();
    const ms = Array.from({ length: 6 }, () => add(wide, wl, siblings(wide, wl, 50)));
    expect(wide.getTipHashes()).toHaveLength(6);
    const vp = wide.getVirtualParents();
    expect(vp).toHaveLength(6);
    expect(vp.slice(0, 5).every((p) => ms.includes(p))).toBe(true);
    expect(ms.includes(vp[5]!)).toBe(false);
    const block = wide.mineBlock(miner.address, miner.scriptPublicKey, new Mempool(), wl);
    expect(block.header.parents).toEqual(vp);
    const gd = wide.getGhostdagData(block.header.hash)!;
    expect(gd.mergesetBlues.length + gd.mergesetReds.length).toBe(206);
  });

  it("WrongSelectedParentOrder: a block whose first parent is not its selected parent is added but disqualified from the chain", () => {
    const { dag, ledger } = fresh();
    const [a, b] = siblings(dag, ledger, 2);
    const right = selectedFirst(dag, [a!, b!]);
    const wrong = add(dag, ledger, [right[1]!, right[0]!], "as-given");
    expect(dag.getBlock(wrong)).toBeDefined();
    expect(dag.isDisqualifiedFromChain(wrong)).toBe(true);
    expect(dag.getSink()).not.toBe(wrong);
    const ok = add(dag, ledger, [a!, b!]);
    expect(dag.isDisqualifiedFromChain(ok)).toBe(false);
  });

  it("the virtual merges up to max parents of many parallel tips in one block", () => {
    const { dag, ledger } = fresh();
    siblings(dag, ledger, 70);
    const vp = dag.getVirtualParents();
    expect(vp).toHaveLength(64);
    const block = dag.mineBlock(miner.address, miner.scriptPublicKey, new Mempool(), ledger);
    expect(block.header.parents).toHaveLength(64);
    expect(dag.getTipHashes()).toHaveLength(7);
  });
});
