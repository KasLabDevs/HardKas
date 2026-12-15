#!/usr/bin/env node
// INTERNAL VALIDATION PROFILE of the mainnet sends (2026-12-13). Not the release gate; it packs nothing.
//
// HardKAS 1.0.2 reads mainnet and signs and sends nothing there. The code of the sends (the one door, the wallet route
// and their checks) is kept, and this runs its suites with the switches on, inside the test run only:
//   1. puts back the built chunks a previous run left on (it was interrupted), then requires the built switches off;
//   2. keeps a copy of the built chunks of @hardkas/core and @hardkas/sdk that define the switches, and a record of them
//      (node_modules/.cache/hardkas/mainnet-sends-validation/), then turns those definitions on;
//   3. runs vitest.mainnet-sends.config.ts under the hermetic gate (scripts/gate-hermetic.mjs: no network but loopback,
//      Docker unreachable, a private HARDKAS_HOME): the test files that gate tests on MAINNET_TRANSACTIONS_ENABLED, with
//      the switches loaded on from the sources too, against their own loopback stand-in nodes;
//   4. puts the original chunks back, byte for byte, and checks the built switches are off again.
// While a run is in progress the built packages have the switches on: nothing must pack them then. The release path
// rebuilds every published dist/ from the sources (pnpm release:build) and checks the packed tarballs refuse a mainnet
// signature and send (scripts/check-packaging-smoke.mjs), so a chunk left on cannot reach a tarball through it.
//
// Usage: node scripts/mainnet-sends-validation.mjs [--home <dir>] [-- <vitest args>]
//   --home <dir>   HARDKAS_HOME to copy for the run (one where `hardkas toolchain install kaspa-wasm` ran), as for the
//                  canonical hermetic gate. Without it the home is empty and the kaspa-wasm suites fail on purpose.
// Exit: vitest's exit code (1 also when the chunks could not be put back, or the hermetic gate saw a network attempt).
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SWITCH_DISTS, distSwitchChunks, distSwitchState, gatedTestFiles, sendsOnChunk } from "./mainnet-sends-profile.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GATE = path.join(ROOT, "scripts", "gate-hermetic.mjs");
const CACHE = path.join(ROOT, "node_modules", ".cache", "hardkas", "mainnet-sends-validation");
const RECORD = path.join(CACHE, "record.json");
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const argv = process.argv.slice(2);
const gateArgs = [];
const vitestArgs = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--home") gateArgs.push("--home", path.resolve(argv[++i] ?? ""));
  else if (argv[i] === "--") vitestArgs.push(...argv.slice(i + 1)), (i = argv.length);
  else {
    console.error(`mainnet-sends-validation: unknown argument '${argv[i]}'. Usage: node scripts/mainnet-sends-validation.mjs [--home <dir>] [-- <vitest args>]`);
    process.exit(2);
  }
}

/** Puts back the chunks a record names, checks them, and removes the record. Returns whether there was one. */
function restoreFromRecord() {
  if (!fs.existsSync(RECORD)) return false;
  const record = JSON.parse(fs.readFileSync(RECORD, "utf8"));
  for (const f of record.files) {
    const original = fs.readFileSync(path.join(CACHE, f.backup));
    if (sha256(original) !== f.sha256) throw new Error(`mainnet-sends-validation: the kept copy of ${f.file} does not match its record; rebuild @hardkas/core and @hardkas/sdk (pnpm build).`);
    fs.writeFileSync(path.join(ROOT, f.file), original);
  }
  for (const f of record.files) {
    if (sha256(fs.readFileSync(path.join(ROOT, f.file))) !== f.sha256) throw new Error(`mainnet-sends-validation: ${f.file} could not be put back.`);
  }
  fs.rmSync(CACHE, { recursive: true, force: true });
  return true;
}

// a run stopped with Ctrl+C or a kill still puts the chunks back (spawnSync returns once the child ends)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => console.error(`mainnet-sends-validation: ${signal}; the built chunks are put back when the run ends.`));

console.log("mainnet-sends-validation: INTERNAL VALIDATION PROFILE (mainnet signing and sending on inside this test run only; not the release gate; nothing is packed)");
if (restoreFromRecord()) console.log("mainnet-sends-validation: put back the built chunks a previous, interrupted run had left on");
const before = distSwitchState(ROOT);
if (before !== "off") {
  console.error("mainnet-sends-validation: the built switches are on and no run left a record of them: rebuild @hardkas/core and @hardkas/sdk (pnpm build).");
  process.exit(1);
}
const gated = gatedTestFiles(ROOT);
if (gated.length === 0) {
  console.error("mainnet-sends-validation: no test file gates tests on MAINNET_TRANSACTIONS_ENABLED: nothing to validate.");
  process.exit(1);
}

const chunks = distSwitchChunks(ROOT);
fs.mkdirSync(CACHE, { recursive: true });
const record = { startedAt: new Date().toISOString(), files: [] };
for (const chunk of chunks) {
  const bytes = fs.readFileSync(path.join(ROOT, chunk.file));
  const backup = `${sha256(Buffer.from(chunk.file)).slice(0, 16)}.orig`;
  fs.writeFileSync(path.join(CACHE, backup), bytes);
  record.files.push({ file: chunk.file, sha256: sha256(bytes), backup });
}
// the record exists before anything is changed, so an interrupted run is always put back by the next one
fs.writeFileSync(RECORD, JSON.stringify(record, null, 2));

let code = 1;
try {
  for (const chunk of chunks) {
    const names = SWITCH_DISTS.find((d) => d.dir === chunk.dir).names.filter((n) => chunk.defs[n]);
    fs.writeFileSync(path.join(ROOT, chunk.file), sendsOnChunk(chunk.text, names));
  }
  const on = distSwitchState(ROOT);
  if (on !== "on") throw new Error(`mainnet-sends-validation: the built switches did not turn on (${on}).`);
  console.log(`mainnet-sends-validation: built switches on in ${chunks.map((c) => c.file).join(", ")}`);
  console.log(`mainnet-sends-validation: ${gated.length} test files gate tests on MAINNET_TRANSACTIONS_ENABLED:\n  ${gated.join("\n  ")}`);
  const r = spawnSync(process.execPath, [GATE, ...gateArgs, "--", "--config", "vitest.mainnet-sends.config.ts", ...vitestArgs], { cwd: ROOT, stdio: "inherit" });
  code = r.status ?? 1;
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  code = 1;
} finally {
  try {
    restoreFromRecord();
    const after = distSwitchState(ROOT);
    if (after !== "off") throw new Error(`mainnet-sends-validation: the built switches are ${after} after the run.`);
    console.log("mainnet-sends-validation: the built chunks are back as they were (switches off)");
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error("mainnet-sends-validation: REBUILD @hardkas/core AND @hardkas/sdk (pnpm build) BEFORE PACKING ANYTHING.");
    code = 1;
  }
}
process.exit(code);
