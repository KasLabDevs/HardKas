import { describe, it, expect, beforeAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { runSeqScenario, compareSeqWithSim } from "./helpers/seq-commit-scenario.js";

/*
 * KIP-21 sequencing commitment and OpChainblockSeqCommit parity of the simulator with rusty-kaspad v2.1.0, live (simnet
 * level: needs Docker; it FAILS, never skips, when no node can be started). The scenario of
 * helpers/seq-commit-scenario.ts runs on an isolated node with a small finality depth (--override-params-file); its DAG
 * is replayed through the simulator, which must compute every chain block's accepted_id_merkle_root and the template's
 * as the node and give the node's verdict and text for the opcode's six spends. The hermetic twin is
 * seq-commit-node-fixture.test.ts.
 */

let k: any;

describe("KIP-21 sequencing commitment parity: simulator vs rusty-kaspad v2.1.0 simnet, live", () => {
  beforeAll(() => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
  });

  it("every chain block's commitment, the template's and the opcode's verdicts agree with the node", async () => {
    const rec = await runSeqScenario(k);
    expect(rec.vectors.filter((v) => v.ok).map((v) => v.tag)).toEqual(["OK"]);
    expect(compareSeqWithSim(rec)).toEqual([]);
  }, 900_000);
});
