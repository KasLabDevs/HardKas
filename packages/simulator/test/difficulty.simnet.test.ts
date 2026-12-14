import { describe, it, expect, beforeAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { runDifficultyScenario, compareDifficultyWithSim } from "./helpers/difficulty-scenario.js";

/*
 * Difficulty adjustment parity of the simulator with rusty-kaspad v2.1.0, live (simnet level: needs Docker; it FAILS,
 * never skips, when no node can be started). The scenario of helpers/difficulty-scenario.ts runs on an isolated node
 * with a small difficulty window (--override-params-file); its DAG is replayed through the simulator with the same
 * parameters, which must compute every block's DAA score, bits and blue work as the node, the virtual's bits and DAA
 * score, and refuse the block the node refused. The hermetic twin is difficulty-node-fixture.test.ts.
 */

let k: any;

describe("Difficulty adjustment parity: simulator vs rusty-kaspad v2.1.0 simnet, live", () => {
  beforeAll(() => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
  });

  it("bits per block, blue work, virtual bits and the refused block agree with the node", async () => {
    const rec = await runDifficultyScenario(k);
    expect(new Set(rec.blocks.map((b) => b.bits)).size).toBeGreaterThan(10);
    expect(rec.refused.logLine).toBe(true);
    expect(compareDifficultyWithSim(rec)).toEqual([]);
  }, 600_000);
});
