import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { cliDist } from "./first-contact-helpers.js";
import { hermeticChildEnv, assertHermeticPreloadActive } from "./hermetic-child.js";
import { startDecoy, attemptsIn, type Decoy } from "./helpers/mainnet-decoy.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

/*
 * HardKAS 1.0.2 · MAINNET READ-ONLY, the built CLI (the owner's decision of 2026-12-13). Every way `hardkas tx send` can
 * be pointed at mainnet (a signed file that says so, --network in any spelling, the workspace's own network, the
 * --from/--to shortcut) ends MAINNET_BROADCAST_DISABLED in the JSON envelope, with a failure exit, before the node the
 * workspace names for mainnet is contacted: a loopback decoy counts every TCP connection and the hermetic preload logs
 * every attempt. The sends' code is kept and its tests run in the internal validation profile
 * (node scripts/mainnet-sends-validation.mjs), where these are skipped; the packed tarballs are checked the same way
 * (scripts/check-packaging-smoke.mjs, step 7).
 */

const made: string[] = [];
const decoys: Decoy[] = [];
const logs = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ro-logs-"));
made.push(logs);
const DENY = "16110,16210,17110,17210,18110,18210,18211";
let n = 0;

interface Run {
  exit: number | null;
  stdout: string;
  stderr: string;
  log: string;
}

function cli(args: string[], cwd: string): Promise<Run> {
  const log = path.join(logs, `${++n}.net.log`);
  const env = hermeticChildEnv(log, { HARDKAS_HERMETIC_DENY_PORTS: DENY, DOCKER_HOST: "tcp://127.0.0.1:9" });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliDist, ...args], { cwd, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 150_000);
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("close", (exit) => {
      clearTimeout(timer);
      resolve({ exit, stdout, stderr, log });
    });
    child.stdin.end();
  });
}

const envelopeCode = (r: Run): string | undefined => {
  for (const chunk of r.stdout.trim().split(/\r?\n(?=\{)/)) {
    try {
      const d = JSON.parse(chunk.slice(chunk.indexOf("{"), chunk.lastIndexOf("}") + 1));
      if (d?.ok === false && typeof d.code === "string") return d.code;
    } catch {
      // a human line
    }
  }
  return undefined;
};

const brief = (r: Run, d: Decoy) => JSON.stringify({ exit: r.exit, code: envelopeCode(r), decoy: { connections: d.connections, methods: d.methods }, stdout: r.stdout.slice(-900), stderr: r.stderr.slice(-500) });

function mainnetWorkspace(label: string, url: string): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `hk-ro-${label}-`));
  made.push(ws);
  fs.mkdirSync(path.join(ws, ".hardkas"));
  const cfg = {
    experimental: true,
    network: { allowPublic: true },
    networks: { mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: url, allowMainnet: true } },
    execution: { default: "mainnet", targets: { mainnet: { mode: "rpc", domain: "kaspa-l1", network: "mainnet", networkConfig: "mainnet" } } }
  };
  fs.writeFileSync(path.join(ws, "hardkas.config.ts"), `export default ${JSON.stringify(cfg, null, 2)};\n`);
  // a signed artifact that says mainnet: never valid, the refusal under test comes first
  fs.writeFileSync(path.join(ws, "signed.json"), JSON.stringify({ schema: "hardkas.signedTx", networkId: "mainnet", execution: { mode: "rpc", network: "mainnet" } }));
  return ws;
}

beforeAll(() => {
  assertHermeticPreloadActive();
});
afterAll(async () => {
  for (const d of decoys) await d.close();
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

describe.runIf(!MAINNET_TRANSACTIONS_ENABLED)("HardKAS 1.0.2 · the built CLI sends nothing on mainnet", () => {
  it("tx send: a signed mainnet file, --network in any spelling, the workspace's own network, the shortcut → MAINNET_BROADCAST_DISABLED; the mainnet node is never contacted", async () => {
    const d = await startDecoy("mainnet");
    decoys.push(d);
    const ws = mainnetWorkspace("send", d.url);
    const cases: string[][] = [
      ["tx", "send", "signed.json", "--yes", "--json"],
      ["tx", "send", "signed.json", "--json"],
      ...["mainnet", "MAINNET", "kaspa-mainnet", "kaspa"].map((spelling) => ["tx", "send", "signed.json", "--network", spelling, "--yes", "--json"]),
      ["tx", "send", "--from", "alice", "--to", "bob", "--amount", "1", "--network", "mainnet", "--yes", "--json"],
      ["tx", "send", "--from", "alice", "--to", "bob", "--amount", "1", "--yes", "--json"]
    ];
    for (const argv of cases) {
      const r = await cli(argv, ws);
      expect(envelopeCode(r), `${argv.join(" ")} ${brief(r, d)}`).toBe("MAINNET_BROADCAST_DISABLED");
      expect(r.exit, brief(r, d)).not.toBe(0);
      const net = attemptsIn(r.log, d.port);
      expect(net.toPort, brief(r, d)).toBe(0);
      expect(net.refused, brief(r, d)).toEqual([]);
    }
    expect(d.connections).toBe(0);
    expect(d.methods).toEqual([]);
  });
});
