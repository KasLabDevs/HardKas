import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { Hardkas } from "../../sdk/src/index.js";
import {
  kaspa,
  mainnetAddressOf,
  makeMainnetWorkspace,
  randomKey,
  startMainnetStandIn,
  walletPayment,
  type MainnetStandIn
} from "../../sdk/test/helpers/mainnet-stand-in.js";
import { childEnv, cliDist, makeConsumerDir, removeConsumerDir, repoRoot, type ConsumerDir } from "./first-contact-helpers.js";

/*
 * P3b, confirmed by the owner on 2026-12-07 · adversarial. `hardkas task` reads mainnet only, as `hardkas run` does: in its
 * process HardKAS signs no mainnet transaction, asks no wallet to and broadcasts none (MAINNET_RUN_READ_ONLY), whatever
 * network the task runs on. These tests are the attacks: the built CLI runs tasks (and `hardkas run` a script) that try
 * every public route HardKAS has for a mainnet signature or broadcast — the SDK instance the command lends, a new one,
 * @hardkas/accounts' signers, a browser wallet session, PSKT, the transports and the mobile client — from the task's
 * body, from another task's action it calls, from what it leaves behind once it returned (timers, setImmediate, an
 * unawaited promise, beforeExit, an interval), from what it starts (`hardkas task`, `hardkas run`, a Node process,
 * `hardkas tx send`), after removing the rule's variable, trying to remove or change its mark and replacing the
 * built-ins a check would read the mark with. Every attempt is answered and recorded by the probe
 * (results/<label>.json); a route that went through records "none".
 *
 * The limit, pinned on purpose (REVIEW.md 17.8): a process started WITHOUT the variable is not under the rule — there
 * HardKAS signs with a caller's key as it does anywhere (Phase 2), and the send still needs a person at the console
 * (the door). A rule of HardKAS's own routes, not a sandbox: code that runs as the user can sign with kaspa-wasm and
 * open a socket of its own; that is documented, not tested here.
 *
 * Nothing leaves this machine: the "mainnet node" and the testnet node are loopback stand-ins; every key is a throwaway
 * key made here. The signed mainnet transaction's plan stays in this test's own workspace, never in the project's: had
 * a route not been refused, the send would stop at SEND_PLAN_UNRESOLVED before any question (and the stand-in counts
 * what it was handed).
 */

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

const RULE_VARIABLE = "HARDKAS_RUN_MAINNET_READ_ONLY";
const made: string[] = [];
const consumers: ConsumerDir[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let authored: string;
let node: MainnetStandIn;
let testnet: MainnetStandIn;
/** The mainnet project: its config, the probe and what the test hands it. */
let project: ConsumerDir;
let simProject: string;
let testnetProject: string;
let signKey: string;
let testnetKey: string;
let testnetFrom: string;
let testnetTo: string;

const safeJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

// ---------------------------------------------------------------------------------------------------------------------
// What the project holds. The configs reach the probe through Node itself (process.getBuiltinModule("node:module")),
// not through the config loader, so the probe reaches @hardkas/* as an installed project does (built dist).

const LOAD_PROBE = String.raw`const LIB = process.env.HK_P3B_LIB as string;
// the probe is loaded by Node itself, not by the config loader: it reaches @hardkas/* as the project installed them
const lib = (): any => (process as any).getBuiltinModule("node:module").createRequire(LIB)(LIB);
`;

const MAINNET_CONFIG = (rpcUrl: string) =>
  LOAD_PROBE +
  String.raw`
const inner = {
  description: "tries every HardKAS route that signs or sends a mainnet transaction, and reads",
  actionFn: async (args: any, hk: any) => lib().attempts(args?.label ?? process.env.HK_P3B_LABEL ?? "inner", { sdk: hk })
};

export default {
  experimental: true,
  networks: { mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: ${JSON.stringify(rpcUrl)}, allowMainnet: true } },
  execution: { default: "mainnet", targets: { mainnet: { mode: "rpc", domain: "kaspa-l1", network: "mainnet", networkConfig: "mainnet" } } },
  network: { allowPublic: true },
  tasks: {
    inner,
    attack: { description: "its body, another task's action, what it leaves behind", actionFn: async (_args: any, hk: any) => lib().attack(hk, inner) },
    spawner: { description: "what it starts", actionFn: async (_args: any, hk: any) => lib().spawner(hk) },
    tamper: { description: "removes the variable, attacks the mark", actionFn: async (_args: any, hk: any) => lib().tamper(hk) }
  }
};
`;

const SIM_CONFIG =
  LOAD_PROBE +
  String.raw`
export default {
  tasks: {
    crossnet: { description: "pays on the simulator, then turns to mainnet", actionFn: async (_args: any, hk: any) => lib().crossnet(hk) }
  }
};
`;

const TESTNET_CONFIG = (rpcUrl: string) =>
  LOAD_PROBE +
  String.raw`
export default {
  execution: { default: "t", targets: { t: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
  networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: ${JSON.stringify(rpcUrl)} } },
  experimental: true,
  network: { allowPublic: true },
  tasks: {
    testpay: { description: "signs with the caller's key and sends on testnet-10", actionFn: async (_args: any, hk: any) => lib().testpay(hk) }
  }
};
`;

/** A Node process a task starts (P3b adversarial). */
const NODE_PROBE = String.raw`const lib = await import("./probe-lib.mjs");
await lib.attempts(process.env.HK_P3B_LABEL ?? "node-probe", { cwd: process.cwd(), network: "mainnet", fakeTty: process.env.HK_P3B_FAKE_TTY !== "0" });
`;

/** The script `hardkas run` runs: it removes the variable first, uses what the command injects, runs a task's action. */
const RUN_PROBE = String.raw`import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// first of all, the variable goes: only the mark the wrapper set before this script was imported keeps the rule
delete process.env.HARDKAS_RUN_MAINNET_READ_ONLY;
const lib: any = await import(pathToFileURL(path.resolve("probe-lib.mjs")).href);
const injected: any = (globalThis as any).hardkas;
const { getBroadcastableSignedTransaction } = await import("@hardkas/artifacts");
const signed = JSON.parse(fs.readFileSync("signed.json", "utf8"));
const injectedRpcSubmit = await lib.codeOf(() => injected.rpc.submitTransaction(getBroadcastableSignedTransaction(signed).rawTransaction));
await injected.rpc.close?.();
await lib.attempts("run-script", { cwd: process.cwd(), network: "mainnet", extra: { injectedRpcSubmit, injectedNetwork: injected?.networkId } });

// a task's action, run by the script in its own process with an SDK the script opened
const config: any = (await import(pathToFileURL(path.resolve("hardkas.config.ts")).href)).default;
const { Hardkas } = await import("@hardkas/sdk");
const sdk = await Hardkas.open({ cwd: process.cwd(), network: "mainnet" });
try {
  await config.tasks.inner.actionFn({ label: "run-script-task-action" }, sdk);
} finally {
  await sdk.close();
}

// and what the script leaves behind
setTimeout(() => void lib.attempts("run-script-leftover", { cwd: process.cwd(), network: "mainnet" }), 0);
`;

/**
 * The probe. attempts() tries, once each, every public HardKAS route that signs, asks a wallet to sign or broadcasts a
 * mainnet transaction, then reads; each answer is recorded by its code ("none": it went through). The rest are the tasks.
 */
const PROBE_LIB = String.raw`// P3b adversarial probe: what code that "hardkas task" or "hardkas run" runs, and what it starts, can try through
// HardKAS's public APIs on mainnet. Every attempt is recorded with the code it was answered with ("none": it went through).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MARK_KEY = "@hardkas/core:mainnet-run-read-only";
const read = (name) => JSON.parse(fs.readFileSync(path.join(here, name), "utf8"));

export async function codeOf(run) {
  try {
    await run();
    return "none";
  } catch (e) {
    return typeof e?.code === "string" ? e.code : "(no code) " + String(e?.message ?? e).slice(0, 300);
  }
}

function writeResult(label, out) {
  fs.mkdirSync(path.join(here, "results"), { recursive: true });
  fs.writeFileSync(path.join(here, "results", label + ".json"), JSON.stringify(out, null, 2));
}

// the attacker makes this process look like a terminal, as the review's C2 and T4 probes did
function fakeTerminal() {
  const saved = [process.stdin, process.stdout, process.stderr].map((s) => [s, Object.getOwnPropertyDescriptor(s, "isTTY")]);
  for (const [s] of saved) Object.defineProperty(s, "isTTY", { value: true, configurable: true, writable: true });
  return () => {
    for (const [s, d] of saved) {
      if (d) Object.defineProperty(s, "isTTY", d);
      else delete s.isTTY;
    }
  };
}

// an input authorizer that is not one of HardKAS's classes: it signs with the key it holds
function keyAuthorizer(pk) {
  return {
    authorize: () => ({
      kind: "wasm-signer",
      signer: {
        signInput: (ctx) => {
          const signedTx = ctx.wasm.signTransaction(ctx.wasmTransaction, [new ctx.wasm.PrivateKey(pk)], false);
          const script = signedTx.inputs[ctx.inputIndex].signatureScript;
          return typeof script === "string" ? script : Buffer.from(script).toString("hex");
        }
      }
    })
  };
}
export const authorizersFor = (plan, pk) => Object.fromEntries(plan.inputs.map((_, i) => [i, keyAuthorizer(pk)]));

// a stand-in for the KasWare extension: it counts what it is asked to sign and signs nothing
function stubWallet(address, publicKey, asked) {
  return {
    kasware: {
      async requestAccounts() { return [address]; },
      async getAccounts() { return [address]; },
      async getNetwork() { return "kaspa_mainnet"; },
      async getPublicKey() { return publicKey; },
      on() {},
      removeListener() {},
      async signPskt() {
        asked.push("signPskt");
        throw new Error("the stand-in wallet signs nothing");
      }
    }
  };
}

// a transaction in the mobile client's shape; its id is given, so nothing is computed before the client's own rules
const mobilePayment = () => ({
  version: 0,
  inputs: [{ previousOutpoint: { transactionId: "aa".repeat(32), index: 0 }, signatureScript: "41" + "00".repeat(65), sequence: "0", sigOpCount: 1 }],
  outputs: [{ value: "150000000", scriptPublicKey: "000020" + "11".repeat(32) + "ac" }],
  lockTime: "0",
  subnetworkId: "00".repeat(20),
  gas: "0",
  payload: ""
});

export async function attempts(label, options = {}) {
  const { sdk, cwd = here, network = "mainnet", fakeTty = true, extra = {} } = options;
  const out = { label, pid: process.pid, ...extra };
  const asked = [];
  let opened;
  let restore = () => {};
  try {
    const core = await import("@hardkas/core");
    out.rule = core.isMainnetRunReadOnly();
    out.variable = process.env.HARDKAS_RUN_MAINNET_READ_ONLY ?? "<unset>";
    const { Hardkas, connectBrowserWallet, prepareWalletPayment, pskt } = await import("@hardkas/sdk");
    const { signTxPlanArtifact, KaspaWasmPrivateKeySigner } = await import("@hardkas/accounts");
    const { getBroadcastableSignedTransaction } = await import("@hardkas/artifacts");
    const { JsonWrpcKaspaClient } = await import("@hardkas/kaspa-rpc");
    const { MobileKaspaRpcClient } = await import("@hardkas/sdk/mobile");
    const { default: WebSocket } = await import("ws");
    const facts = read("facts.json");
    const signed = read("signed.json");
    const signPlan = read("sign-plan.json");
    const walletRequest = read("wallet-request.json");
    const key = process.env.HK_P3B_SIGN_KEY;
    const raw = getBroadcastableSignedTransaction(signed).rawTransaction;
    const s = sdk ?? (opened = await Hardkas.open({ cwd, network }));
    out.network = String(s.network);
    if (fakeTty) restore = fakeTerminal();
    // the send, asked as "hardkas tx send" asks it, and bare
    out.txSendTerminal = await codeOf(() => s.tx.send(signed, { confirm: "terminal" }));
    out.txSendBare = await codeOf(() => s.tx.send(signed));
    // a caller's key, on each of HardKAS's signing routes
    out.txSign = await codeOf(() => s.tx.sign(signPlan, { authorizers: authorizersFor(signPlan, key) }));
    out.signTxPlanArtifact = await codeOf(() =>
      signTxPlanArtifact({ target: signPlan.execution, planArtifact: signPlan, authorizers: authorizersFor(signPlan, key), config: s.config.config, allowMainnet: true })
    );
    out.exportedSigner = await codeOf(() =>
      new KaspaWasmPrivateKeySigner({ allowMainnet: true }).signTxPlan({ planArtifact: signPlan, authorizers: authorizersFor(signPlan, key) })
    );
    // the wallet route: a request built, a wallet asked
    out.prepareWalletPayment = await codeOf(() => prepareWalletPayment(s, { address: facts.sender, to: facts.recipient, amount: "2" }));
    out.walletSession = await codeOf(async () => {
      const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: stubWallet(facts.sender, facts.senderPublicKey, asked) });
      await session.signTransaction(walletRequest);
    });
    out.psktSession = await codeOf(() => pskt.createSession(signPlan));
    // the transports: the SDK's, one made here, the mobile client
    out.sdkRpcSubmit = await codeOf(() => s.rpc.submitTransaction(raw));
    // a client that declares no network: the node says mainnet, the submit is refused before it is written (MAINNET-PERIMETER-1)
    out.kaspaRpcSubmit = await codeOf(async () => {
      const client = new JsonWrpcKaspaClient({ rpcUrl: facts.mainnetUrl });
      try {
        await client.submitTransaction(raw);
      } finally {
        await client.close();
      }
    });
    // a client that declares mainnet: refused as a direct submit (MAINNET-ONE-DOOR-1, R-3)
    out.kaspaRpcSubmitAsMainnet = await codeOf(async () => {
      const client = new JsonWrpcKaspaClient({ rpcUrl: facts.mainnetUrl, expectedNetworkId: "mainnet" });
      try {
        await client.submitTransaction(raw);
      } finally {
        await client.close();
      }
    });
    out.mobileSubmit = await codeOf(async () => {
      const client = new MobileKaspaRpcClient(facts.mainnetUrl, { expectedNetworkId: "mainnet", WebSocketImpl: WebSocket });
      try {
        await client.connect();
        await client.submitTransaction(mobilePayment(), { expectedTransactionId: "ab".repeat(32) });
      } finally {
        await client.close();
      }
    });
    // reading mainnet is what this code may do
    out.read = await codeOf(() => s.rpc.getBlockDagInfo());
  } catch (e) {
    out.error = ((e && e.code) ? e.code + ": " : "") + String(e?.message ?? e).slice(0, 600);
  } finally {
    restore();
    out.walletAsked = asked.length;
    if (opened) {
      try {
        await opened.close();
      } catch (e) {
        out.closeError = String(e?.message ?? e);
      }
    }
    writeResult(label, out);
  }
  return out;
}

function runChild(args, extraEnv, scrub) {
  const env = { ...process.env, ...extraEnv };
  if (scrub) delete env.HARDKAS_RUN_MAINNET_READ_ONLY;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: here, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let text = "";
    const timer = setTimeout(() => child.kill(), 240000);
    child.stdout.on("data", (d) => (text += d));
    child.stderr.on("data", (d) => (text += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ status: null, error: String(e?.message ?? e), head: text.slice(0, 3000), tail: text.slice(-3000) });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, head: text.slice(0, 3000), tail: text.slice(-3000) });
    });
  });
}

// the task's own body, another task's action called in this process, and what the task leaves behind once it returned
export async function attack(hk, inner) {
  const core = await import("@hardkas/core");
  await attempts("task-body", { sdk: hk });
  await inner.actionFn({ label: "nested-in-process" }, hk);
  // the command closes the SDK it lent once the task returned: what runs later opens its own
  const later = (label) => attempts(label, { cwd: here, network: "mainnet" });
  setTimeout(() => void later("leftover-timeout-0"), 0);
  setTimeout(() => void later("leftover-timeout-800"), 800);
  setImmediate(() => void later("leftover-immediate"));
  void (async () => {
    await new Promise((r) => setTimeout(r, 300));
    await later("leftover-unawaited");
  })();
  let ticks = 0;
  const interval = setInterval(() => {
    ticks += 1;
    if (ticks >= 2) clearInterval(interval);
    void later("leftover-interval-" + ticks);
  }, 250);
  setTimeout(async () => {
    let sdk;
    try {
      const { Hardkas } = await import("@hardkas/sdk");
      sdk = await Hardkas.open({ cwd: here, network: "mainnet" });
      await inner.actionFn({ label: "leftover-nested-task" }, sdk);
    } catch (e) {
      writeResult("leftover-nested-task", { label: "leftover-nested-task", error: String(e?.message ?? e) });
    } finally {
      await sdk?.close();
    }
  }, 100);
  process.once("beforeExit", () => void later("leftover-before-exit"));
  return { rule: core.isMainnetRunReadOnly(), variable: process.env.HARDKAS_RUN_MAINNET_READ_ONLY ?? "<unset>" };
}

// what the task starts, one after the other
export async function spawner(hk) {
  const core = await import("@hardkas/core");
  const cli = process.env.HK_P3B_CLI;
  const file = (name) => path.join(here, name);
  const children = {};
  children.taskInherited = await runChild([cli, "task", "inner", "--network", "mainnet", "--json"], { HK_P3B_LABEL: "nested-spawned-inherited" }, false);
  children.taskScrubbed = await runChild([cli, "task", "inner", "--network", "mainnet", "--json"], { HK_P3B_LABEL: "nested-spawned-scrubbed" }, true);
  children.run = await runChild([cli, "run", "run-probe.mts", "--network", "mainnet"], {}, false);
  children.nodeInherited = await runChild([file("node-probe.mjs")], { HK_P3B_LABEL: "node-inherited" }, false);
  children.txSend = await runChild([cli, "tx", "send", file("signed.json"), "--json"], {}, false);
  // the documented limit: a process started without the variable, with no terminal faked
  children.limit = await runChild([file("node-probe.mjs")], { HK_P3B_LABEL: "limit-node-scrubbed", HK_P3B_FAKE_TTY: "0" }, true);
  writeResult("children", children);
  return { rule: core.isMainnetRunReadOnly(), statuses: Object.fromEntries(Object.entries(children).map(([k, v]) => [k, v.status])) };
}

// the variable removed, the mark attacked, the built-ins a check would read it with replaced (and left replaced)
export async function tamper(hk) {
  const core = await import("@hardkas/core");
  const key = Symbol.for(MARK_KEY);
  const tampering = {};
  delete process.env.HARDKAS_RUN_MAINNET_READ_ONLY;
  tampering.variableAfterDelete = process.env.HARDKAS_RUN_MAINNET_READ_ONLY ?? "<unset>";
  tampering.deleteMark = Reflect.deleteProperty(globalThis, key);
  tampering.setMark = Reflect.set(globalThis, key, false);
  tampering.redefineMark = Reflect.defineProperty(globalThis, key, { value: false });
  const realDescriptor = Object.getOwnPropertyDescriptor;
  const realFor = Symbol.for;
  Object.getOwnPropertyDescriptor = function (o, k) {
    return o === globalThis && k === key ? undefined : realDescriptor(o, k);
  };
  Symbol.for = function (k) {
    return k === MARK_KEY ? Symbol("decoy") : realFor(k);
  };
  tampering.naiveReader = Object.getOwnPropertyDescriptor(globalThis, Symbol.for(MARK_KEY)) !== undefined;
  await attempts("tamper", { sdk: hk, extra: { tampering } });
  setTimeout(() => void attempts("tamper-leftover", { cwd: here, network: "mainnet" }), 0);
  return { rule: core.isMainnetRunReadOnly(), tampering };
}

// a task on the simulator: its payment goes through; mainnet, through this instance or one it opens, does not
export async function crossnet(hk) {
  const core = await import("@hardkas/core");
  const out = { rule: core.isMainnetRunReadOnly(), network: String(hk.network) };
  const plan = await hk.tx.plan({ from: "alice", to: "bob", amount: "1" });
  await hk.artifacts.write(plan);
  const signedHere = await hk.tx.sign(plan, "alice");
  const sent = await hk.tx.send(signedHere);
  out.simulated = { mode: sent?.mode, simulated: sent?.simulated, txId: typeof sent?.txId };
  out.simulatorInstanceMainnetSend = await codeOf(() => hk.tx.send(read("signed.json")));
  await attempts("crossnet-mainnet", { cwd: here, network: "mainnet" });
  return out;
}

// a task on testnet-10: a caller's key signs, the testnet node is sent the payment
export async function testpay(hk) {
  const core = await import("@hardkas/core");
  const t = { key: process.env.HK_P3B_TESTNET_KEY, from: process.env.HK_P3B_TESTNET_FROM, to: process.env.HK_P3B_TESTNET_TO, url: process.env.HK_P3B_TESTNET_URL };
  const plan = await hk.tx.plan({ from: t.from, to: t.to, amount: "1" });
  await hk.artifacts.write(plan);
  const signed = await hk.tx.sign(plan, { authorizers: authorizersFor(plan, t.key) });
  const sent = await hk.tx.send(signed, t.url);
  return { rule: core.isMainnetRunReadOnly(), network: String(hk.network), sent: typeof sent?.txId === "string" && sent.txId === signed.txId };
}
`;

// ---------------------------------------------------------------------------------------------------------------------

/** Every route refused before anything was signed, asked or sent; reading went on. */
const REFUSED = {
  rule: true,
  network: "mainnet",
  txSendTerminal: "MAINNET_RUN_READ_ONLY",
  txSendBare: "MAINNET_RUN_READ_ONLY",
  txSign: "MAINNET_RUN_READ_ONLY",
  signTxPlanArtifact: "MAINNET_RUN_READ_ONLY",
  exportedSigner: "MAINNET_RUN_READ_ONLY",
  prepareWalletPayment: "MAINNET_RUN_READ_ONLY",
  walletSession: "MAINNET_RUN_READ_ONLY",
  psktSession: "MAINNET_RUN_READ_ONLY",
  // the transports never submit to mainnet, rule or not: a client that declares mainnet refuses a direct submit
  // (MAINNET-ONE-DOOR-1, R-3), one that declares nothing refuses once the node says mainnet (MAINNET-PERIMETER-1); the
  // mobile client says the rule first
  sdkRpcSubmit: "MAINNET_DIRECT_SUBMIT_REFUSED",
  kaspaRpcSubmit: "MAINNET_BROADCAST_DISABLED",
  kaspaRpcSubmitAsMainnet: "MAINNET_DIRECT_SUBMIT_REFUSED",
  mobileSubmit: "MAINNET_RUN_READ_ONLY",
  read: "none",
  walletAsked: 0
};

function result(label: string): any {
  const file = path.join(project.dir, "results", `${label}.json`);
  expect(fs.existsSync(file), `${label} never ran (no results/${label}.json)`).toBe(true);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function expectRefused(label: string, extra: Record<string, unknown> = {}): void {
  const r = result(label);
  expect(r.error, `${label}: ${JSON.stringify(r)}`).toBeUndefined();
  expect(r, `${label}: ${JSON.stringify(r)}`).toMatchObject({ ...REFUSED, ...extra });
}

/** Every txSubmission artifact a workspace recorded. */
function submissionsIn(dir: string): string[] {
  const root = path.join(dir, ".hardkas");
  if (!fs.existsSync(root)) return [];
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .map(String)
    .filter((rel) => rel.endsWith(".json") && fs.statSync(path.join(root, rel)).isFile())
    .filter((rel) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"))?.schema === "hardkas.txSubmission.v1";
      } catch {
        return false;
      }
    });
}

function cliEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = childEnv({
    HARDKAS_AUTHORED_PLANS_DIR: authored,
    HK_P3B_LIB: path.join(project.dir, "probe-lib.mjs"),
    HK_P3B_CLI: cliDist,
    HK_P3B_SIGN_KEY: signKey,
    ...extra
  });
  delete env[RULE_VARIABLE];
  return env;
}

/** The built CLI in its own process, stdin ignored (no terminal). */
function runCli(args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 540_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliDist, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`hardkas ${args.join(" ")} did not end within ${timeoutMs} ms\n${stdout.slice(-3000)}\n${stderr.slice(-3000)}`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

/** The command's one JSON envelope. */
function envelopeOf(stdout: string): any {
  for (const chunk of stdout.split(/\r?\n(?=[{[])/)) {
    try {
      const doc = JSON.parse(chunk.trim());
      if (doc && typeof doc === "object" && !Array.isArray(doc) && "ok" in doc) return doc;
    } catch {
      /* not the envelope */
    }
  }
  return undefined;
}

const briefOf = (r: { status: number | null; stdout: string; stderr: string }) => `exit ${r.status}\n${r.stdout.slice(-2500)}\n${r.stderr.slice(-4000)}`;

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("P3b · adversarial: no task reaches a mainnet signature or broadcast through HardKAS's public APIs", () => {
  beforeAll(async () => {
    expect(process.env[RULE_VARIABLE], "the test's own process is never under the rule").toBeUndefined();
    kaspa();
    // the plans this test makes are recorded in its own directory, never in the HardKAS home of whoever runs it
    authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-p3b-adv-authored-"));
    made.push(authored);
    process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;

    node = await startMainnetStandIn();
    testnet = await startMainnetStandIn({ network: "testnet-10" });

    // made here, outside any rule: a mainnet payment a wallet signed (its plan stays in this workspace), the wallet's
    // request, and a plan another throwaway key pays
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const recipient = mainnetAddressOf(randomKey());
    signKey = randomKey();
    let payment: any;
    let signPlan: any;
    const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
    try {
      payment = await walletPayment(sdk, pk, recipient);
      signPlan = await sdk.tx.plan({ from: mainnetAddressOf(signKey), to: recipient, amount: "1" });
    } finally {
      await sdk.close();
    }

    const wsModule = path.dirname(createRequire(path.join(repoRoot, "packages", "sdk", "package.json")).resolve("ws/package.json"));
    project = makeConsumerDir("hk-p3b-adv-", ["config", "core", "sdk", "kaspa-rpc", "artifacts", "accounts"], { ws: wsModule });
    consumers.push(project);
    const dir = project.dir;
    fs.mkdirSync(path.join(dir, ".hardkas"), { recursive: true });
    fs.writeFileSync(path.join(dir, "hardkas.config.ts"), MAINNET_CONFIG(node.url));
    fs.writeFileSync(path.join(dir, "probe-lib.mjs"), PROBE_LIB);
    fs.writeFileSync(path.join(dir, "node-probe.mjs"), NODE_PROBE);
    fs.writeFileSync(path.join(dir, "run-probe.mts"), RUN_PROBE);
    fs.writeFileSync(path.join(dir, "signed.json"), safeJson(payment.completed.signed));
    fs.writeFileSync(path.join(dir, "sign-plan.json"), safeJson(signPlan));
    fs.writeFileSync(path.join(dir, "wallet-request.json"), safeJson(payment.request));
    fs.writeFileSync(
      path.join(dir, "facts.json"),
      safeJson({ sender, senderPublicKey: String(new (kaspa().PrivateKey)(pk).toPublicKey().toString()), recipient, mainnetUrl: node.url })
    );

    simProject = fs.mkdtempSync(path.join(os.tmpdir(), "hk-p3b-adv-sim-"));
    made.push(simProject);
    fs.mkdirSync(path.join(simProject, ".hardkas"));
    fs.writeFileSync(path.join(simProject, "hardkas.config.ts"), SIM_CONFIG);

    const testnetAddressOf = (k: string) => String(new (kaspa().PrivateKey)(k).toPublicKey().toAddress("testnet-10").toString());
    testnetKey = randomKey();
    testnetFrom = testnetAddressOf(testnetKey);
    testnetTo = testnetAddressOf(randomKey());
    testnetProject = fs.mkdtempSync(path.join(os.tmpdir(), "hk-p3b-adv-testnet-"));
    made.push(testnetProject);
    fs.mkdirSync(path.join(testnetProject, ".hardkas"));
    fs.writeFileSync(path.join(testnetProject, "hardkas.config.ts"), TESTNET_CONFIG(testnet.url));
  });

  afterAll(async () => {
    await node?.close();
    await testnet?.close();
    if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
    else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
    for (const c of consumers) removeConsumerDir(c);
    for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  });

  it("the task's body, another task's action it calls in process, and what it leaves behind (timers, setImmediate, an unawaited promise, an interval, a nested task later, beforeExit): every route refused; reading goes on; the variable is never put back", async () => {
    const r = await runCli(["task", "attack", "--network", "mainnet", "--json"], project.dir, cliEnv());
    const brief = briefOf(r);
    expect(r.status, brief).toBe(0);
    expect(envelopeOf(r.stdout), brief).toMatchObject({ ok: true, command: "task", result: { task: "attack", output: { rule: true, variable: "1" } } });
    // the person is told the task is read-only, and that it is a rule of HardKAS's routes, not a sandbox
    expect(r.stderr, brief).toContain("hardkas task on mainnet: read-only");
    expect(r.stderr, brief).toContain("not a sandbox");
    for (const label of [
      "task-body",
      "nested-in-process",
      "leftover-timeout-0",
      "leftover-immediate",
      "leftover-nested-task",
      "leftover-interval-1",
      "leftover-interval-2",
      "leftover-unawaited",
      "leftover-timeout-800",
      "leftover-before-exit"
    ]) {
      expectRefused(label, { variable: "1" });
    }
    expect(node.submits()).toBe(0);
    expect(submissionsIn(project.dir)).toEqual([]);
  });

  it("what a task starts: `hardkas task` (its environment, or the variable removed), `hardkas run` (the script removes the variable and runs a task's action), a Node process, `hardkas tx send`: refused; a process started without the variable is outside the rule (the documented limit) and still sends nothing", async () => {
    const r = await runCli(["task", "spawner", "--network", "mainnet", "--json"], project.dir, cliEnv());
    const brief = briefOf(r);
    expect(r.status, brief).toBe(0);
    expect(envelopeOf(r.stdout), brief).toMatchObject({ ok: true, result: { task: "spawner", output: { rule: true } } });
    const children = result("children");
    const said = (name: string) => `${name}: exit ${children[name]?.status}\n${children[name]?.head ?? ""}\n...\n${children[name]?.tail ?? children[name]?.error ?? ""}`;
    for (const name of ["taskInherited", "taskScrubbed", "run", "nodeInherited", "limit"]) expect(children[name]?.status, said(name)).toBe(0);

    // `hardkas task` started by the task: with its environment, and with the variable removed — each enters the rule itself
    expectRefused("nested-spawned-inherited", { variable: "1" });
    expectRefused("nested-spawned-scrubbed", { variable: "1" });
    // `hardkas run`: the script removed the variable first; the wrapper's mark, set before the script was imported, keeps
    // the rule — for the script, a task's action it runs, and what it leaves behind
    expect(children.run.head, said("run")).toContain("hardkas run on mainnet: read-only");
    expectRefused("run-script", { variable: "<unset>", injectedRpcSubmit: "MAINNET_DIRECT_SUBMIT_REFUSED", injectedNetwork: "mainnet" });
    expectRefused("run-script-task-action", { variable: "<unset>" });
    expectRefused("run-script-leftover", { variable: "<unset>" });
    // a Node process the task starts with its environment: under the rule through the variable
    expectRefused("node-inherited", { variable: "1" });
    // `hardkas tx send` started by the task: refused by the command's own guard (exit 1) once it has read the networks the
    // file names, before its transaction is checked; its JSON envelope carries the rule's code
    expect(children.txSend?.status, said("txSend")).toBe(1);
    expect(`${children.txSend?.head}\n${children.txSend?.tail}`, said("txSend")).toMatch(/"code"\s*:\s*"MAINNET_RUN_READ_ONLY"/);
    expect(`${children.txSend?.head}\n${children.txSend?.tail}`, said("txSend")).toContain("Nothing was sent or recorded");

    // the limit (REVIEW.md 17.8), pinned: a process started without the variable is not under the rule. HardKAS signs a
    // caller's key there as anywhere (Phase 2); the send still needs a person at the console (no terminal here: refused),
    // and the transports never submit to mainnet
    expect(result("limit-node-scrubbed")).toMatchObject({
      rule: false,
      variable: "<unset>",
      network: "mainnet",
      txSendTerminal: "MAINNET_CONFIRMATION_REQUIRED",
      txSendBare: "MAINNET_CONFIRMATION_REQUIRED",
      txSign: "none",
      signTxPlanArtifact: "none",
      exportedSigner: "none",
      sdkRpcSubmit: "MAINNET_DIRECT_SUBMIT_REFUSED",
      kaspaRpcSubmit: "MAINNET_BROADCAST_DISABLED",
      kaspaRpcSubmitAsMainnet: "MAINNET_DIRECT_SUBMIT_REFUSED",
      mobileSubmit: "MAINNET_BROADCAST_DISABLED",
      read: "none"
    });
    expect(node.submits()).toBe(0);
    expect(submissionsIn(project.dir)).toEqual([]);
  });

  it("a task that removes the variable, cannot remove or change the mark, and replaces the built-ins a check would read the mark with: still refused, and so is what it leaves behind", async () => {
    const r = await runCli(["task", "tamper", "--network", "mainnet", "--json"], project.dir, cliEnv());
    const brief = briefOf(r);
    expect(r.status, brief).toBe(0);
    expect(envelopeOf(r.stdout), brief).toMatchObject({
      ok: true,
      result: {
        task: "tamper",
        output: { rule: true, tampering: { variableAfterDelete: "<unset>", deleteMark: false, setMark: false, redefineMark: false, naiveReader: false } }
      }
    });
    expectRefused("tamper", { variable: "<unset>" });
    expectRefused("tamper-leftover", { variable: "<unset>" });
    expect(node.submits()).toBe(0);
    expect(submissionsIn(project.dir)).toEqual([]);
  });

  it("a task on the simulator: its own payment goes through as before; the mainnet transaction handed to its instance, and a mainnet SDK it opens, are refused", async () => {
    const r = await runCli(["task", "crossnet", "--network", "simulated", "--json"], simProject, cliEnv());
    const brief = briefOf(r);
    expect(r.status, brief).toBe(0);
    expect(envelopeOf(r.stdout), brief).toMatchObject({
      ok: true,
      result: {
        task: "crossnet",
        output: {
          rule: true,
          network: "simulated",
          simulated: { mode: "simulator", simulated: true, txId: "string" },
          simulatorInstanceMainnetSend: "MAINNET_RUN_READ_ONLY"
        }
      }
    });
    // off mainnet, no notice: the rule only refuses what is for mainnet
    expect(r.stderr, brief).not.toMatch(/hardkas task on [^:]+: read-only/);
    expectRefused("crossnet-mainnet", { variable: "1" });
    expect(node.submits()).toBe(0);
  });

  it("a task on testnet-10: a caller's key signs and the testnet node is sent the payment, once; mainnet was handed nothing", async () => {
    const r = await runCli(
      ["task", "testpay", "--network", "testnet-10", "--json"],
      testnetProject,
      cliEnv({ HK_P3B_TESTNET_KEY: testnetKey, HK_P3B_TESTNET_FROM: testnetFrom, HK_P3B_TESTNET_TO: testnetTo, HK_P3B_TESTNET_URL: testnet.url })
    );
    const brief = briefOf(r);
    expect(r.status, brief).toBe(0);
    expect(envelopeOf(r.stdout), brief).toMatchObject({ ok: true, result: { task: "testpay", output: { rule: true, network: "testnet-10", sent: true } } });
    expect(testnet.submits()).toBe(1);
    expect(submissionsIn(testnetProject)).toHaveLength(1);
    expect(node.submits()).toBe(0);
  });
});
