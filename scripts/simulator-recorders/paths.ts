// Where the recorders read and write, relative to this file (no machine paths): raw records go to the git-ignored
// .tmp/dag-parity/out, fixtures to the simulator's test/fixtures.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, "..", "..");
export const OUT = path.join(REPO, ".tmp", "dag-parity", "out");
export const FIXTURES = path.join(REPO, "packages", "simulator", "test", "fixtures");
fs.mkdirSync(OUT, { recursive: true });
