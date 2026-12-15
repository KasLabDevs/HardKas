// Scratch recorder: the difficulty scenario on an isolated node; prints the simulator's differences and, with
// REC_WRITE=1, writes the hermetic fixture.
import { it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { OUT, FIXTURES } from "./paths";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { runDifficultyScenario, compareDifficultyWithSim, difficultyRecordToJson, difficultyRecordFromJson } from "../../packages/simulator/test/helpers/difficulty-scenario";

(globalThis as any).WebSocket = WebSocket;

it("records", async () => {
  const k: any = loadManagedKaspaWasmSync();
  const rec = await runDifficultyScenario(k);
  const json = difficultyRecordToJson(rec);
  fs.writeFileSync(path.join(OUT, "difficulty-node.json"), JSON.stringify(json, null, 1));
  console.log("blocks", rec.blocks.length, "virtual", JSON.stringify(rec.virtual));
  console.log("bits", [...new Set(rec.blocks.map((b) => b.bits.toString(16)))].join(" "));
  console.log("refused", JSON.stringify({ ...rec.refused, answer: rec.refused.answer.slice(0, 200) }));
  const diffs = compareDifficultyWithSim(difficultyRecordFromJson(json));
  console.log("DIFFS", diffs.length);
  for (const d of diffs.slice(0, 30)) console.log("DIFF", d.slice(0, 300));
  const off = compareDifficultyWithSim(difficultyRecordFromJson(json), {});
  console.log("CONTROL (default params) DIFFS", off.length);
  if (process.env.REC_WRITE === "1") {
    fs.writeFileSync(
      path.join(FIXTURES, "rusty-kaspad-v2.1.0-simnet-difficulty.json"),
      JSON.stringify({ source: "an isolated rusty-kaspad v2.1.0 simnet node (kaspanet/rusty-kaspad:v2.1.0, --override-params-file)", scenario: "packages/simulator/test/helpers/difficulty-scenario.ts", record: json }) + "\n"
    );
  }
}, 900_000);
