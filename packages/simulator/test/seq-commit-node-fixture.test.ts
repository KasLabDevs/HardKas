import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compareSeqWithSim, seqRecordFromJson, SEQ_PARAMS } from "./helpers/seq-commit-scenario.js";

/*
 * Hermetic KIP-21 sequencing commitment and OpChainblockSeqCommit parity with rusty-kaspad v2.1.0: the DAG of the
 * scenario in helpers/seq-commit-scenario.ts (merge depth 12, finality depth 30, coinbase maturity 100 through
 * --override-params-file; mergesets of two blocks, user lanes S and T on version-1 transactions, every lane but the
 * coinbase lane expired and S reactivated, the inactivity shortcut past the genesis), recorded in
 * test/fixtures/rusty-kaspad-v2.1.0-simnet-seq-commit.json, is replayed through a DagChain with the same parameters,
 * each block with the node's header commitment. The simulator must compute every chain block's accepted_id_merkle_root
 * and the template's as the node (else the block is disqualified: BadAcceptedIDMerkleRoot), and give the node's verdict
 * and text for the six OpChainblockSeqCommit spends. Controls: another finality depth, or one corrupted header
 * commitment, must disagree. The live twin is seq-commit.simnet.test.ts.
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures", "rusty-kaspad-v2.1.0-simnet-seq-commit.json"), "utf8")
);

describe("KIP-21 sequencing commitment parity with a recorded rusty-kaspad v2.1.0 simnet DAG (hermetic)", () => {
  const rec = seqRecordFromJson(fixture.record);

  it("the recorded node exercised lanes, expiry, mergesets of two and the opcode's every outcome", () => {
    expect(rec.blocks.length).toBe(156);
    expect(rec.blocks.filter((b) => b.isChainBlock).length).toBe(154);
    // blue scores past finality depth + 1: the inactivity shortcut is a real chain block
    expect(Math.max(...rec.blocks.map((b) => b.blueScore))).toBeGreaterThan(SEQ_PARAMS.finalityDepth + 1);
    const laneTxs = rec.blocks.flatMap((b) => b.transactions).filter((t) => t.subnetworkId === rec.lanes.s || t.subnetworkId === rec.lanes.t);
    expect(laneTxs.length).toBeGreaterThanOrEqual(3);
    expect(rec.vectors.map((v) => [v.tag, v.ok])).toEqual([
      ["OK", true],
      ["WRONG_COMMIT", false],
      ["NOT_SELECTED", false],
      ["UNKNOWN", false],
      ["TOO_DEEP", false],
      ["SHORT_HASH", false]
    ]);
    expect(rec.vectors.find((v) => v.tag === "NOT_SELECTED")!.error).toContain("not selected");
    expect(rec.vectors.find((v) => v.tag === "UNKNOWN")!.error).toContain("already pruned");
    expect(rec.vectors.find((v) => v.tag === "TOO_DEEP")!.error).toContain("is too deep");
    expect(rec.vectors.find((v) => v.tag === "SHORT_HASH")!.error).toContain("blockhash must be exactly 32 bytes long, got 31 bytes instead");
  });

  it("the simulator computes every chain block's commitment, the template's and the opcode's verdicts as the node", () => {
    expect(compareSeqWithSim(rec)).toEqual([]);
  });

  it("controls: another finality depth, or a corrupted header commitment, disagree with the node", () => {
    expect(compareSeqWithSim(rec, { ...SEQ_PARAMS, finalityDepth: 40 }).length).toBeGreaterThan(0);
    const chainBlock = rec.blocks.findIndex((b, i) => i > 150 && b.isChainBlock);
    const corrupted = compareSeqWithSim(rec, SEQ_PARAMS, { corruptBlock: chainBlock });
    expect(corrupted).toContain(`block ${chainBlock} ${rec.blocks[chainBlock]!.hash}: chain block false != node true`);
  });
});
