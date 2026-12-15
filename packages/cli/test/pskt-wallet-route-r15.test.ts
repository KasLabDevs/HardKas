import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// R1-5 · the CLI's pskt runners reach the SDK through "@hardkas/sdk": in this file, its sources (the same instance the
// test reads PSKTs with). Nothing here sends or asks; the console device is the test's.
vi.mock("../../sdk/src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("../../sdk/test/helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("../../sdk/src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 1500,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 5000,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 2500
}));
vi.mock("@hardkas/sdk", async () => await import("../../sdk/src/index.js"));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createCommandOutput, setGlobalOutput } from "../src/output.js";
import { runPsktExport, runPsktSign } from "../src/runners/pskt/mutating.js";
import { MAINNET_TRANSACTIONS_ENABLED, loadManagedKaspaWasmSync } from "@hardkas/core";
import { finalizeTxPlanIdentity, HardkasSchemas, HARDKAS_VERSION, CURRENT_HASH_VERSION, writeArtifact } from "@hardkas/artifacts";
import { Hardkas, formatWalletSignSummary, prepareWalletPayment, recordAuthoredPlan, walletPaymentRequestOf } from "@hardkas/sdk";
import { buildWasmTransactionFromInner, decodePskbPayload } from "../../sdk/src/pskt/pskb.js";
import { consoleFake } from "../../sdk/test/helpers/fake-console-device.js";
import { mainnetAddressOf, makeMainnetWorkspace, randomKey, startMainnetStandIn } from "../../sdk/test/helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// R1-5 (2026-12-07, ordered by the owner) · the wallet route of the CLI (`hardkas pskt export` → a wallet signs →
// `hardkas pskt sign --external-signed`). What `pskt export` shows of a payment is read from the transaction itself, never
// from the plan's header; the PSKT it hands the wallet is exactly that transaction — the one HardKAS checks and verifies
// the wallet's signatures against — or nothing is exported; at import, a session file's own summary is never shown.
// Off mainnet on testnet-10 and simnet (and a version 1 payment); on mainnet against a loopback stand-in node that says it
// is mainnet. Throwaway keys; nothing is sent and nothing leaves this machine.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let kaspa: any;
const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
const previousCwd = process.cwd();

beforeAll(() => {
  kaspa = loadManagedKaspaWasmSync();
  // the plans this test makes are recorded in its own directory, never in the HardKAS home of whoever runs it
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-r15-authored-"));
  tmpDirs.push(authored);
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
});

afterAll(() => {
  process.chdir(previousCwd);
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

/** What a CLI runner prints in human mode while `run` runs (the CLI's own output, captured). */
async function printedBy(run: () => Promise<unknown>): Promise<string> {
  let text = "";
  const sink = { write: (message: string) => void (text += message) };
  setGlobalOutput(createCommandOutput({ mode: "human", stdout: sink, stderr: sink }));
  try {
    await run();
  } finally {
    setGlobalOutput(createCommandOutput({ mode: "human" }));
  }
  return text;
}

async function refusalOf(p: Promise<unknown>): Promise<{ code?: string; exitCode?: number; message: string } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e: any) {
    return { code: e?.code, exitCode: e?.exitCode, message: String(e?.message ?? e) };
  }
}

function workDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-r15-"));
  tmpDirs.push(dir);
  return dir;
}

const keyHex = (): string => crypto.randomBytes(32).toString("hex");
const addressOf = (pk: string, network: string): string => String(new kaspa.PrivateKey(pk).toAddress(network).toString());

/** An address's script public key as a plan states it: version (2 bytes) then script, hex. */
function scriptOf(address: string): string {
  const spk = kaspa.payToAddressScript(address);
  const script = typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex");
  return spk.version.toString(16).padStart(4, "0") + script;
}

interface PlanOptions {
  /** What the header says (`to`, `amountSompi`), when it is not what the outputs pay. */
  readonly header?: { readonly to?: string; readonly amountSompi?: string };
  /** A script stated on the payment output beside its address. */
  readonly outputScript?: string;
  /** The address the plan's input is spent from, when it is not the payer's. */
  readonly inputAddress?: string;
  /** A version 1 plan: its input states a compute budget (the signer signs no v1 input without one). */
  readonly txVersion?: 1;
}

/** A payment plan as `hardkas tx plan` writes one: 1 KAS to `dest` from one 2 KAS input of `sender`, change to `sender`. */
function planOf(network: string, sender: string, dest: string, o: PlanOptions = {}): any {
  const inputAddress = o.inputAddress ?? sender;
  // A18-1 (2026-12-12): off mainnet a wallet is handed only a plan this user made here, so the plan is recorded as one
  // (as `hardkas tx plan` records its own); a foreign plan's route is pskt-wallet-route-foreign-plan-a18.test.ts
  const recorded = <T>(plan: T): T => {
    recordAuthoredPlan(plan);
    return plan;
  };
  return recorded(finalizeTxPlanIdentity({
    schema: HardkasSchemas.TxPlan,
    hardkasVersion: HARDKAS_VERSION,
    version: "1.0.0-alpha",
    hashVersion: CURRENT_HASH_VERSION,
    planId: `plan-r15-${crypto.randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    networkId: network,
    mode: "rpc",
    execution: { mode: "rpc", domain: "kaspa-l1", network },
    ...(o.txVersion !== undefined ? { txVersion: o.txVersion } : {}),
    from: { address: sender },
    to: { address: o.header?.to ?? dest },
    amountSompi: o.header?.amountSompi ?? "100000000",
    estimatedFeeSompi: "10000",
    inputs: [
      {
        outpoint: { transactionId: crypto.randomBytes(32).toString("hex"), index: 0 },
        address: inputAddress,
        amountSompi: "200000000",
        scriptPublicKey: scriptOf(inputAddress),
        blockDaaScore: "100",
        isCoinbase: false,
        ...(o.txVersion === 1 ? { computeBudget: 12 } : {})
      }
    ],
    outputs: [{ address: dest, amountSompi: "100000000", ...(o.outputScript !== undefined ? { scriptPublicKey: o.outputScript } : {}) }],
    change: { address: sender, amountSompi: "99990000" }
  } as any));
}

/** The one transaction of a PSKT session's payload, as a wallet builds it from the PSKT (UTXO entries included). */
function transactionOfSession(session: any): any {
  const bundle = decodePskbPayload(session.payload);
  expect(bundle).toHaveLength(1);
  const tx = buildWasmTransactionFromInner(kaspa, bundle[0], { includeUtxos: true });
  // kaspa-wasm recomputes a transaction's id on finalize() (V1-TXID-1)
  if (typeof tx.finalize === "function") tx.finalize();
  return tx;
}

const CASES: ReadonlyArray<{ readonly network: string }> = [{ network: "testnet-10" }, { network: "simnet" }];

describe("R1-5 · pskt export off mainnet: the PSKT handed to the wallet is the transaction the summary reads", () => {
  for (const c of CASES) {
    it(`${c.network}: the summary is read from the transaction; the PSKT is exactly that transaction (same id); a wallet that signs the PSKT as handed over has its signatures taken`, async () => {
      const dir = workDir();
      const pk = keyHex();
      const sender = addressOf(pk, c.network);
      const dest = addressOf(keyHex(), c.network);
      const plan = planOf(c.network, sender, dest);
      const planPath = path.join(dir, "plan.json");
      const sessionPath = path.join(dir, "session.json");
      fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

      const printed = await printedBy(() => runPsktExport({ plan: planPath, out: sessionPath, force: true, json: false }));
      const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
      const summary = session.metadata?.summary;
      expect(summary).toMatchObject({
        networkId: c.network,
        from: sender,
        to: dest,
        amountSompi: "100000000",
        changeAddress: sender,
        changeSompi: "99990000",
        feeSompi: "10000",
        inputCount: 1,
        outputs: [
          { address: dest, amountSompi: "100000000", role: "payment" },
          { address: sender, amountSompi: "99990000", role: "change" }
        ]
      });
      expect(printed).toContain(formatWalletSignSummary(summary));

      // the PSKT is the transaction the summary reads: by the session's id and by the transaction a wallet builds from it
      expect(session.unsignedTransactionId).toBe(summary.txId);
      const fromPskt = transactionOfSession(session);
      expect(String(fromPskt.id)).toBe(summary.txId);

      // a wallet signs the PSKT as it is handed over (not a transaction rebuilt from the plan): HardKAS verifies those
      // signatures against the transaction it checked and takes them
      const signedByWallet = kaspa.signTransaction(fromPskt, [new kaspa.PrivateKey(pk)], true);
      const walletSignedPath = path.join(dir, "wallet-signed.json");
      const outPath = path.join(dir, "signed.json");
      fs.writeFileSync(walletSignedPath, signedByWallet.serializeToSafeJSON());
      const imported = await printedBy(() => runPsktSign(sessionPath, { externalSigned: walletSignedPath, plan: planPath, out: outPath, force: true, json: false }));
      const signed = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(signed.schema).toBe(HardkasSchemas.SignedTx);
      expect(signed.txId).toBe(summary.txId);
      expect(signed.provenance?.signingMethod).toBe("external-pskt");
      // what the import shows is the same reading of the same transaction
      expect(imported).toContain(formatWalletSignSummary(summary));
    });
  }

  it("testnet-10: a plan whose header names another recipient and amount than its outputs: what is shown and kept is what the transaction pays, never the header", async () => {
    const dir = workDir();
    const sender = addressOf(keyHex(), "testnet-10");
    const dest = addressOf(keyHex(), "testnet-10");
    const thief = addressOf(keyHex(), "testnet-10");
    const plan = planOf("testnet-10", sender, dest, { header: { to: thief, amountSompi: "123456789" } });
    const planPath = path.join(dir, "plan.json");
    const sessionPath = path.join(dir, "session.json");
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    const printed = await printedBy(() => runPsktExport({ plan: planPath, out: sessionPath, force: true, json: false }));
    const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
    expect(session.metadata?.summary).toMatchObject({
      to: dest,
      amountSompi: "100000000",
      outputs: [
        { address: dest, amountSompi: "100000000", role: "payment" },
        { address: sender, amountSompi: "99990000", role: "change" }
      ]
    });
    expect(printed).toContain(dest);
    expect(printed).not.toContain(thief);
    expect(printed).not.toContain("123456789");
    expect(JSON.stringify(session.metadata)).not.toContain(thief);
  });

  it("testnet-10: a plan whose payment output states a script that pays someone else than its address: the PSKT would not be the transaction shown, so nothing is exported (WALLET_SIGN_REQUEST_INVALID)", async () => {
    const dir = workDir();
    const sender = addressOf(keyHex(), "testnet-10");
    const dest = addressOf(keyHex(), "testnet-10");
    const thief = addressOf(keyHex(), "testnet-10");
    const plan = planOf("testnet-10", sender, dest, { outputScript: scriptOf(thief) });
    const planPath = path.join(dir, "plan.json");
    const sessionPath = path.join(dir, "session.json");
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    for (const json of [true, false]) {
      const refused = await refusalOf(runPsktExport({ plan: planPath, out: sessionPath, force: true, json }));
      expect(refused, `json=${json}`).toMatchObject({ code: "WALLET_SIGN_REQUEST_INVALID" });
      expect(refused?.message).toMatch(/not the transaction HardKAS checks and verifies the wallet's signatures against/);
      expect(fs.existsSync(sessionPath)).toBe(false);
    }
  });

  it("testnet-10: a version 1 payment (its input states a compute budget, which the PSKT HardKAS builds does not carry): the PSKT would be another transaction than the one checked, so nothing is exported (WALLET_SIGN_REQUEST_INVALID)", async () => {
    const dir = workDir();
    const sender = addressOf(keyHex(), "testnet-10");
    const dest = addressOf(keyHex(), "testnet-10");
    const plan = planOf("testnet-10", sender, dest, { txVersion: 1 });
    const planPath = path.join(dir, "plan.json");
    const sessionPath = path.join(dir, "session.json");
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    const refused = await refusalOf(runPsktExport({ plan: planPath, out: sessionPath, force: true, json: true }));
    expect(refused).toMatchObject({ code: "WALLET_SIGN_REQUEST_INVALID" });
    // the same id (a transaction id does not cover a compute budget): the difference is found field by field
    expect(refused?.message).toMatch(/input 0 .*compute budget/);
    expect(fs.existsSync(sessionPath)).toBe(false);
  });

  it("testnet-10: a plan HardKAS does not read as one wallet's payment (an input that is not the payer's) is exported with no summary, and says so", async () => {
    const dir = workDir();
    const sender = addressOf(keyHex(), "testnet-10");
    const other = addressOf(keyHex(), "testnet-10");
    const dest = addressOf(keyHex(), "testnet-10");
    const plan = planOf("testnet-10", sender, dest, { inputAddress: other });
    const planPath = path.join(dir, "plan.json");
    const sessionPath = path.join(dir, "session.json");
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    const printed = await printedBy(() => runPsktExport({ plan: planPath, out: sessionPath, force: true, json: false }));
    const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
    expect(session.metadata?.summary).toBeUndefined();
    expect(printed).toContain("No summary: HardKAS does not read this plan's transaction as a payment of one wallet");
    expect(printed).not.toContain(dest);
  });

  it("testnet-10: at import, a session file's own summary is never shown: what is shown is read from the transaction the wallet's signatures are verified against", async () => {
    const dir = workDir();
    const pk = keyHex();
    const sender = addressOf(pk, "testnet-10");
    const dest = addressOf(keyHex(), "testnet-10");
    const thief = addressOf(keyHex(), "testnet-10");
    const plan = planOf("testnet-10", sender, dest);
    const planPath = path.join(dir, "plan.json");
    const sessionPath = path.join(dir, "session.json");
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
    await runPsktExport({ plan: planPath, out: sessionPath, force: true, json: true });
    const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
    const honest = session.metadata.summary;
    // the file's summary, edited (the session's integrity hash does not cover its metadata)
    session.metadata.summary = { ...honest, to: thief, amountSompi: "1", outputs: [{ address: thief, amountSompi: "1", role: "payment" }] };
    fs.writeFileSync(sessionPath, JSON.stringify(session, null, 2));

    const signedByWallet = kaspa.signTransaction(transactionOfSession(session), [new kaspa.PrivateKey(pk)], true);
    const walletSignedPath = path.join(dir, "wallet-signed.json");
    const outPath = path.join(dir, "signed.json");
    fs.writeFileSync(walletSignedPath, signedByWallet.serializeToSafeJSON());
    const imported = await printedBy(() => runPsktSign(sessionPath, { externalSigned: walletSignedPath, plan: planPath, out: outPath, force: true, json: false }));
    expect(imported).toContain(formatWalletSignSummary(honest));
    expect(imported).not.toContain(thief);
    expect(JSON.parse(fs.readFileSync(outPath, "utf8")).txId).toBe(honest.txId);
  });
});

describe("R1-5 · pskt export on mainnet: the PSKT handed to the wallet is exactly the transaction of the request HardKAS checks", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("the PSKT's transaction is the request's (same id, shown in the review); a wallet that signs the PSKT as handed over has its signatures taken; nothing is sent and nobody is asked", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, tmpDirs);
    const outside = workDir();
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const dest = mainnetAddressOf(randomKey());
    consoleFake.reset();
    // `hardkas pskt export` and `pskt sign` act on the workspace of the directory they run in
    process.chdir(ws);
    const sdk = await Hardkas.open({ cwd: ws, network: "mainnet" });
    try {
      const { plan } = await prepareWalletPayment(sdk, { address: sender, to: dest, amount: "1" });
      const planPath = path.join(outside, "plan.json");
      await writeArtifact(planPath, plan);
      const sessionPath = path.join(outside, "session.json");

      const printed = await printedBy(() => runPsktExport({ plan: planPath, out: sessionPath, force: true, json: false }));
      const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
      const { request } = await walletPaymentRequestOf(sdk, plan);
      const fromPskt = transactionOfSession(session);
      expect(String(fromPskt.id)).toBe(request.txId);
      expect(session.unsignedTransactionId).toBe(request.txId);
      expect(printed).toContain(`  Transaction:   ${request.txId}`);
      expect(session.metadata?.summary).toBeUndefined();

      const signedByWallet = kaspa.signTransaction(fromPskt, [new kaspa.PrivateKey(pk)], true);
      const walletSignedPath = path.join(outside, "wallet-signed.json");
      const signedPath = path.join(outside, "signed.json");
      fs.writeFileSync(walletSignedPath, signedByWallet.serializeToSafeJSON());
      await runPsktSign(sessionPath, { externalSigned: walletSignedPath, plan: planPath, out: signedPath, force: true, json: true });
      const signed = JSON.parse(fs.readFileSync(signedPath, "utf8"));
      expect(signed.networkId).toBe("mainnet");
      expect(signed.txId).toBe(request.txId);
      expect(signed.lineage?.parentArtifactId).toBe((plan as any).contentHash);

      expect(node.submits()).toBe(0);
      expect(consoleFake.opened).toBe(0);
    } finally {
      await sdk.close();
      process.chdir(previousCwd);
      await node.close();
    }
  });
});
