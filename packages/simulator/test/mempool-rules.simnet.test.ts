import { describe, it, expect, beforeAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { kaspadMempoolTarget } from "./helpers/kaspad-node.js";
import { runMempoolScenario, simMempoolTarget } from "./helpers/mempool-scenario.js";

/*
 * Mempool parity of the simulator with rusty-kaspad v2.1.0, live (simnet level: needs Docker; it FAILS, never skips,
 * when no node can be started). The scenario of helpers/mempool-scenario.ts (submissions with the node's exact error
 * texts, replace by fee, orphans with --unsaferpc and without, standardness, fee estimates, template candidates) runs on
 * an isolated node and on the simulator; the two logs must be equal. The hermetic twin, on the recorded node log, is
 * mempool-rules-node-fixture.test.ts.
 */

let k: any;

describe("Mempool parity: simulator vs rusty-kaspad v2.1.0 simnet, live (RBF, orphans, standardness, fee estimate)", () => {
  beforeAll(() => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
  });

  it("the same operations give the same verdicts, error texts, entries, fee estimates and template candidates", async () => {
    const node = await kaspadMempoolTarget(k, { label: "mempool", unsafeRpc: true });
    let nodeLog: unknown[];
    try {
      nodeLog = await runMempoolScenario(node, () => kaspadMempoolTarget(k, { label: "mempool-safe" }));
    } finally {
      await node.close();
    }
    const sim = simMempoolTarget(true);
    let simLog: unknown[];
    try {
      simLog = await runMempoolScenario(sim, async () => simMempoolTarget(false));
    } finally {
      await sim.close();
    }
    expect(nodeLog.length).toBeGreaterThan(60);
    // record by record, so a difference names its operation
    for (let i = 0; i < nodeLog.length; i++) expect(simLog[i]).toEqual(nodeLog[i]);
    expect(simLog.length).toBe(nodeLog.length);
  }, 600_000);
});
