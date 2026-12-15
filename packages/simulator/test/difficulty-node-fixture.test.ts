import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compareDifficultyWithSim, difficultyRecordFromJson } from "./helpers/difficulty-scenario.js";
import { compactTargetBits, compactTargetFromBits } from "../src/index.js";

/*
 * Hermetic difficulty adjustment parity with rusty-kaspad v2.1.0: the DAG of the scenario in
 * helpers/difficulty-scenario.ts (difficulty window 12, minimum 4, sample rate 2 through --override-params-file; fast
 * blocks, siblings, a pause, a deep block merged as non-DAA), recorded in
 * test/fixtures/rusty-kaspad-v2.1.0-simnet-difficulty.json, is replayed through a DagChain with the same parameters.
 * Every block carries the node's DAA score and bits, which the simulator must compute itself (submitBlock refuses a
 * mismatch: UnexpectedHeaderDaaScore / UnexpectedDifficulty); its blue work (calc_work of the bits of its blues) must be
 * the node's, as the virtual's bits and DAA score, and the block the node refused for its bits must be refused. With
 * simnet's default window the same replay differs from the node on 73 points. The live twin is difficulty.simnet.test.ts.
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures", "rusty-kaspad-v2.1.0-simnet-difficulty.json"), "utf8")
);

describe("Difficulty adjustment parity with a recorded rusty-kaspad v2.1.0 simnet DAG (hermetic)", () => {
  const rec = difficultyRecordFromJson(fixture.record);

  it("the recorded node changed its difficulty both ways and refused the block with other bits", () => {
    expect(rec.blocks.length).toBe(80);
    const bits = rec.blocks.map((b) => b.bits);
    expect(new Set(bits).size).toBeGreaterThan(10);
    const targets = bits.map(compactTargetFromBits);
    expect(targets.some((t, i) => i > 0 && t < targets[i - 1]!)).toBe(true);
    expect(targets.some((t, i) => i > 0 && t > targets[i - 1]!)).toBe(true);
    expect(rec.refused.answer).toContain("reject");
    expect(rec.refused.logLine).toBe(true);
  });

  it("the simulator, with the same parameters, computes every block's DAA score, bits and blue work as the node", () => {
    expect(compareDifficultyWithSim(rec)).toEqual([]);
  });

  it("with simnet's default window the replay would not agree (the fixture exercises the adjustment)", () => {
    expect(compareDifficultyWithSim(rec, {}).length).toBeGreaterThan(0);
  });

  it("compact_target_bits inverts from_compact_target_bits on every recorded bits value", () => {
    for (const b of rec.blocks) expect(compactTargetBits(compactTargetFromBits(b.bits))).toBe(b.bits);
  });
});
