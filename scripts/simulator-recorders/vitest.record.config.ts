// Runs one recorder of this folder with the simulator package's sources. Not part of any gate: nothing includes it.
// REC_FILE names the recorder (default record-mempool.ts). Needs Docker (an isolated rusty-kaspad v2.1.0 simnet node).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: path.dirname(fileURLToPath(import.meta.url)),
    include: [process.env.REC_FILE ?? "record-mempool.ts"],
    pool: "forks",
    fileParallelism: false,
    testTimeout: 600000,
    hookTimeout: 600000
  }
});
