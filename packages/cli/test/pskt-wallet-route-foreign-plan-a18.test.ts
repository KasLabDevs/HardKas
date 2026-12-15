import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// The CLI's pskt runners reach the SDK through "@hardkas/sdk": in this file, its sources (the same instance the test
// records plans and reads PSKTs with). The workspace config is a stand-in (loadHardkasConfig).
vi.mock("@hardkas/sdk", async () => await import("../../sdk/src/index.js"));
// (`current` undefined: no workspace — the real loader's defaults for a folder with no config file)
const config = vi.hoisted(() => ({ current: undefined as { path: string | undefined; config: any } | undefined }));
vi.mock("@hardkas/config", async () => {
  const actual: any = await vi.importActual("@hardkas/config");
  return { ...actual, loadHardkasConfig: async (...args: unknown[]) => config.current ?? actual.loadHardkasConfig(...args) };
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createCommandOutput, setGlobalOutput } from "../src/output.js";
import { HardkasExitCode } from "../src/cli-errors.js";
import { runPsktExport, runPsktSign } from "../src/runners/pskt/mutating.js";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { finalizeTxPlanIdentity, HardkasSchemas, HARDKAS_VERSION, CURRENT_HASH_VERSION } from "@hardkas/artifacts";
import { recordAuthoredPlan } from "@hardkas/sdk";
import { buildWasmTransactionFromInner, decodePskbPayload } from "../../sdk/src/pskt/pskb.js";
import { startFakeNode, type FakeNode } from "./helpers/int9-a-fake-node.js";

// -----------------------------------------------------------------------------
// A18-1 (audit of 2026-12-12) · the wallet route off mainnet (`hardkas pskt export` → a wallet signs →
// `hardkas pskt sign --external-signed`). A signature does not commit to a network, and a plan file's network label and
// address prefixes are the file's own word: a plan that calls itself testnet-10 can spend an output of mainnet, and what
// a wallet signs for it is valid there. The route used to trust the label: it asked no node and no authorship record.
// Now a plan is handed to a wallet, and a wallet's signature of it taken, only when this user made that exact plan here
// (PLAN-AUTHORSHIP-1), or with `--foreign-plan` AND the signer's own node listing every input as unspent (as `pskt sign`
// requires of a session it signs with a key, A1). Throwaway keys; loopback stand-in nodes (wRPC JSON); nothing is sent.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let kaspa: any;
const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let dir = "";
/** A testnet-10 node that lists the one outpoint `LISTED` at the victim's address, and one that lists nothing. */
let listing: FakeNode;
let empty: FakeNode;

const victimKey = crypto.randomBytes(32).toString("hex");
const attackerKey = crypto.randomBytes(32).toString("hex");
const LISTED = crypto.randomBytes(32).toString("hex");

const addressOf = (pk: string, network: string): string => String(new kaspa.PrivateKey(pk).toAddress(network).toString());
function scriptOf(address: string): string {
  const spk = kaspa.payToAddressScript(address);
  const script = typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex");
  return spk.version.toString(16).padStart(4, "0") + script;
}

beforeAll(async () => {
  kaspa = loadManagedKaspaWasmSync();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-a18-1-"));
  tmpDirs.push(dir);
  // the plans this test records are recorded in its own directory, never in the HardKAS home of whoever runs it
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-a18-1-authored-"));
  tmpDirs.push(authored);
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
  listing = await startFakeNode("a18-1-listing", {
    network: "testnet-10",
    utxos: [{ address: addressOf(victimKey, "testnet-10"), transactionId: LISTED, index: 0, amount: "200000000", blockDaaScore: "100" }]
  });
  empty = await startFakeNode("a18-1-empty", { network: "testnet-10", utxos: [] });
});
afterAll(async () => {
  await listing?.close();
  await empty?.close();
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
beforeEach(() => {
  config.current = undefined;
});

const workspace = (cfg: Record<string, unknown>) => {
  config.current = { path: path.join(dir, "hardkas.config.ts"), config: cfg };
};
const testnetNode = (node: FakeNode) => ({ defaultNetwork: "testnet-10", networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: node.url } } });

/**
 * A payment plan as `hardkas tx plan` writes one, labelled testnet-10: 1 KAS from the victim's one 2 KAS input to the
 * attacker, change to the victim. `outpoint` is what it spends: an outpoint and a P2PK script name no network.
 */
function planOf(outpointId: string): any {
  const victim = addressOf(victimKey, "testnet-10");
  const attacker = addressOf(attackerKey, "testnet-10");
  return finalizeTxPlanIdentity({
    schema: HardkasSchemas.TxPlan,
    hardkasVersion: HARDKAS_VERSION,
    version: "1.0.0-alpha",
    hashVersion: CURRENT_HASH_VERSION,
    planId: `plan-a18-${crypto.randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    networkId: "testnet-10",
    mode: "rpc",
    execution: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" },
    from: { address: victim },
    to: { address: attacker },
    amountSompi: "100000000",
    estimatedFeeSompi: "10000",
    inputs: [{ outpoint: { transactionId: outpointId, index: 0 }, address: victim, amountSompi: "200000000", scriptPublicKey: scriptOf(victim), blockDaaScore: "100", isCoinbase: false }],
    outputs: [{ address: attacker, amountSompi: "100000000" }],
    change: { address: victim, amountSompi: "99990000" }
  } as any);
}

interface Outcome {
  readonly ok: boolean;
  readonly code?: string | undefined;
  readonly exitCode?: number | undefined;
  readonly message: string;
}

async function quietly(run: () => Promise<unknown>): Promise<Outcome> {
  const sink = { write: () => undefined };
  setGlobalOutput(createCommandOutput({ mode: "human", stdout: sink, stderr: sink }));
  try {
    await run();
    return { ok: true, message: "" };
  } catch (e: any) {
    return { ok: false, code: e?.code, exitCode: e?.exitCode, message: String(e?.message ?? e) };
  } finally {
    setGlobalOutput(createCommandOutput({ mode: "human" }));
  }
}

let n = 0;
function files(plan: any): { planPath: string; sessionPath: string; walletSignedPath: string; outPath: string } {
  const base = path.join(dir, `case-${++n}`);
  fs.mkdirSync(base);
  const planPath = path.join(base, "plan.json");
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  return { planPath, sessionPath: path.join(base, "session.json"), walletSignedPath: path.join(base, "wallet-signed.json"), outPath: path.join(base, "signed.json") };
}

const exportPlan = (f: { planPath: string; sessionPath: string }, more: { foreignPlan?: boolean; network?: string } = {}) =>
  quietly(() => runPsktExport({ plan: f.planPath, out: f.sessionPath, force: true, json: false, ...more }));

/** The wallet signs the PSKT as it was handed over (the victim's key is the same on every network). */
function walletSigns(f: { sessionPath: string; walletSignedPath: string }): void {
  const session = JSON.parse(fs.readFileSync(f.sessionPath, "utf8"));
  const bundle = decodePskbPayload(session.payload);
  const tx = buildWasmTransactionFromInner(kaspa, bundle[0], { includeUtxos: true });
  if (typeof tx.finalize === "function") tx.finalize();
  fs.writeFileSync(f.walletSignedPath, kaspa.signTransaction(tx, [new kaspa.PrivateKey(victimKey)], true).serializeToSafeJSON());
}

const importSigned = (f: { planPath: string; sessionPath: string; walletSignedPath: string; outPath: string }, more: { foreignPlan?: boolean; network?: string } = {}) =>
  quietly(() => runPsktSign(f.sessionPath, { externalSigned: f.walletSignedPath, plan: f.planPath, out: f.outPath, force: true, json: false, ...more }));

describe("A18-1 · pskt export off mainnet: a plan nobody planned here is not handed to a wallet on its own word", () => {
  it("THE ATTACK: a foreign plan labelled testnet-10 that spends an outpoint no testnet node lists → TX_PLAN_NOT_AUTHORED; nothing exported, no node asked", async () => {
    workspace(testnetNode(empty));
    const asked = { listing: listing.methods.length, empty: empty.methods.length };
    const f = files(planOf(crypto.randomBytes(32).toString("hex")));
    const r = await exportPlan(f);
    expect(r).toMatchObject({ ok: false, code: "TX_PLAN_NOT_AUTHORED", exitCode: HardkasExitCode.POLICY_DENIED });
    expect(r.message).toContain("--foreign-plan");
    expect(r.message).toContain("Nothing was exported");
    expect(fs.existsSync(f.sessionPath)).toBe(false);
    expect({ listing: listing.methods.length, empty: empty.methods.length }).toEqual(asked);
  });

  it("the same plan with --foreign-plan: the signer's own node does not list the input → PSKT_INPUT_NOT_ON_NETWORK; nothing exported", async () => {
    workspace(testnetNode(empty));
    const f = files(planOf(crypto.randomBytes(32).toString("hex")));
    const r = await exportPlan(f, { foreignPlan: true });
    expect(r).toMatchObject({ ok: false, code: "PSKT_INPUT_NOT_ON_NETWORK" });
    expect(r.message).toContain("Nothing was exported");
    expect(r.message).not.toContain("Nothing was signed");
    expect(empty.methods).toContain("getUtxosByAddresses");
    expect(fs.existsSync(f.sessionPath)).toBe(false);
  });

  it("--foreign-plan with no node of the signer's own to ask → refused, fail closed (no network, no endpoint, the simulator, another network than the plan's, mainnet)", async () => {
    const plan = planOf(LISTED);
    // no --network and no workspace
    config.current = { path: undefined, config: { networks: {} } };
    let f = files(plan);
    expect(await exportPlan(f, { foreignPlan: true })).toMatchObject({ ok: false, code: "PSKT_SIGNER_NETWORK_REQUIRED" });
    expect(fs.existsSync(f.sessionPath)).toBe(false);
    // a testnet with no rpcUrl
    workspace({ defaultNetwork: "testnet-10", networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "" } } });
    f = files(plan);
    expect(await exportPlan(f, { foreignPlan: true })).toMatchObject({ ok: false, code: "PSKT_INPUTS_UNVERIFIED" });
    expect(fs.existsSync(f.sessionPath)).toBe(false);
    // the simulator
    workspace({ defaultNetwork: "simulated", networks: { simulated: { kind: "simulated", network: "simulated" } } });
    f = files(plan);
    expect(await exportPlan(f, { foreignPlan: true })).toMatchObject({ ok: false, code: "PSKT_INPUTS_UNVERIFIED" });
    // the signer's network is not the plan's: the node of another network proves nothing about this plan's inputs
    workspace({ defaultNetwork: "simnet", networks: { simnet: { kind: "kaspa-node", network: "simnet", rpcUrl: listing.url } } });
    f = files(plan);
    const asked = listing.methods.length;
    expect(await exportPlan(f, { foreignPlan: true })).toMatchObject({ ok: false, code: "PSKT_NETWORK_MISMATCH" });
    expect(listing.methods.length).toBe(asked);
    expect(fs.existsSync(f.sessionPath)).toBe(false);
    // --network mainnet for a plan labelled testnet-10
    workspace(testnetNode(listing));
    f = files(plan);
    expect(await exportPlan(f, { foreignPlan: true, network: "mainnet" })).toMatchObject({ ok: false, code: "MAINNET_SIGNING_DISABLED" });
    expect(fs.existsSync(f.sessionPath)).toBe(false);
  });

  it("control: --foreign-plan and the signer's own node lists every input as unspent → exported", async () => {
    workspace(testnetNode(listing));
    const f = files(planOf(LISTED));
    expect(await exportPlan(f, { foreignPlan: true })).toEqual({ ok: true, message: "" });
    const session = JSON.parse(fs.readFileSync(f.sessionPath, "utf8"));
    expect(session.networkId).toBe("testnet-10");
    expect(listing.methods).toContain("getUtxosByAddresses");
  });

  it("control: a plan this user made here is exported with no flag and no node (offline), whatever the workspace", async () => {
    const plan = planOf(crypto.randomBytes(32).toString("hex"));
    recordAuthoredPlan(plan);
    const asked = { listing: listing.methods.length, empty: empty.methods.length };
    const f = files(plan);
    expect(await exportPlan(f)).toEqual({ ok: true, message: "" });
    expect(fs.existsSync(f.sessionPath)).toBe(true);
    expect({ listing: listing.methods.length, empty: empty.methods.length }).toEqual(asked);
  });

  it("the contentHash of a plan made here on another plan's body is not that plan: refused as foreign", async () => {
    const own = planOf(crypto.randomBytes(32).toString("hex"));
    recordAuthoredPlan(own);
    // someone who can read the user's plan file copies its identity onto a plan that pays more, to someone else
    const other = planOf(crypto.randomBytes(32).toString("hex"));
    const transplanted = { ...other, contentHash: own.contentHash, planId: own.planId };
    const f = files(transplanted);
    const r = await exportPlan(f);
    expect(r).toMatchObject({ ok: false, code: "TX_PLAN_NOT_AUTHORED" });
    expect(fs.existsSync(f.sessionPath)).toBe(false);
    // and one edited after it was planned (an output's amount), its identity left as it was
    const edited = { ...own, outputs: [{ ...own.outputs[0], amountSompi: "150000000" }], change: { ...own.change, amountSompi: "49990000" } };
    const g = files(edited);
    expect(await exportPlan(g)).toMatchObject({ ok: false, code: "TX_PLAN_NOT_AUTHORED" });
    expect(fs.existsSync(g.sessionPath)).toBe(false);
  });
});

describe("A18-1 · pskt sign --external-signed off mainnet: a wallet's signature of a plan nobody planned here", () => {
  it("a foreign plan: refused without --foreign-plan; with it, taken only when the signer's own node lists every input as unspent", async () => {
    workspace(testnetNode(listing));
    const f = files(planOf(LISTED));
    expect(await exportPlan(f, { foreignPlan: true })).toEqual({ ok: true, message: "" });
    walletSigns(f);

    const refused = await importSigned(f);
    expect(refused).toMatchObject({ ok: false, code: "TX_PLAN_NOT_AUTHORED", exitCode: HardkasExitCode.POLICY_DENIED });
    expect(refused.message).toContain("Nothing was imported");
    expect(fs.existsSync(f.outPath)).toBe(false);

    // the node that answers for the signer's network no longer lists it (spent meanwhile, or never of this network)
    workspace(testnetNode(empty));
    const unlisted = await importSigned(f, { foreignPlan: true });
    expect(unlisted).toMatchObject({ ok: false, code: "PSKT_INPUT_NOT_ON_NETWORK" });
    expect(unlisted.message).toContain("Nothing was imported");
    expect(fs.existsSync(f.outPath)).toBe(false);

    workspace(testnetNode(listing));
    expect(await importSigned(f, { foreignPlan: true })).toEqual({ ok: true, message: "" });
    const signed = JSON.parse(fs.readFileSync(f.outPath, "utf8"));
    expect(signed.schema).toBe(HardkasSchemas.SignedTx);
    expect(signed.provenance?.signingMethod).toBe("external-pskt");
  });

  it("control: this user's own plan goes round with no flag and no node: exported, signed by the wallet, taken", async () => {
    const plan = planOf(crypto.randomBytes(32).toString("hex"));
    recordAuthoredPlan(plan);
    const f = files(plan);
    expect(await exportPlan(f)).toEqual({ ok: true, message: "" });
    walletSigns(f);
    expect(await importSigned(f)).toEqual({ ok: true, message: "" });
    expect(JSON.parse(fs.readFileSync(f.outPath, "utf8")).schema).toBe(HardkasSchemas.SignedTx);
  });
});
