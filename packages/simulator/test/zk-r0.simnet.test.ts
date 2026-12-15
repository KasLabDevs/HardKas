import { describe, it, expect, beforeAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { kaspadMempoolTarget } from "./helpers/kaspad-node.js";
import { simMempoolTarget } from "./helpers/mempool-scenario.js";
import { runZkR0Scenario } from "./helpers/zk-r0-scenario.js";

/*
 * OpZkPrecompile tag 0x21 (RISC Zero succinct receipt) parity of the simulator with rusty-kaspad v2.1.0, live (simnet
 * level: needs Docker; it FAILS, never skips, when no node can be started). The scenario of helpers/zk-r0-scenario.ts
 * (rusty-kaspa's own receipt accepted and paid at the metering boundaries, and 29 rejected spends) runs on an isolated
 * node and on the simulator; the two logs must be equal. The hermetic twin is zk-r0-node-fixture.test.ts.
 */

let k: any;

describe("OpZkPrecompile parity: simulator vs rusty-kaspad v2.1.0 simnet, live (RISC Zero succinct)", () => {
  beforeAll(() => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
  });

  it("the same spends give the same verdicts, error texts, template and payouts", async () => {
    const node = await kaspadMempoolTarget(k, { label: "zkr0" });
    let nodeLog: unknown[];
    try {
      nodeLog = await runZkR0Scenario(node);
    } finally {
      await node.close();
    }
    const sim = simMempoolTarget(false);
    let simLog: unknown[];
    try {
      simLog = await runZkR0Scenario(sim);
    } finally {
      await sim.close();
    }
    expect(nodeLog.length).toBeGreaterThan(35);
    expect(nodeLog.filter((r: any) => r.ok === true && r.tag !== "FUND").length).toBe(3);
    for (let i = 0; i < nodeLog.length; i++) expect(simLog[i]).toEqual(nodeLog[i]);
    expect(simLog.length).toBe(nodeLog.length);
  }, 600_000);
});
