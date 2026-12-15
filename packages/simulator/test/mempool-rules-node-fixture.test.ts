import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { runMempoolScenario, simMempoolTarget } from "./helpers/mempool-scenario.js";

/*
 * Hermetic mempool parity with rusty-kaspad v2.1.0: the scenario of helpers/mempool-scenario.ts runs on the simulator and
 * its log must equal the log an isolated simnet node (--unsaferpc, then a default node for the last vector) produced for
 * the same operations, recorded in test/fixtures/rusty-kaspad-v2.1.0-simnet-mempool.json. 38 submissions with the
 * node's exact rejection texts (duplicate, double spend, replace by fee, orphans and their pool limit, standardness,
 * storage mass, minimum relay fee, consensus rules), 8 entry listings, 7 fee estimates (exact floats) and 3 block
 * template candidate lists. The live twin is mempool-rules.simnet.test.ts.
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures", "rusty-kaspad-v2.1.0-simnet-mempool.json"), "utf8")
);

describe("Mempool parity with a recorded rusty-kaspad v2.1.0 simnet node (hermetic)", () => {
  it("the simulator's log equals the node's, record by record", async () => {
    const sim = simMempoolTarget(true);
    let log: unknown[];
    try {
      log = await runMempoolScenario(sim, async () => simMempoolTarget(false));
    } finally {
      await sim.close();
    }
    const recorded: unknown[] = fixture.log;
    expect(recorded.length).toBeGreaterThan(60);
    for (let i = 0; i < recorded.length; i++) expect(log[i]).toEqual(recorded[i]);
    expect(log.length).toBe(recorded.length);
  }, 60_000);
});
