import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { simMempoolTarget } from "./helpers/mempool-scenario.js";
import { runZkScenario } from "./helpers/zk-scenario.js";

/*
 * Hermetic OpZkPrecompile parity with rusty-kaspad v2.1.0: the scenario of helpers/zk-scenario.ts runs on the
 * simulator and its log must equal the log an isolated simnet node produced for the same transactions, recorded in
 * test/fixtures/rusty-kaspad-v2.1.0-simnet-zk-precompile.json: 34 spends of a P2SH lock whose redeem script is the
 * opcode (3 accepted and paid: version 1 at the script-unit boundary, version 0 with sig-op units; 31 rejected with the
 * node's exact text: metering, tags, stack, Fr, point encodings, subgroup, arity, trailing and missing bytes, wrong
 * proof), the template and the mined result. The live twin is zk-precompile.simnet.test.ts.
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures", "rusty-kaspad-v2.1.0-simnet-zk-precompile.json"), "utf8")
);

describe("OpZkPrecompile parity with a recorded rusty-kaspad v2.1.0 simnet node (hermetic)", () => {
  it("the simulator's log equals the node's, record by record", async () => {
    const sim = simMempoolTarget(false);
    let log: unknown[];
    try {
      log = await runZkScenario(sim);
    } finally {
      await sim.close();
    }
    const recorded: unknown[] = fixture.log;
    expect(recorded.length).toBeGreaterThan(35);
    for (let i = 0; i < recorded.length; i++) expect(log[i]).toEqual(recorded[i]);
    expect(log.length).toBe(recorded.length);
  }, 60_000);
});
