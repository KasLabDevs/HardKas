// Recorder (REC_FILE=record-depth.ts): the merge depth / finality scenario on two isolated nodes; prints the
// simulator's differences and, with REC_WRITE=1, writes the hermetic fixture.
import { it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { OUT, FIXTURES } from "./paths";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { runDepthScenario, compareDepthWithSim, depthRecordToJson, depthRecordFromJson } from "../../packages/simulator/test/helpers/depth-scenario";

(globalThis as any).WebSocket = WebSocket;

it("records", async () => {
  const k: any = loadManagedKaspaWasmSync();
  const rec = await runDepthScenario(k);
  const json = depthRecordToJson(rec);
  fs.writeFileSync(path.join(OUT, "depth-node.json"), JSON.stringify(json, null, 1));
  console.log("checkpoints", JSON.stringify(rec.checkpoints));
  console.log("refused", JSON.stringify(rec.refused));
  console.log("x", rec.branches.x.length, "y", rec.branches.y.length, "blocks", rec.blocks.length);
  const diffs = compareDepthWithSim(depthRecordFromJson(json));
  console.log("DIFFS", diffs.length);
  for (const d of diffs.slice(0, 30)) console.log("DIFF", d);
  if (process.env.REC_WRITE === "1") {
    fs.writeFileSync(
      path.join(FIXTURES, "rusty-kaspad-v2.1.0-simnet-depth-finality.json"),
      JSON.stringify({ source: "two isolated rusty-kaspad v2.1.0 simnet nodes (kaspanet/rusty-kaspad:v2.1.0, --override-params-file)", scenario: "packages/simulator/test/helpers/depth-scenario.ts", record: json }) + "\n"
    );
  }
}, 900_000);
