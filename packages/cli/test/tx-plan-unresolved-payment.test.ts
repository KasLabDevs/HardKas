import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";

// MAINNET-ONE-DOOR-1 · the console device is played by the test (nothing in HardKAS answers the question). The CLI's
// runners reach the SDK through "@hardkas/sdk": in this file, its sources, so the door they reach asks the test's console
// device. The send's own connection is the real one, to the loopback stand-in below; a submit the stand-in holds is let
// go of by the test, so the door's request time limit is the real one here.
vi.mock("../../sdk/src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("../../sdk/test/helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("../../sdk/src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 1500,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 5000,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 30_000
}));
vi.mock("@hardkas/sdk", async () => await import("../../sdk/src/index.js"));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { MAINNET_TRANSACTIONS_ENABLED, asNetworkId, loadManagedKaspaWasmSync, systemRuntimeContext } from "@hardkas/core";
import { loadHardkasConfig } from "@hardkas/config";
import { createTxObservationArtifact, deriveObserverId, submitOutcomeOf, writeArtifact } from "@hardkas/artifacts";
import { officialTxIdOf } from "@hardkas/kaspa-rpc";
import { Hardkas, walletPaymentRequestOf } from "@hardkas/sdk";
import { runPsktExport, runPsktSign } from "../src/runners/pskt/mutating.js";
import { runTxPlan } from "../src/runners/tx-plan-runner.js";
import { runTxSend } from "../src/runners/tx-send-runner.js";
import { consoleFake, stdinIsTerminal } from "../../sdk/test/helpers/fake-console-device.js";

// MB-02 (review of the mainnet branch, R-2) · the CLI's own road to a second payment, in process and on the sources:
// `hardkas tx plan` → `hardkas pskt export` → the wallet signs outside HardKAS → `pskt sign --external-signed` (checked
// against the plan in this workspace's store, MAINNET-ONE-DOOR-1 / R-14) → `hardkas tx send`, which asks the person at
// the console and sends through the one door, gets no answer from the node → `hardkas tx plan` for the same payment.
// The records are the ones those commands write; nothing here is written by hand except the observations (and the
// plan copy `hardkas tx plan` keeps in the store). The "mainnet node" is a loopback stand-in that says it is mainnet;
// nothing leaves this machine.
//
// Each case uses its own amount: the rule is per payment (sender, recipient, amount), so the cases do not meet.

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

let kaspa: any;
const DAA = 50_000_000;
const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
const previousCwd = process.cwd();
let restoreStdin: (() => void) | undefined;

function spkHex(address: string): string {
  const spk = kaspa.payToAddressScript(address);
  const script = typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex");
  return spk.version.toString(16).padStart(4, "0") + script;
}

/** The coin of a generation the stand-in lists for an address: its transaction id is derived from both. */
function coinOf(address: string, generation: number): { transactionId: string; index: number } {
  return { transactionId: crypto.createHash("sha256").update(`coin ${generation} of ${address}`).digest("hex"), index: 0 };
}

/**
 * A loopback node that says it is mainnet and lists, for each address, one coin of each generation it holds now (the
 * first by default). A submit is answered ("answer"), loses its connection before any answer ("drop"), or is kept
 * waiting until the test lets go of it ("hold").
 */
async function startMainnetStandIn() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.on("listening", () => r()));
  const methods: string[] = [];
  let connections = 0;
  let submitMode: "answer" | "drop" | "hold" = "answer";
  let generations: number[] = [0];
  const held: WebSocket[] = [];
  server.on("connection", (socket) => {
    connections++;
    socket.on("message", (data) => {
      const text = String(data);
      const id = /"id"\s*:\s*(\d+)/.exec(text)?.[1];
      const method = /"method"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "?";
      let params: any;
      try {
        params = JSON.parse(text.replace(/"id"\s*:\s*\d+/, '"id":0')).params;
      } catch {
        params = undefined;
      }
      methods.push(method);
      if (!id) return;
      const ok = (result: unknown) => socket.send(`{"id":${id},"method":"${method}","params":${JSON.stringify(result)}}`);
      const err = (message: string) => socket.send(`{"id":${id},"error":{"code":1,"message":${JSON.stringify(message)}}}`);
      switch (method) {
        case "getServerInfo":
          return ok({ rpcApiVersion: 1, rpcApiRevision: 0, networkId: "mainnet", isSynced: true, isUtxoIndexed: true, hasUtxoIndex: true, serverVersion: "2.1.0", virtualDaaScore: DAA });
        case "getBlockDagInfo":
          return ok({
            network: "mainnet",
            networkName: "mainnet",
            blockCount: 10,
            headerCount: 10,
            tipHashes: ["00".repeat(32)],
            difficulty: 1,
            pastMedianTime: Date.now(),
            virtualParentHashes: ["00".repeat(32)],
            virtualDaaScore: DAA,
            sink: "00".repeat(32),
            pruningPointHash: "11".repeat(32)
          });
        case "getSinkBlueScore":
          return ok({ blueScore: DAA });
        case "getFeeEstimate":
          return ok({ estimate: { priorityBucket: { feerate: 1, estimatedSeconds: 1 }, normalBuckets: [], lowBuckets: [] } });
        case "getBalanceByAddress":
          return ok({ balance: 100_00000000 });
        case "getBalancesByAddresses":
          return ok({ entries: (params?.addresses ?? []).map((address: string) => ({ address, balance: 100_00000000 })) });
        case "getUtxosByAddresses":
          return ok({
            entries: (params?.addresses ?? []).flatMap((address: string) =>
              generations.map((generation) => ({
                address,
                outpoint: coinOf(address, generation),
                utxoEntry: { amount: 100_00000000, scriptPublicKey: spkHex(address), blockDaaScore: DAA - 100_000, isCoinbase: false }
              }))
            )
          });
        case "getMempoolEntriesByAddresses":
          return ok({ entries: [] });
        case "getMempoolEntry":
          return err("transaction does not exist in mempool");
        case "submitTransaction":
          // the node may have received the transaction; the connection is lost before any answer
          if (submitMode === "drop") return socket.terminate();
          // ... or the answer does not come while the test looks at what the send has left on disk
          if (submitMode === "hold") return void held.push(socket);
          return ok({ transactionId: officialTxIdOf(params?.transaction) });
        default:
          return err(`stand-in does not implement ${method}`);
      }
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}`,
    methods,
    connections: () => connections,
    submits: (mode: "answer" | "drop" | "hold") => {
      submitMode = mode;
    },
    /** The submits kept waiting lose their connection now, with no answer. */
    letGoOfHeld: () => {
      for (const socket of held.splice(0)) socket.terminate();
    },
    /** The coins each address holds from now on, by generation: what is planned next spends one of them. */
    coins: (...listed: number[]) => {
      generations = listed;
    },
    close: () =>
      new Promise<void>((r) => {
        for (const c of server.clients) c.terminate();
        server.close(() => r());
      })
  };
}

function makeWorkspace(rpcUrl: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-unresolved-"));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, ".hardkas"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "hardkas.config.ts"),
    `export default {
      experimental: true,
      networks: { mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: ${JSON.stringify(rpcUrl)}, allowMainnet: true } },
      execution: { default: "mainnet", targets: { mainnet: { mode: "rpc", domain: "kaspa-l1", network: "mainnet", networkConfig: "mainnet" } } },
      network: { allowPublic: true }
    };\n`
  );
  return dir;
}

let node: Awaited<ReturnType<typeof startMainnetStandIn>>;
let workspace: string;
let outside: string;
let attempts: string;
let config: any;
let senderKey: string;
let sender: string;
let recipient: string;

const submitsSeen = () => node.methods.filter((m) => m === "submitTransaction").length;

const plan = (amount: string, extra: Record<string, unknown> = {}) =>
  runTxPlan({ from: sender, to: recipient, amount, networkId: "mainnet", provider: "auto", config, workspaceRoot: workspace, ...extra });

async function refusalOf(p: Promise<unknown>): Promise<{ code?: string; reason?: string; source?: string; phase?: string; message: string } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e: any) {
    return { code: e?.code, reason: e?.metadata?.reason, source: e?.metadata?.source, phase: e?.metadata?.phase, message: String(e?.message ?? e) };
  }
}

async function until(condition: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/**
 * The transaction a wallet is handed for a plan: the one `pskt sign --external-signed` checks the wallet's signature
 * against on mainnet (rebuilt from the checked plan in this workspace's store).
 */
async function transactionToSign(planArtifact: any): Promise<string> {
  const sdk = await Hardkas.open({ cwd: workspace, network: "mainnet", policy: { allowPublic: true } });
  try {
    return (await walletPaymentRequestOf(sdk, planArtifact)).request.txJsonString;
  } finally {
    await sdk.close();
  }
}

/**
 * `hardkas tx plan --out plan.json` (the file the user named and the copy the command keeps in the store), `hardkas pskt
 * export`, the wallet signs, `hardkas pskt sign --external-signed --plan plan.json --out signed.json`: the plan and the
 * signed artifact (written where the user said; on mainnet `sdk.tx.sign` signs it into the plan, and stores it).
 */
async function planAndSign(amount: string, tag: string): Promise<{ plan: any; signed: any }> {
  const made: any = await plan(amount);
  const planPath = path.join(outside, `plan-${tag}.json`);
  await writeArtifact(planPath, made);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await writeArtifact(path.join(workspace, ".hardkas", "artifacts", `${stamp}-${tag}-${made.planId}.plan.json`), made);
  const sessionPath = path.join(outside, `session-${tag}.json`);
  const walletSignedPath = path.join(outside, `wallet-signed-${tag}.json`);
  const signedPath = path.join(outside, `signed-${tag}.json`);
  await runPsktExport({ plan: planPath, out: sessionPath, force: true, json: true });
  const toSign = kaspa.Transaction.deserializeFromSafeJSON(await transactionToSign(made));
  fs.writeFileSync(walletSignedPath, kaspa.signTransaction(toSign, [new kaspa.PrivateKey(senderKey)], true).serializeToSafeJSON());
  await runPsktSign(sessionPath, { externalSigned: walletSignedPath, plan: planPath, out: signedPath, force: true, json: true });
  return { plan: made, signed: JSON.parse(fs.readFileSync(signedPath, "utf8")) };
}

/**
 * `hardkas tx send signed.json`: sdk.tx.send in its terminal mode checks, then asks at the console, where the person
 * types the code the question shows (if it is asked: a refusal before the question asks nothing), then sends.
 */
function send(signed: any) {
  consoleFake.answers = ["code"];
  return runTxSend({ signedArtifact: signed, config, workspaceRoot: workspace, confirm: "terminal" });
}

/** The workspace sees `txId` accepted by a chain block (what `hardkas tx status` / `tx wait` record). */
function seeAccepted(txId: string): void {
  const observation = createTxObservationArtifact(
    {
      networkId: asNetworkId("mainnet") as any,
      mode: "rpc",
      subject: { txId },
      observer: {
        observerId: deriveObserverId({ kind: "rpc", target: "mainnet", locator: node.url }),
        kind: "rpc",
        networkId: asNetworkId("mainnet") as any,
        serverVersion: "2.1.0",
        capabilities: { reorgAware: true },
        description: "observation obtained through the configured RPC observer"
      },
      point: { virtualDaaScore: String(DAA + 50), sinkHash: "f0".repeat(32), sinkBlueScore: String(DAA + 50) },
      finding: { type: "chain_accepted", acceptingBlockHash: "b1".repeat(32), acceptingBlueScore: String(DAA + 40), confirmationsBlue: "10" },
      evidence: [{ method: "test", params: {}, responseDigest: "0".repeat(64) }]
    } as any,
    systemRuntimeContext as any
  );
  const observations = path.join(workspace, ".hardkas", "artifacts", "observations");
  fs.mkdirSync(observations, { recursive: true });
  fs.writeFileSync(path.join(observations, `accepted-${txId.slice(0, 16)}.json`), JSON.stringify(observation, null, 2));
}

beforeAll(async () => {
  kaspa = loadManagedKaspaWasmSync();
  node = await startMainnetStandIn();
  workspace = makeWorkspace(node.url);
  attempts = path.join(workspace, ".hardkas", "broadcast-attempts");
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-unresolved-out-"));
  tmpDirs.push(outside);
  // the plans this test makes are recorded in its own directory, never in the HardKAS home of whoever runs it
  process.env.HARDKAS_AUTHORED_PLANS_DIR = path.join(outside, "authored-plans");
  senderKey = crypto.randomBytes(32).toString("hex");
  sender = String(new kaspa.PrivateKey(senderKey).toAddress("mainnet").toString());
  recipient = String(new kaspa.PrivateKey(crypto.randomBytes(32).toString("hex")).toAddress("mainnet").toString());
  config = (await loadHardkasConfig({ workspaceRoot: workspace })).config;
  // `hardkas pskt export` and `pskt sign` act on the workspace of the directory they run in
  process.chdir(workspace);
});

beforeEach(() => {
  consoleFake.reset();
  restoreStdin = stdinIsTerminal();
});

afterEach(() => {
  restoreStdin?.();
  restoreStdin = undefined;
  node.letGoOfHeld();
  node.submits("answer");
  node.coins(0);
});

afterAll(async () => {
  process.chdir(previousCwd);
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  await node?.close();
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("MB-02 (R-2) · hardkas tx plan after a send whose outcome nobody knows", () => {
  it("plan, external signature, a send the node never answers: the same payment is not planned again until its outcome is known, or the user says a second payment is meant", async () => {
    // 1 · hardkas tx plan --out plan.json  2 · hardkas pskt export, the wallet signs, hardkas pskt sign --external-signed
    const { plan: first, signed } = await planAndSign("1", "first");
    // what `pskt sign --external-signed` wrote is the plan's transaction, signed into the plan
    expect(signed.lineage?.parentArtifactId).toBe(first.contentHash);
    expect(signed.networkId).toBe("mainnet");

    // 3 · hardkas tx send signed.json: the person types the code, the transaction goes out, the node never answers
    node.submits("drop");
    const sent = await send(signed);
    node.submits("answer");
    // what the question showed: the plan of this workspace, the one input as the node lists it (100 KAS), and the fee
    const shown = consoleFake.text();
    expect(consoleFake.opened).toBe(1);
    expect(shown).toContain("  Inputs:        1, holding 100 KAS (10000000000 sompi), as the node lists them now");
    expect(shown).toContain(`  Plan:          ${first.contentHash} (planned by this user on this computer)`);
    expect(shown).toMatch(/Fee: +[0-9.]+ KAS \(\d+ sompi\) = what the inputs hold above the outputs total/);
    expect(shown).not.toContain("NOT SHOWN");
    expect(sent.accepted).toBe(false);
    expect(sent.txId).toBe(signed.txId);
    expect(submitOutcomeOf((sent.receipt as any).submitResult)).toBe("unknown");
    expect(submitsSeen()).toBe(1);
    // what the send recorded: its fee names the plan, which is how the payment is recognised with no signed artifact here
    expect((sent.receipt as any).fee?.planArtifactId).toBe(first.contentHash);
    // the fee the person was shown is the fee the send derived and recorded
    expect(shown).toContain(`(${(sent.receipt as any).fee?.feeSompi} sompi) = what the inputs hold above the outputs total`);
    // the record took the place of the note the send wrote before it asked the node
    expect(fs.existsSync(attempts)).toBe(false);

    // 4 · hardkas tx plan for the same payment: refused before the node is asked anything
    const before = { connections: node.connections(), calls: node.methods.length };
    const refused = await refusalOf(plan("1"));
    expect(refused).toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment", source: "submission", phase: "plan" });
    expect(refused!.message).toContain(`hardkas tx status ${signed.txId}`);
    expect(refused!.message).toContain("hardkas tx plan ... --allow-new-payment-after-unknown");
    expect(refused!.message).toContain("Nothing was planned.");
    expect(node.connections()).toBe(before.connections);
    expect(node.methods.length).toBe(before.calls);

    // a payment that is not that one is planned as always
    expect((await plan("2")).amountSompi).toBe("200000000");
    // the user states that a second payment of the same amount to the same recipient is meant
    const second = await plan("1", { allowNewPaymentAfterUnknown: true });
    expect(second.amountSompi).toBe("100000000");
    // ... which is said for that plan only: the next one is refused again
    expect(await refusalOf(plan("1"))).toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment" });

    // 5 · the workspace sees the first transaction accepted: the refusal ends
    seeAccepted(signed.txId);
    expect((await plan("1")).amountSompi).toBe("100000000");
  });

  it("two plans of one payment made before any trouble: once the first is sent and gets no answer, the second is not sent", async () => {
    const a = await planAndSign("3", "a");
    // the wallet's coins changed meanwhile: the second plan of the same payment spends another input
    node.coins(1);
    const b = await planAndSign("3", "b");
    expect(b.signed.txId).not.toBe(a.signed.txId);
    // the node lists both coins from now on: what each send's preflight reads is there
    node.coins(0, 1);

    node.submits("drop");
    const sentA = await send(a.signed);
    node.submits("answer");
    expect(submitOutcomeOf((sentA.receipt as any).submitResult)).toBe("unknown");
    expect(consoleFake.opened).toBe(1);

    // the second plan is older than the trouble, so no planner refused it. The send does, before the question and before
    // the node is asked to send
    const before = submitsSeen();
    const refused = await refusalOf(send(b.signed));
    expect(refused).toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment", source: "submission", phase: "send" });
    expect(refused!.message).toContain(`Refusing to send transaction ${b.signed.txId}`);
    expect(refused!.message).toContain(`hardkas tx status ${a.signed.txId}`);
    expect(refused!.message).toContain("hardkas tx plan --allow-new-payment-after-unknown");
    expect(refused!.message).toContain("Nothing was sent or recorded.");
    expect(submitsSeen()).toBe(before);
    expect(consoleFake.opened).toBe(1);
    expect(fs.existsSync(attempts)).toBe(false);

    // sending the FIRST transaction again is not that case: it is the same transaction, which cannot pay twice (the
    // send's own rule answers it: one submission per transaction), and nobody is asked
    const again = await refusalOf(send(a.signed));
    expect(again?.code).toBe("TX_ALREADY_SUBMITTED");
    expect(submitsSeen()).toBe(before);
    expect(consoleFake.opened).toBe(1);

    // the workspace sees the first transaction accepted: its outcome is known, and sending the second one is the user's
    // decision again (the question at the console still stands before it)
    seeAccepted(a.signed.txId);
    const sentB = await send(b.signed);
    expect(sentB.accepted).toBe(true);
    expect(consoleFake.opened).toBe(2);
    expect(submitsSeen()).toBe(before + 1);
    expect(fs.existsSync(attempts)).toBe(false);
  });

  it("a send that is cut off mid-broadcast: its note is on disk before the node is asked, and the same payment is not planned meanwhile nor afterwards", async () => {
    const { plan: planned, signed } = await planAndSign("5", "cut-off");
    expect(fs.existsSync(attempts)).toBe(false);
    node.submits("hold");
    const before = submitsSeen();
    const sending = send(signed);
    sending.catch(() => undefined);
    await until(() => submitsSeen() === before + 1, "the submit to reach the node");

    // what a process that ended right now (Ctrl+C, a crash, a power cut) would leave: the note, and no record
    const notes = fs.readdirSync(attempts);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.startsWith(`${signed.txId}.${process.pid}.`)).toBe(true);
    const note = JSON.parse(fs.readFileSync(path.join(attempts, notes[0]!), "utf8"));
    expect(note).toMatchObject({ kind: "broadcast-attempt", version: 1, txId: signed.txId, networkId: "mainnet", from: sender, planArtifactId: planned.contentHash, pid: process.pid });
    expect(note.outputs).toContainEqual({ address: recipient, amountSompi: "500000000" });
    const receipts = path.join(workspace, ".hardkas", "artifacts", "receipts");
    const recordedTxIds = () => (fs.existsSync(receipts) ? fs.readdirSync(receipts).map((f) => JSON.parse(fs.readFileSync(path.join(receipts, f), "utf8")).txId) : []);
    expect(recordedTxIds()).not.toContain(signed.txId);

    const meanwhile = await refusalOf(plan("5"));
    expect(meanwhile).toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment", source: "interrupted-send", phase: "plan" });
    expect(meanwhile!.message).toContain(`an earlier send of this same payment (transaction ${signed.txId}) left no record of its outcome`);
    expect(meanwhile!.message).toContain(`hardkas tx status ${signed.txId} --network mainnet --`);
    expect(meanwhile!.message).toContain("Nothing was planned.");
    // another payment is planned as always, and the statement that a second payment is meant plans this one
    expect((await plan("6")).amountSompi).toBe("600000000");
    expect((await plan("5", { allowNewPaymentAfterUnknown: true })).amountSompi).toBe("500000000");

    // the connection is lost with no answer: the send records an unknown outcome, and the record takes the note's place
    node.letGoOfHeld();
    const sent = await sending;
    node.submits("answer");
    expect(sent.accepted).toBe(false);
    expect(submitOutcomeOf((sent.receipt as any).submitResult)).toBe("unknown");
    expect(fs.existsSync(attempts)).toBe(false);
    expect(await refusalOf(plan("5"))).toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment", source: "submission" });
  });

  it("a broadcast whose submission could not be recorded keeps its note: the same payment is not planned until that transaction is seen accepted", async () => {
    const { signed } = await planAndSign("7", "lost-record");
    const before = submitsSeen();
    const sdk = await Hardkas.open({ cwd: workspace, network: "mainnet", policy: { allowPublic: true } });
    try {
      // the store refuses the one write that would record the submission (a full disk, say)
      const artifacts: any = sdk.artifacts;
      const write = artifacts.write.bind(artifacts);
      artifacts.write = async (artifact: any, ...rest: unknown[]) => {
        if (artifact?.schema === "hardkas.txSubmission.v1") throw new Error("ENOSPC: no space left on device (the test's)");
        return write(artifact, ...rest);
      };
      consoleFake.answers = ["code"];
      const failed = await refusalOf(sdk.tx.send(signed, { confirm: "terminal" }));
      expect(failed).toBeDefined();
      expect(failed!.code).not.toBe("PAYMENT_OUTCOME_UNRESOLVED");
      expect(consoleFake.opened).toBe(1);
    } finally {
      await sdk.close();
    }
    // the node was sent the transaction (and accepted it); the workspace has no record of that, only the note
    expect(submitsSeen()).toBe(before + 1);
    const notes = fs.readdirSync(attempts);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.startsWith(`${signed.txId}.`)).toBe(true);

    expect(await refusalOf(plan("7"))).toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED", reason: "same-payment", source: "interrupted-send" });
    expect((await plan("7", { allowNewPaymentAfterUnknown: true })).amountSompi).toBe("700000000");
    seeAccepted(signed.txId);
    expect((await plan("7")).amountSompi).toBe("700000000");
  });
});
