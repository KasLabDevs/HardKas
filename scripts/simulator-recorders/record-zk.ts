// Recorder (REC_FILE=record-zk.ts): runs a ZK precompile scenario on the simulator and (REC_NODE=1) on an isolated
// rusty-kaspad v2.1.0, prints both logs' differences and, with REC_WRITE=1, writes the node log as the hermetic fixture.
// REC_ZK=r0 records the RISC Zero succinct scenario (tag 0x21) instead of the Groth16 one (tag 0x20).
import { it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { OUT, FIXTURES } from "./paths";
import { kaspadMempoolTarget } from "../../packages/simulator/test/helpers/kaspad-node";
import { simMempoolTarget } from "../../packages/simulator/test/helpers/mempool-scenario";
import { runZkScenario } from "../../packages/simulator/test/helpers/zk-scenario";
import { runZkR0Scenario } from "../../packages/simulator/test/helpers/zk-r0-scenario";

(globalThis as any).WebSocket = WebSocket;
const R0 = process.env.REC_ZK === "r0";
const run = R0 ? runZkR0Scenario : runZkScenario;
const name = R0 ? "zk-r0" : "zk";
const fixture = R0 ? "rusty-kaspad-v2.1.0-simnet-zk-r0-succinct.json" : "rusty-kaspad-v2.1.0-simnet-zk-precompile.json";
const scenario = R0 ? "packages/simulator/test/helpers/zk-r0-scenario.ts" : "packages/simulator/test/helpers/zk-scenario.ts";

it("records", async () => {
  const sim = simMempoolTarget(false);
  let simLog: unknown[];
  try {
    simLog = await run(sim);
  } finally {
    await sim.close();
  }
  fs.writeFileSync(path.join(OUT, `${name}-sim.json`), JSON.stringify(simLog, null, 1));
  if (process.env.REC_NODE !== "1") return;
  const k: any = loadManagedKaspaWasmSync();
  const node = await kaspadMempoolTarget(k, { label: `rec-${name}` });
  let nodeLog: unknown[];
  try {
    nodeLog = await run(node);
  } finally {
    await node.close();
  }
  fs.writeFileSync(path.join(OUT, `${name}-node.json`), JSON.stringify(nodeLog, null, 1));
  for (let i = 0; i < Math.max(nodeLog.length, simLog.length); i++) {
    const a = JSON.stringify(nodeLog[i]);
    const b = JSON.stringify(simLog[i]);
    if (a !== b) console.log(`DIFF ${i}\n node ${a}\n sim  ${b}`);
  }
  if (process.env.REC_WRITE === "1") {
    fs.writeFileSync(
      path.join(FIXTURES, fixture),
      JSON.stringify({ source: "rusty-kaspad v2.1.0 simnet (kaspanet/rusty-kaspad:v2.1.0, Borsh RPC), isolated container", scenario, log: nodeLog }, null, 1) + "\n"
    );
  }
}, 900_000);
