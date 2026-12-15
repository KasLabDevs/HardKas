import { describe, it, expect } from "vitest";
import { GENESIS_HASH, createKaspaSimulator, transactionHash, hashMerkleRoot, BLOCK_HEADER_VERSION, SIMNET_BLOCK_BITS } from "../src/index.js";

/*
 * getBlock verbose data and getBlockTemplate parents from the simulator's DAG, as the node fills them (rpc core
 * convert/block.rs: children, GHOSTDAG mergeset blues (selected parent first) and reds, isChainBlock; merkle.rs hash
 * merkle root; processor.rs build_block_template: the virtual's parents, header version 2, simnet genesis bits).
 */

describe("RPC block verbose data and template parents come from the DAG", () => {
  it("siblings, a merge block and a block left off the chain", async () => {
    const sim = createKaspaSimulator({ automine: false });
    const miner = sim.accounts.miner;
    const sib = (parents: string[]) => sim.submitBlock({ parents, transactions: [], minerAddress: miner.address, minerScriptPublicKey: miner.scriptPublicKey }).header.hash;
    const a = sib([GENESIS_HASH]);
    const b = sib([GENESIS_HASH]);
    // the template merges both siblings
    const template = (await sim.rpc.getBlockTemplate({ payAddress: miner.address })).block;
    expect(template.header.version).toBe(BLOCK_HEADER_VERSION);
    expect(template.header.bits).toBe(SIMNET_BLOCK_BITS);
    expect([...template.header.parentsByLevel[0]].sort()).toEqual([a, b].sort());
    expect(template.header.parentsByLevel[0]).toEqual([...sim.dag.getVirtualParents()]);

    const [merge] = sim.mine(1);
    const m = merge!.header.hash;
    const gd = sim.dag.getGhostdagData(m)!;
    const mv = (await sim.rpc.getBlock(m)).block;
    expect(mv.verboseData.mergeSetBluesHashes).toEqual([...gd.mergesetBlues]);
    expect(mv.verboseData.mergeSetBluesHashes[0]).toBe(gd.selectedParent);
    expect([...mv.verboseData.mergeSetBluesHashes].sort()).toEqual([a, b].sort());
    expect(mv.verboseData.mergeSetRedsHashes).toEqual([]);
    expect(mv.verboseData.isChainBlock).toBe(true);
    expect(mv.header.hashMerkleRoot).toBe(hashMerkleRoot(merge!.transactions));
    expect(mv.header.hashMerkleRoot).toBe(transactionHash(merge!.transactions[0]!));

    // the selected parent is a chain block, the other sibling is not; both list the merge block as child
    const other = gd.selectedParent === a ? b : a;
    const spv = (await sim.rpc.getBlock(gd.selectedParent)).block;
    const ov = (await sim.rpc.getBlock(other)).block;
    expect(spv.verboseData.isChainBlock).toBe(true);
    expect(ov.verboseData.isChainBlock).toBe(false);
    expect(spv.verboseData.childrenHashes).toEqual([m]);
    expect(ov.verboseData.childrenHashes).toEqual([m]);
    expect((await sim.rpc.getBlock(GENESIS_HASH)).block.verboseData.childrenHashes.sort()).toEqual([a, b].sort());
    sim.close();
  });
});
