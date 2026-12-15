import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { cliDist } from "./first-contact-helpers.js";
import { hermeticChildEnv, assertHermeticPreloadActive } from "./hermetic-child.js";
import { startDecoy, attemptsIn, type Decoy } from "./helpers/mainnet-decoy.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 180_000 });

// -----------------------------------------------------------------------------
// FINDINGS-CHECK 2026-12-02 · `tx send` (both modes) decided its --yes exemption by the NAME given: `--network simnet` in
// the shortcut, the artifact's networkId in signed mode. Every other broadcasting command decides it by what the name
// DECLARES in hardkas.config.ts (requireBroadcastConfirmation). A config whose "simnet" entry declares testnet-10 then
// sent on testnet-10 without --yes. Now: TX_SEND_CONFIRMATION_REQUIRED (exit 3, network testnet-10), before any node is
// contacted. Also --network simnet with a --target on testnet-10. Hermetic: the "node" is a loopback decoy that counts
// TCP connections; throwaway keys, nothing funded, nothing sent.
// -----------------------------------------------------------------------------

const made: string[] = [];
const decoys: Decoy[] = [];
const logs = fs.mkdtempSync(path.join(os.tmpdir(), "hk-declared-yes-logs-"));
made.push(logs);
const DENY = "16110,16210,17110,17210,18110,18210,18211";
const KEY = "22".repeat(32);
const BOB_KEY = "33".repeat(32);
let ALICE = "";
let BOB = "";
let n = 0;

interface Run {
  exit: number | null;
  stdout: string;
  stderr: string;
  log: string;
}

async function cli(args: string[], cwd: string): Promise<Run> {
  const log = path.join(logs, `${++n}.net.log`);
  const env = hermeticChildEnv(log, { NO_COLOR: "1", HARDKAS_HERMETIC_DENY_PORTS: DENY, DOCKER_HOST: "tcp://127.0.0.1:9", HK_DY_KEY: KEY, HK_DY_BOB_KEY: BOB_KEY });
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

const lastJson = (stdout: string): any => {
  const chunks = stdout.trim().split(/\r?\n(?=\{)/);
  for (let i = chunks.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(chunks[i]!);
    } catch {
      /* next */
    }
  }
  return undefined;
};
const brief = (r: Run, d: Decoy) => JSON.stringify({ exit: r.exit, decoy: { connections: d.connections, methods: d.methods }, stdout: r.stdout.slice(-1500), stderr: r.stderr.slice(-600) });

function workspace(label: string, cfg: Record<string, unknown>): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `hk-declared-yes-${label}-`));
  made.push(ws);
  fs.mkdirSync(path.join(ws, ".hardkas"));
  fs.writeFileSync(path.join(ws, "hardkas.config.ts"), `export default ${JSON.stringify(cfg, null, 2)};\n`);
  return ws;
}

/** A workspace whose "simnet" entry is really testnet-10 (its node: the decoy), and a testnet-10 target. */
const aliasedCfg = (url: string) => ({
  defaultNetwork: "testnet-10",
  experimental: true,
  network: { allowPublic: true },
  execution: { default: "tn", targets: { tn: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
  networks: {
    simnet: { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: url },
    "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: url }
  },
  accounts: {
    alice: { kind: "kaspa", network: "testnet-10", address: ALICE, privateKeyEnv: "HK_DY_KEY" },
    bob: { kind: "kaspa", network: "testnet-10", address: BOB, privateKeyEnv: "HK_DY_BOB_KEY" }
  }
});

beforeAll(async () => {
  assertHermeticPreloadActive();
  const core: any = await import("@hardkas/core");
  const k = core.loadManagedKaspaWasmSync();
  ALICE = String(new k.PrivateKey(KEY).toPublicKey().toAddress("testnet-10").toString());
  BOB = String(new k.PrivateKey(BOB_KEY).toPublicKey().toAddress("testnet-10").toString());
});
afterAll(async () => {
  for (const d of decoys) await d.close();
  for (const p of made) fs.rmSync(p, { recursive: true, force: true });
});

describe("FINDINGS-CHECK 2026-12-02 · tx send asks --yes by the network a name declares, not by the name", () => {
  it("DY-1 shortcut: --network simnet whose config entry declares testnet-10 is TX_SEND_CONFIRMATION_REQUIRED (exit 3, testnet-10), no node contacted", async () => {
    const d = await startDecoy("testnet-10");
    decoys.push(d);
    const ws = workspace("alias", aliasedCfg(d.url));
    const r = await cli(["tx", "send", "--from", "alice", "--to", "bob", "--amount", "1", "--network", "simnet", "--json"], ws);
    const env = lastJson(r.stdout);
    expect({ exit: r.exit, code: env?.code, outcome: env?.outcome, network: env?.network }, brief(r, d)).toEqual({
      exit: 3,
      code: "TX_SEND_CONFIRMATION_REQUIRED",
      outcome: "not_executed",
      network: "testnet-10"
    });
    expect(d.connections, brief(r, d)).toBe(0);
    expect(attemptsIn(r.log, d.port).toPort).toBe(0);
    expect(fs.existsSync(path.join(ws, ".hardkas", "artifacts")) ? fs.readdirSync(path.join(ws, ".hardkas", "artifacts")) : []).toEqual([]);
  });

  it("DY-2 shortcut: --network simnet with --target on testnet-10 asks --yes too (the target's network counts)", async () => {
    const d = await startDecoy("testnet-10");
    decoys.push(d);
    const cfg: any = aliasedCfg(d.url);
    cfg.networks.simnet = { kind: "kaspa-node", network: "simnet", rpcUrl: "ws://127.0.0.1:9" };
    const ws = workspace("target", cfg);
    const r = await cli(["tx", "send", "--from", "alice", "--to", "bob", "--amount", "1", "--network", "simnet", "--target", "tn", "--json"], ws);
    expect({ exit: r.exit, code: lastJson(r.stdout)?.code }, brief(r, d)).toEqual({ exit: 3, code: "TX_SEND_CONFIRMATION_REQUIRED" });
    expect(d.connections).toBe(0);
  });
});
