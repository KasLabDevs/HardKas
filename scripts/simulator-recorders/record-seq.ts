// Recorder (REC_FILE=record-seq.ts): runs the seq-commit scenario on an isolated node, writes the record, prints the
// replay diffs and, with REC_WRITE=1, writes the hermetic fixture. SEQ_REPLAY_ONLY=1 reuses the last record (no node).
import { it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { OUT, FIXTURES } from "./paths";
import { runSeqScenario, seqRecordToJson, seqRecordFromJson, compareSeqWithSim, SEQ_PARAMS } from "../../packages/simulator/test/helpers/seq-commit-scenario";

(globalThis as any).WebSocket = WebSocket;
const RECORD = path.join(OUT, "seq-node.json");

it("record", async () => {
  if (!process.env.SEQ_REPLAY_ONLY) {
    const k: any = loadManagedKaspaWasmSync();
    const rec = await runSeqScenario(k);
    fs.writeFileSync(RECORD, JSON.stringify(seqRecordToJson(rec), null, 1));
  }
  const json = JSON.parse(fs.readFileSync(RECORD, "utf8"));
  const rec = seqRecordFromJson(json);
  console.log("blocks", rec.blocks.length, "chain", rec.blocks.filter((b) => b.isChainBlock).length);
  console.log("vectors", JSON.stringify(rec.vectors.map((v) => ({ tag: v.tag, ok: v.ok, error: v.error }))));
  const diffs = compareSeqWithSim(rec);
  console.log("DIFFS", diffs.length, JSON.stringify(diffs.slice(0, 15), null, 1));
  const ctrlF = compareSeqWithSim(rec, { ...SEQ_PARAMS, finalityDepth: 40 });
  console.log("CONTROL finality 40:", ctrlF.length);
  const chainIdx = rec.blocks.findIndex((b, i) => i > 150 && b.isChainBlock);
  const ctrlC = compareSeqWithSim(rec, SEQ_PARAMS, { corruptBlock: chainIdx });
  console.log("CONTROL corrupt", chainIdx, ":", ctrlC.length, JSON.stringify(ctrlC.slice(0, 3)));
  if (process.env.REC_WRITE === "1") {
    // the fixture is the record as written above, under a source line; its date is the day the record was written
    const day = fs.statSync(RECORD).mtime.toISOString().slice(0, 10);
    const source = `rusty-kaspad v2.1.0 simnet, isolated node, --override-params-file merge_depth 12 finality_depth 30 coinbase_maturity 100 (test/helpers/seq-commit-scenario.ts), recorded ${day}`;
    fs.writeFileSync(path.join(FIXTURES, "rusty-kaspad-v2.1.0-simnet-seq-commit.json"), JSON.stringify({ source, record: json }) + "\n");
  }
}, 900_000);
