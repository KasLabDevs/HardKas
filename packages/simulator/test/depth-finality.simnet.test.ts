import { describe, it, expect, beforeAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { runDepthScenario, compareDepthWithSim } from "./helpers/depth-scenario.js";

/*
 * Merge depth and finality parity of the simulator with rusty-kaspad v2.1.0, live (simnet level: needs Docker; it FAILS,
 * never skips, when no node can be started). The scenario of helpers/depth-scenario.ts runs on two isolated nodes with
 * small parameters (--override-params-file); node A's DAG is replayed through the simulator with the same parameters and
 * must agree on every checkpoint, block and the refused block. The hermetic twin is depth-finality-node-fixture.test.ts.
 */

let k: any;

describe("Merge depth and finality parity: simulator vs rusty-kaspad v2.1.0 simnet, live", () => {
  beforeAll(() => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
  });

  it("a late branch is not merged, a block merging it is refused, a heavier branch below the finality point is not the sink", async () => {
    const rec = await runDepthScenario(k);
    expect(rec.refused.answer).toContain("reject");
    expect(rec.refused.logLine).toBe(true);
    expect(compareDepthWithSim(rec)).toEqual([]);
  }, 600_000);
});
