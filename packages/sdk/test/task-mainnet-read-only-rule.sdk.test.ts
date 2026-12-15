import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1 · the console device is played by the test and the time limits are short. Were a question asked,
// the test's console would type the code: every refusal below comes before any question.
vi.mock("../src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("./helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("../src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 1500,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 5000,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 2500
}));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import { MAINNET_RUN_READ_ONLY_ENV, MAINNET_RUN_READ_ONLY_MARK_KEY, MAINNET_TRANSACTIONS_ENABLED, assertMainnetTransactionsDisabled, isMainnetRunReadOnly } from "@hardkas/core";
import { KaspaWasmPrivateKeySigner, signTxPlanArtifact } from "@hardkas/accounts";
import { getBroadcastableSignedTransaction } from "@hardkas/artifacts";
import { Hardkas, completeWalletPayment, connectBrowserWallet, prepareWalletPayment, pskt, walletPaymentRequestOf } from "../src/index.js";
import * as mobile from "../src/mobile.js";
import { MAINNET_RUN_READ_ONLY_ENV_COPY, MAINNET_RUN_READ_ONLY_MARK_KEY_COPY, isMainnetRunReadOnlyHere } from "../src/wallets/networks.js";
import { consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import {
  codeOf,
  fakeKaswareWindow,
  kaspa,
  keyAuthorizer,
  mainnetAddressOf,
  makeMainnetWorkspace,
  randomKey,
  startMainnetStandIn,
  type MainnetStandIn
} from "./helpers/mainnet-stand-in.js";

/*
 * P3b, confirmed by the owner on 2026-12-07: the code `hardkas run` and `hardkas task` run reads mainnet only. In a
 * process under that rule HardKAS signs no mainnet transaction, asks no wallet to, and broadcasts none
 * (MAINNET_RUN_READ_ONLY), on every route; reading mainnet goes on, and testnet and simnet work as before. Here, in
 * process, the rule is the variable (MAINNET_RUN_READ_ONLY_ENV), set and removed by each test; its mark, which cannot be
 * removed, is tested in processes of their own (the last describe). The CLI's own tests run `hardkas task` and
 * `hardkas run` (packages/cli/test/task-mainnet-read-only-adversarial.test.ts). Stand-in nodes on loopback only;
 * every key is a throwaway key made here.
 */

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const made: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let restoreStdin: (() => void) | undefined;
let variableBefore: string | undefined;

let node: MainnetStandIn;
let ws: string;
let sdk: any;
let pk: string;
let sender: string;
let recipient: string;
// made before any rule: a wallet payment (its plan in the store, the request, the wallet's answer, the signed artifact),
// and a plan of another payer, for the caller's-key signature (Phase 2's external authorizers)
let walletPlan: any;
let walletRequest: any;
let walletReturned: unknown;
let signed: any;
let signPlan: any;
let signKey: string;

const authorizersFor = (plan: any, key: string) => Object.fromEntries((plan.inputs as unknown[]).map((_, i) => [i, keyAuthorizer(key)]));

/** The stand-in KasWare, counting what it is asked to sign. */
function countedKasware(key: string, address: string, asked: string[]) {
  const win = fakeKaswareWindow(key, address);
  return {
    kasware: {
      ...win.kasware,
      async signPskt(arg: any) {
        asked.push("signPskt");
        return win.kasware.signPskt(arg);
      }
    }
  };
}

/** A transaction in the mobile client's shape (P2PK outputs); it never reaches a node in these tests. */
const mobilePayment = () => ({
  version: 0,
  inputs: [{ previousOutpoint: { transactionId: "aa".repeat(32), index: 0 }, signatureScript: `41${"00".repeat(65)}`, sequence: "0", sigOpCount: 1 }],
  outputs: [{ value: "150000000", scriptPublicKey: `000020${"11".repeat(32)}ac` }],
  lockTime: "0",
  subnetworkId: "00".repeat(20),
  gas: "0",
  payload: ""
});

function underTheRule(): void {
  process.env[MAINNET_RUN_READ_ONLY_ENV] = "1";
}

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("P3b · the mainnet read-only rule (its setup signs a mainnet wallet payment)", () => {
beforeAll(async () => {
  kaspa();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ro-authored-"));
  made.push(authored);
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
  // nothing in this process is under the rule before the tests set it
  expect(isMainnetRunReadOnly()).toBe(false);

  node = await startMainnetStandIn();
  ws = makeMainnetWorkspace(node.url, made);
  pk = randomKey();
  sender = mainnetAddressOf(pk);
  recipient = mainnetAddressOf(randomKey());
  sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });

  const prepared = await prepareWalletPayment(sdk, { address: sender, to: recipient, amount: "1" });
  walletPlan = prepared.plan;
  walletRequest = prepared.request;
  const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: fakeKaswareWindow(pk, sender) });
  walletReturned = (await session.signTransaction(walletRequest)).returned;
  signed = (await completeWalletPayment(sdk, { plan: walletPlan, request: walletRequest, returned: walletReturned })).signed;

  signKey = randomKey();
  signPlan = await sdk.tx.plan({ from: mainnetAddressOf(signKey), to: recipient, amount: "1" });
});

beforeEach(() => {
  consoleFake.reset();
  restoreStdin = stdinIsTerminal();
  variableBefore = process.env[MAINNET_RUN_READ_ONLY_ENV];
});

afterEach(() => {
  restoreStdin?.();
  restoreStdin = undefined;
  if (variableBefore === undefined) delete process.env[MAINNET_RUN_READ_ONLY_ENV];
  else process.env[MAINNET_RUN_READ_ONLY_ENV] = variableBefore;
});

afterAll(async () => {
  await sdk?.close();
  await node?.close();
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

describe("P3b · the mainnet read-only rule of `hardkas run` and `hardkas task`, on every HardKAS route", () => {
  it("its two copies agree: @hardkas/core and the browser half of the SDK read the same mark and the same variable", () => {
    expect(MAINNET_RUN_READ_ONLY_MARK_KEY_COPY).toBe(MAINNET_RUN_READ_ONLY_MARK_KEY);
    expect(MAINNET_RUN_READ_ONLY_ENV_COPY).toBe(MAINNET_RUN_READ_ONLY_ENV);
    expect([isMainnetRunReadOnly(), isMainnetRunReadOnlyHere()]).toEqual([false, false]);
    underTheRule();
    expect([isMainnetRunReadOnly(), isMainnetRunReadOnlyHere()]).toEqual([true, true]);
    // only "1" is the rule
    process.env[MAINNET_RUN_READ_ONLY_ENV] = "true";
    expect([isMainnetRunReadOnly(), isMainnetRunReadOnlyHere()]).toEqual([false, false]);
  });

  it("control, outside the rule: a caller's key signs a mainnet plan through tx.sign, signTxPlanArtifact and the exported signer (Phase 2's external authorizers), so the rule is what refuses them below", async () => {
    const viaTx: any = await sdk.tx.sign(signPlan, { authorizers: authorizersFor(signPlan, signKey) } as any);
    expect(viaTx?.status).toBe("signed");
    const viaAccounts: any = await signTxPlanArtifact({
      target: signPlan.execution,
      planArtifact: signPlan,
      authorizers: authorizersFor(signPlan, signKey),
      config: sdk.config.config,
      allowMainnet: true
    } as any);
    expect(typeof viaAccounts?.txId).toBe("string");
    const viaClass: any = await new KaspaWasmPrivateKeySigner({ allowMainnet: true }).signTxPlan({
      planArtifact: signPlan,
      authorizers: authorizersFor(signPlan, signKey)
    } as any);
    expect(typeof viaClass?.txId).toBe("string");
    expect(node.submits()).toBe(0);
  });

  it("under the rule, every route that signs, asks a wallet to sign, or broadcasts a mainnet transaction refuses (MAINNET_RUN_READ_ONLY) before anything is signed, asked or sent; reading and planning go on", async () => {
    underTheRule();
    consoleFake.answers = ["code", "code", "code", "code"];
    const asked: string[] = [];

    // the policy check every such route runs, under every spelling of mainnet; other networks pass
    expect(await codeOf(() => assertMainnetTransactionsDisabled("sign", ["mainnet"], "probe"))).toBe("MAINNET_RUN_READ_ONLY");
    expect(await codeOf(() => assertMainnetTransactionsDisabled("broadcast", ["testnet-10", "KASPA-MAINNET"], "probe"))).toBe("MAINNET_RUN_READ_ONLY");
    expect(await codeOf(() => assertMainnetTransactionsDisabled("sign", ["testnet-10", "simnet", "devnet"], "probe"))).toBeUndefined();

    const refusals: Record<string, string | undefined> = {
      // a caller's key, on each of HardKAS's signing routes
      txSign: await codeOf(() => sdk.tx.sign(signPlan, { authorizers: authorizersFor(signPlan, signKey) } as any)),
      signTxPlanArtifact: await codeOf(() =>
        signTxPlanArtifact({ target: signPlan.execution, planArtifact: signPlan, authorizers: authorizersFor(signPlan, signKey), config: sdk.config.config, allowMainnet: true } as any)
      ),
      exportedSigner: await codeOf(() =>
        new KaspaWasmPrivateKeySigner({ allowMainnet: true }).signTxPlan({ planArtifact: signPlan, authorizers: authorizersFor(signPlan, signKey) } as any)
      ),
      // the wallet route: no request is built, no wallet is asked, no answer is taken in
      prepareWalletPayment: await codeOf(() => prepareWalletPayment(sdk, { address: sender, to: recipient, amount: "1" })),
      walletPaymentRequestOf: await codeOf(() => walletPaymentRequestOf(sdk, walletPlan)),
      walletSession: await codeOf(async () => {
        const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: countedKasware(pk, sender, asked) });
        await session.signTransaction(walletRequest);
      }),
      completeWalletPayment: await codeOf(() => completeWalletPayment(sdk, { plan: walletPlan, request: walletRequest, returned: walletReturned })),
      psktSession: await codeOf(() => pskt.createSession(signPlan as any)),
      // the send, asked as `hardkas tx send` asks it and bare
      txSendTerminal: await codeOf(() => sdk.tx.send(signed, { confirm: "terminal" })),
      txSendBare: await codeOf(() => sdk.tx.send(signed)),
      // the transport never submits to mainnet, rule or not
      rpcSubmit: await codeOf(() => sdk.rpc.submitTransaction(getBroadcastableSignedTransaction(signed).rawTransaction))
    };
    expect(refusals).toEqual({
      txSign: "MAINNET_RUN_READ_ONLY",
      signTxPlanArtifact: "MAINNET_RUN_READ_ONLY",
      exportedSigner: "MAINNET_RUN_READ_ONLY",
      prepareWalletPayment: "MAINNET_RUN_READ_ONLY",
      walletPaymentRequestOf: "MAINNET_RUN_READ_ONLY",
      walletSession: "MAINNET_RUN_READ_ONLY",
      completeWalletPayment: "MAINNET_RUN_READ_ONLY",
      psktSession: "MAINNET_RUN_READ_ONLY",
      txSendTerminal: "MAINNET_RUN_READ_ONLY",
      txSendBare: "MAINNET_RUN_READ_ONLY",
      rpcSubmit: "MAINNET_DIRECT_SUBMIT_REFUSED"
    });

    // the mobile client: refused, and a client opened for mainnet keeps reading
    const rpc = new mobile.MobileKaspaRpcClient(node.url, { expectedNetworkId: "mainnet", WebSocketImpl: WebSocket as any });
    try {
      await rpc.connect();
      expect(await codeOf(() => rpc.submitTransaction(mobilePayment() as any, { expectedTransactionId: "ab".repeat(32) }))).toBe("MAINNET_RUN_READ_ONLY");
      expect(rpc.isConnected()).toBe(true);
      await expect(rpc.getBlockDagInfo()).resolves.toBeDefined();
    } finally {
      await rpc.close();
    }

    // reading mainnet goes on, and so does planning (a plan is not a signature)
    await expect(sdk.rpc.getBlockDagInfo()).resolves.toBeDefined();
    const planned: any = await sdk.tx.plan({ from: mainnetAddressOf(randomKey()), to: recipient, amount: "1" });
    expect(planned?.networkId).toBe("mainnet");

    // nobody was asked, no wallet was asked to sign, and the node was handed nothing
    expect(consoleFake.opened).toBe(0);
    expect(asked).toEqual([]);
    expect(node.submits()).toBe(0);
  });

  it("under the rule, testnet-10 and simnet work as before: a payment is signed and sent", async () => {
    underTheRule();
    // testnet-10, on a stand-in node that says so
    const testnet = await startMainnetStandIn({ network: "testnet-10" });
    const tws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ro-testnet-"));
    made.push(tws);
    fs.mkdirSync(path.join(tws, ".hardkas"));
    fs.writeFileSync(
      path.join(tws, "hardkas.config.ts"),
      `export default ${JSON.stringify({
        execution: { default: "t", targets: { t: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
        networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: testnet.url } },
        experimental: true,
        network: { allowPublic: true }
      })};\n`
    );
    const payerKey = randomKey();
    const payer = String(new (kaspa().PrivateKey)(payerKey).toPublicKey().toAddress("testnet-10").toString());
    const payee = String(new (kaspa().PrivateKey)(randomKey()).toPublicKey().toAddress("testnet-10").toString());
    const tsdk: any = await Hardkas.open({ cwd: tws });
    try {
      const plan = await tsdk.tx.plan({ from: payer, to: payee, amount: "1" });
      await tsdk.artifacts.write(plan);
      const tsigned = await tsdk.tx.sign(plan, { authorizers: authorizersFor(plan, payerKey) } as any);
      const sent: any = await tsdk.tx.send(tsigned, testnet.url);
      expect(sent?.txId).toBe(tsigned.txId);
      expect(testnet.submits()).toBe(1);
    } finally {
      await tsdk.close();
      await testnet.close();
    }

    // simnet: the simulator, with the workspace's development accounts
    const sws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ro-simnet-"));
    made.push(sws);
    const ssdk: any = await Hardkas.open({ cwd: sws, network: "simulated", autoBootstrap: true });
    try {
      const plan = await ssdk.tx.plan({ from: "alice", to: "bob", amount: "1" });
      await ssdk.artifacts.write(plan);
      const ssigned = await ssdk.tx.sign(plan, "alice");
      const sent: any = await ssdk.tx.send(ssigned);
      expect(sent).toMatchObject({ mode: "simulator", simulated: true });
      expect(typeof sent?.txId).toBe("string");
    } finally {
      await ssdk.close();
    }
    expect(node.submits()).toBe(0);
  });
});

/**
 * One process of its own per case, on @hardkas/core as built (the mark cannot be removed from the process that sets it,
 * so it is never set in this one). Prints one JSON line.
 */
function markProbe(scenario: "plain" | "pre-false" | "pre-getter" | "pre-configurable" | "pre-true" | "no-environment"): Record<string, unknown> {
  const coreUrl = pathToFileURL(path.resolve(__dirname, "../../core/dist/index.js")).href;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ro-mark-"));
  made.push(dir);
  const script = path.join(dir, "mark-probe.mjs");
  fs.writeFileSync(
    script,
    [
      "import { Worker } from 'node:worker_threads';",
      "const [coreUrl, scenario] = process.argv.slice(2);",
      "const key = Symbol.for('@hardkas/core:mainnet-run-read-only');",
      "const out = { scenario };",
      "const codeOf = (f) => { try { f(); return 'none'; } catch (e) { return e?.code ?? e?.name ?? String(e); } };",
      "if (scenario === 'pre-false') Object.defineProperty(globalThis, key, { value: false, writable: false, configurable: false });",
      "if (scenario === 'pre-getter') Object.defineProperty(globalThis, key, { get: () => true, configurable: false });",
      "if (scenario === 'pre-configurable') Object.defineProperty(globalThis, key, { value: false, writable: true, configurable: true });",
      "if (scenario === 'pre-true') Object.defineProperty(globalThis, key, { value: true, writable: false, configurable: false });",
      "const core = await import(coreUrl);",
      "out.before = core.isMainnetRunReadOnly();",
      "// code that ran first (a config's top level) replaced the process global with an object that has no environment",
      "const realProcess = globalThis.process;",
      "if (scenario === 'no-environment') Object.defineProperty(globalThis, 'process', { value: {}, writable: true, configurable: true });",
      "out.enter = codeOf(() => core.enterMainnetRunReadOnly());",
      "out.entered = core.isMainnetRunReadOnly();",
      "if (scenario === 'no-environment') Object.defineProperty(globalThis, 'process', { value: realProcess, writable: true, configurable: true });",
      "const inWorker = (env) => new Promise((resolve, reject) => {",
      "  const code = `import('${coreUrl}').then((c) => require('node:worker_threads').parentPort.postMessage(c.isMainnetRunReadOnly()))`;",
      "  const w = new Worker(code, { eval: true, ...(env ? { env } : {}) });",
      "  w.once('message', (m) => { resolve(m); w.terminate(); });",
      "  w.once('error', reject);",
      "});",
      "if (out.enter === 'none') {",
      "  out.workerWithThisEnvironment = await inWorker();",
      "  delete process.env.HARDKAS_RUN_MAINNET_READ_ONLY;",
      "  out.afterDeleteVariable = core.isMainnetRunReadOnly();",
      "  process.env = { PATH: process.env.PATH ?? '' };",
      "  out.afterReplaceEnvironment = core.isMainnetRunReadOnly();",
      "  out.deleteMark = codeOf(() => { delete globalThis[key]; });",
      "  out.assignMark = codeOf(() => { globalThis[key] = false; });",
      "  out.redefineMark = codeOf(() => Object.defineProperty(globalThis, key, { value: false }));",
      "  out.still = core.isMainnetRunReadOnly();",
      "  // built-ins replaced so that a naive reader no longer finds the mark: core took them when it loaded",
      "  const realDescriptor = Object.getOwnPropertyDescriptor;",
      "  const realFor = Symbol.for;",
      "  Object.getOwnPropertyDescriptor = (o, k) => (o === globalThis && k === key ? undefined : realDescriptor(o, k));",
      "  Symbol.for = (k) => (k === '@hardkas/core:mainnet-run-read-only' ? Symbol('decoy') : realFor(k));",
      "  out.naiveReaderAfterPatching = Object.getOwnPropertyDescriptor(globalThis, Symbol.for('@hardkas/core:mainnet-run-read-only')) !== undefined;",
      "  out.afterPatchingBuiltins = core.isMainnetRunReadOnly();",
      "  out.signMainnetAfterPatching = codeOf(() => core.assertMainnetTransactionsDisabled('sign', ['mainnet'], 'probe'));",
      "  Object.getOwnPropertyDescriptor = realDescriptor;",
      "  Symbol.for = realFor;",
      "  out.signMainnet = codeOf(() => core.assertMainnetTransactionsDisabled('sign', ['mainnet'], 'probe'));",
      "  out.broadcastMainnet = codeOf(() => core.assertMainnetTransactionsDisabled('broadcast', ['kaspa-mainnet'], 'probe'));",
      "  out.signTestnet = codeOf(() => core.assertMainnetTransactionsDisabled('sign', ['testnet-10'], 'probe'));",
      "  out.broadcastSimnet = codeOf(() => core.assertMainnetTransactionsDisabled('broadcast', ['simnet'], 'probe'));",
      "  out.workerAfterTheVariableWasRemoved = await inWorker();",
      "}",
      "console.log('MARK-PROBE ' + JSON.stringify(out));"
    ].join("\n")
  );
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env[MAINNET_RUN_READ_ONLY_ENV];
  const r = spawnSync(process.execPath, [script, coreUrl, scenario], { encoding: "utf8", env, timeout: 60_000, windowsHide: true });
  const line = String(r.stdout ?? "").split(/\r?\n/).find((l) => l.startsWith("MARK-PROBE "));
  expect(line, `exit ${r.status}\n${r.stdout}\n${r.stderr}`).toBeDefined();
  return JSON.parse(line!.slice("MARK-PROBE ".length));
}

describe("P3b · the rule's mark: once a process is under the rule, nothing in it lifts the rule", () => {
  it("entered: removing the variable or replacing the environment does not lift it, the mark cannot be removed or changed, replacing Symbol.for and Object.getOwnPropertyDescriptor afterwards does not hide it, and only mainnet is refused; a worker thread started with the environment is under it, one started after the variable was removed is not (a documented limit)", () => {
    expect(markProbe("plain")).toEqual({
      scenario: "plain",
      before: false,
      enter: "none",
      entered: true,
      workerWithThisEnvironment: true,
      afterDeleteVariable: true,
      afterReplaceEnvironment: true,
      deleteMark: "TypeError",
      assignMark: "TypeError",
      redefineMark: "TypeError",
      still: true,
      naiveReaderAfterPatching: false,
      afterPatchingBuiltins: true,
      signMainnetAfterPatching: "MAINNET_RUN_READ_ONLY",
      signMainnet: "MAINNET_RUN_READ_ONLY",
      broadcastMainnet: "MAINNET_RUN_READ_ONLY",
      signTestnet: "none",
      broadcastSimnet: "none",
      workerAfterTheVariableWasRemoved: false
    });
  });

  it("a mark something else put there first: one that does not say read-only refuses to enter (MAINNET_RUN_READ_ONLY_TAMPERED); a replaceable one is replaced; one that says read-only stays; a process global replaced by one with no environment refuses to enter too", () => {
    expect(markProbe("no-environment")).toMatchObject({ before: false, enter: "MAINNET_RUN_READ_ONLY_TAMPERED", entered: false });
    expect(markProbe("pre-false")).toMatchObject({ before: false, enter: "MAINNET_RUN_READ_ONLY_TAMPERED" });
    expect(markProbe("pre-getter")).toMatchObject({ before: false, enter: "MAINNET_RUN_READ_ONLY_TAMPERED" });
    expect(markProbe("pre-configurable")).toMatchObject({ before: false, enter: "none", entered: true, still: true, afterReplaceEnvironment: true });
    expect(markProbe("pre-true")).toMatchObject({ before: true, enter: "none", entered: true, still: true });
  });
});
}); // end of the gated describe above beforeAll
