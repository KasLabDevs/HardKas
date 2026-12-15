#!/usr/bin/env node
// Runs the canonical gate (vitest.config.ts) hermetically:
//   - a private HARDKAS_HOME (a copy of --home, or empty), never the user's ~/.hardkas
//   - Docker unreachable (DOCKER_HOST points at a closed loopback port)
//   - no non-loopback network: every Node process preloads scripts/hermetic/no-network-preload.cjs
//   - no external-node or integration switches inherited from the shell
//   - loopback connections to the canonical Kaspa wRPC ports refused by default (HK-06 / CA-EV-03): the result must
//     not depend on a kaspad (or a simulator) that happens to listen on this machine
// It fails if vitest fails, and also if any process tried to reach a
// non-loopback host, even when every test passed. Each such attempt is printed
// with the test that made it (directly or through a child process), the process and the call site.
//
// Usage: node scripts/gate-hermetic.mjs [--home <dir>] [--keep-home] [--deny-ports a,b | --allow-local-node-ports] [-- <vitest args>]
//   --home <dir>       HARDKAS_HOME to copy (e.g. one where `hardkas toolchain install kaspa-wasm` ran).
//                      Without it the home is empty and every toolchain-dependent suite fails on purpose.
//   --deny-ports a,b   Loopback ports to refuse. Default: 16210,17210,18210,18211 (the managed localnet's gRPC,
//                      Borsh wRPC and JSON wRPC ports, and 18211, the port some suites fall back to); an explicit
//                      list replaces it.
//   --allow-local-node-ports  Refuse no loopback port (diagnosis only: a gate run this way is not the release gate).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRELOAD = path.join(ROOT, "scripts", "hermetic", "no-network-preload.cjs");
const VITEST = path.join(ROOT, "node_modules", "vitest", "vitest.mjs");

const argv = process.argv.slice(2);
let sourceHome;
let keepHome = false;
// HK-06 / CA-EV-03: the audited gate run (2026-11-06) had no --deny-ports and logged 82 connections to 127.0.0.1:18210.
// A gate whose verdict changes with the owner's localnet is not hermetic, so the canonical ports are refused by default.
const DEFAULT_DENY_PORTS = "16210,17210,18210,18211";
let denyPorts = DEFAULT_DENY_PORTS;
const vitestArgs = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--home") sourceHome = path.resolve(argv[++i]);
  else if (argv[i] === "--keep-home") keepHome = true;
  else if (argv[i] === "--deny-ports") denyPorts = argv[++i] ?? "";
  else if (argv[i] === "--allow-local-node-ports") denyPorts = "";
  else if (argv[i] === "--") vitestArgs.push(...argv.slice(i + 1)), (i = argv.length);
  else vitestArgs.push(argv[i]);
}

const home = mkdtempSync(path.join(os.tmpdir(), "hardkas-hermetic-home-"));
if (sourceHome) {
  if (!existsSync(sourceHome)) {
    console.error(`gate-hermetic: --home ${sourceHome} does not exist`);
    process.exit(2);
  }
  cpSync(sourceHome, home, { recursive: true });
}
const networkLog = path.join(home, "hermetic-network.log");
// Child processes started during the run and the test that started them (see no-network-preload.cjs): with it a
// refused attempt made by a child process is reported with its test.
const spawnLog = path.join(home, "hermetic-spawn.log");

const env = { ...process.env };
for (const name of ["KASPA_SIMNET_WRPC_URL", "KASPAD_BIN", "HARDKAS_DEV_SERVER_URL", "HARDKAS_ESCROW_INTEGRATION", "HARDKAS_DEV_TOKEN", "DOCKER_CONTEXT"]) {
  delete env[name];
}
env.HARDKAS_HOME = home;
env.HARDKAS_HERMETIC_LOG = networkLog;
env.HARDKAS_HERMETIC_SPAWN_LOG = spawnLog;
env.HARDKAS_HERMETIC_TRACE = process.env.HARDKAS_HERMETIC_TRACE ?? "1";
env.DOCKER_HOST = "tcp://127.0.0.1:1"; // nothing listens there: every docker CLI call fails fast
if (denyPorts) env.HARDKAS_HERMETIC_DENY_PORTS = denyPorts;
// Forward slashes: Node treats backslashes inside a quoted NODE_OPTIONS value as escapes.
env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --require="${PRELOAD.split(path.sep).join("/")}"`.trim();

console.log(`gate-hermetic: HARDKAS_HOME=${home}${sourceHome ? ` (copy of ${sourceHome})` : " (empty)"}`);
console.log(`gate-hermetic: DOCKER_HOST=${env.DOCKER_HOST}; preload=${PRELOAD}; denied loopback ports=${denyPorts || "none (--allow-local-node-ports: not the release gate)"}`);
console.log(`gate-hermetic: vitest run ${vitestArgs.join(" ")}`);

const started = Date.now();
const result = spawnSync(process.execPath, [VITEST, "run", ...vitestArgs], { cwd: ROOT, env, stdio: "inherit" });
const seconds = Math.round((Date.now() - started) / 1000);

// One record per line: time, kind, target, then `key=value` fields (pid, ppid, child, test, argv) and the call site.
function parseRecords(file) {
  if (!existsSync(file)) return [];
  const records = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    const [time, kind, target, ...rest] = line.split("\t");
    const entry = { time, kind: kind ?? "", target: target ?? "", pid: "", ppid: "", child: "", test: "", argv: "", site: "" };
    for (const field of rest) {
      const m = /^(pid|ppid|child|test|argv)=(.*)$/.exec(field);
      if (m) entry[m[1]] = m[2];
      else entry.site = field;
    }
    records.push(entry);
  }
  return records;
}

const network = parseRecords(networkLog);
const spawns = parseRecords(spawnLog);

// The test behind an attempt. A vitest worker names its own test. A child process (a CLI a test started) has none:
// its ancestors are followed, and the nearest one that named a test at or before that moment gives it.
const parentOf = new Map();
for (const entry of [...network, ...spawns]) {
  if (entry.pid && entry.ppid && !parentOf.has(entry.pid)) parentOf.set(entry.pid, entry.ppid);
  if (entry.kind === "SPAWN" && entry.child && entry.pid && !parentOf.has(entry.child)) parentOf.set(entry.child, entry.pid);
}
function testBehind(entry) {
  if (entry.test) return entry.test;
  let pid = entry.ppid || parentOf.get(entry.pid);
  for (let hop = 0; pid && hop < 8; hop++) {
    let best;
    for (const other of [...spawns, ...network]) {
      if (other.pid !== pid || !other.test || other.time > entry.time) continue;
      if (!best || other.time > best.time) best = other;
    }
    if (best) return `${best.test} (through a child process)`;
    pid = parentOf.get(pid);
  }
  return "";
}

const refused = [];
const deniedPorts = new Map();
const loopback = new Map();
for (const entry of network) {
  if (entry.kind === "REFUSED_LOOPBACK_PORT") deniedPorts.set(entry.target, (deniedPorts.get(entry.target) ?? 0) + 1);
  else if (entry.kind.startsWith("REFUSED")) refused.push(entry);
  else loopback.set(entry.target, (loopback.get(entry.target) ?? 0) + 1);
}

console.log(`\ngate-hermetic: vitest exit ${result.status ?? `signal ${result.signal}`} after ${seconds}s`);
console.log(`gate-hermetic: non-loopback attempts (each one fails the gate): ${refused.length}`);
// Each distinct attempt once, with who made it: the test, the process and the call site.
const attempts = new Map();
for (const entry of refused) {
  const test = testBehind(entry);
  const key = [entry.kind, entry.target, test, entry.argv, entry.site].join("\t");
  const seen = attempts.get(key);
  if (seen) seen.count++;
  else attempts.set(key, { entry, test, count: 1 });
}
for (const { entry, test, count } of attempts.values()) {
  console.log(`  ${entry.kind} ${entry.target}${count > 1 ? ` x${count}` : ""}`);
  console.log(`    test: ${test || "not known (no vitest worker in this process's ancestry named one)"}`);
  console.log(`    process: pid ${entry.pid || "?"}${entry.ppid ? ` (parent ${entry.ppid})` : ""}${entry.argv ? `: ${entry.argv}` : ""}`);
  if (entry.site) console.log(`    call site: ${entry.site}`);
}
if (denyPorts) {
  console.log(`gate-hermetic: attempts on denied loopback ports (expected when code probes a local service; the gate must pass without it):`);
  for (const [target, count] of [...deniedPorts.entries()].sort()) console.log(`  ${target} x${count}`);
}
console.log(`gate-hermetic: loopback connection targets (review for dependencies on local services):`);
for (const [target, count] of [...loopback.entries()].sort()) console.log(`  ${target} x${count}`);

if (!keepHome) rmSync(home, { recursive: true, force: true });
else console.log(`gate-hermetic: kept HARDKAS_HOME at ${home}`);

if (result.status !== 0) process.exit(result.status ?? 1);
if (refused.length > 0) {
  console.error("gate-hermetic: FAIL — the gate passed but some process tried to reach a non-loopback host");
  process.exit(1);
}
console.log("gate-hermetic: PASS");
