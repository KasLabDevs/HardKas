import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compareDepthWithSim, depthRecordFromJson } from "./helpers/depth-scenario.js";

/*
 * Hermetic merge depth / finality parity with rusty-kaspad v2.1.0: node A's DAG of the scenario in
 * helpers/depth-scenario.ts (K = 4, merge depth 12, finality depth 40 through --override-params-file; a 5-block branch
 * merged too late, then a 60-block branch with more blue work forking below the finality point), recorded in
 * test/fixtures/rusty-kaspad-v2.1.0-simnet-depth-finality.json, is replayed through a DagChain with the same parameters
 * in A's arrival order. Sink, virtual parents and virtual DAA score at three checkpoints, every block's selected parent,
 * blue score, blues, reds and chain membership must be the node's, and the block A refused (its template plus the late
 * branch's tip as a parent) must be refused with ViolatingBoundedMergeDepth. Without the two rules the same replay
 * differs from the node on 123 points. The live twin is depth-finality.simnet.test.ts.
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures", "rusty-kaspad-v2.1.0-simnet-depth-finality.json"), "utf8")
);

describe("Merge depth and finality parity with a recorded rusty-kaspad v2.1.0 simnet DAG (hermetic)", () => {
  const rec = depthRecordFromJson(fixture.record);

  it("the recorded node behaved as the scenario expects", () => {
    expect(rec.blocks.length).toBe(117);
    expect(rec.refused.answer).toContain("reject");
    expect(rec.refused.logLine).toBe(true);
    // the late branch is never a virtual parent, and the heavier branch never becomes the sink
    for (const cp of rec.checkpoints) {
      for (const h of [...rec.branches.x, ...rec.branches.y]) expect(cp.virtualParents).not.toContain(h);
      expect([...rec.branches.x, ...rec.branches.y]).not.toContain(cp.sink);
    }
  });

  it("the simulator, with the same parameters, agrees with the node on every point", () => {
    expect(compareDepthWithSim(rec)).toEqual([]);
  });

  it("without the merge depth bound and finality the replay would not agree (the fixture exercises both rules)", () => {
    expect(compareDepthWithSim(rec, { k: 4 }).length).toBeGreaterThan(0);
    expect(compareDepthWithSim(rec, { k: 4, mergeDepth: 12 }).length).toBeGreaterThan(0);
  });
});
