import { describe, it, expect, beforeAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { kaspadMempoolTarget } from "./helpers/kaspad-node.js";
import { simMempoolTarget } from "./helpers/mempool-scenario.js";
import { runZkScenario } from "./helpers/zk-scenario.js";

/*
 * OpZkPrecompile (Groth16) parity of the simulator with rusty-kaspad v2.1.0, live (simnet level: needs Docker; it
 * FAILS, never skips, when no node can be started). The scenario of helpers/zk-scenario.ts (valid and invalid spends
 * of a P2SH lock whose redeem script is the opcode) runs on an isolated node and on the simulator; the two logs must be
 * equal. The hermetic twin, on the recorded node log, is zk-precompile-node-fixture.test.ts.
 */

let k: any;

describe("OpZkPrecompile parity: simulator vs rusty-kaspad v2.1.0 simnet, live (Groth16)", () => {
  beforeAll(() => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
  });

  it("the same spends give the same verdicts, error texts, template and payouts", async () => {
    const node = await kaspadMempoolTarget(k, { label: "zk" });
    let nodeLog: unknown[];
    try {
      nodeLog = await runZkScenario(node);
    } finally {
      await node.close();
    }
    const sim = simMempoolTarget(false);
    let simLog: unknown[];
    try {
      simLog = await runZkScenario(sim);
    } finally {
      await sim.close();
    }
    expect(nodeLog.length).toBeGreaterThan(35);
    for (let i = 0; i < nodeLog.length; i++) expect(simLog[i]).toEqual(nodeLog[i]);
    expect(simLog.length).toBe(nodeLog.length);
  }, 600_000);
});
