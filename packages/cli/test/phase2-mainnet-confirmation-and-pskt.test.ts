import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1 · the CLI's pskt runners reach the SDK through "@hardkas/sdk": in this file, its sources, the same
// instance the test plans with. Nothing here sends or asks; the console device is still the test's, so a regression that
// reached the question could never ask the person at this computer.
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
import { requireBroadcastConfirmation } from "../src/broadcast-confirmation.js";
import { createCommandOutput, setGlobalOutput } from "../src/output.js";
import { runPsktExport, runPsktSign } from "../src/runners/pskt/mutating.js";
import { runPsktInspect } from "../src/runners/pskt/inspect.js";
import { MAINNET_TRANSACTIONS_ENABLED, loadManagedKaspaWasmSync } from "@hardkas/core";
import { finalizeTxPlanIdentity, HardkasSchemas, HARDKAS_VERSION, CURRENT_HASH_VERSION, verifyArtifact, writeArtifact } from "@hardkas/artifacts";
import { Hardkas, prepareWalletPayment, recordAuthoredPlan, walletPaymentRequestOf } from "@hardkas/sdk";
import { consoleFake } from "../../sdk/test/helpers/fake-console-device.js";
import { alterPlanCarefully, mainnetAddressOf, makeMainnetWorkspace, randomKey, startMainnetStandIn } from "../../sdk/test/helpers/mainnet-stand-in.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let kaspa: any;
const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
const previousCwd = process.cwd();

beforeAll(() => {
  kaspa = loadManagedKaspaWasmSync();
  // the plans this test makes are recorded in its own directory, never in the HardKAS home of whoever runs it
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-pskt-authored-"));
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

describe("Phase 2 CLI · MA-10 confirmations", () => {
  it("MA-10: requireBroadcastConfirmation permanently forbids --yes and non-TTY on every mainnet spelling and alias", () => {
    const config = { networks: { prod: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: "wss://node.example" } } };
    for (const net of ["mainnet", "kaspa-mainnet", "kaspa", "prod"]) {
      expect(() =>
        requireBroadcastConfirmation({ command: "tx send", network: net, yes: true, config })
      ).toThrow(/MAINNET_CONFIRMATION_REQUIRED|Non-interactive confirmation \(--yes\) is forbidden on mainnet/);
      expect(() =>
        requireBroadcastConfirmation({ command: "tx send", network: net, yes: false, config, json: true })
      ).toThrow(/MAINNET_CONFIRMATION_REQUIRED|interactive/i);
    }
  });

  it("MAINNET-CONFIRMATION-1 (R-4): requireBroadcastConfirmation refuses mainnet whatever it is handed — the old `mainnetConfirmed: true` is not read, on a terminal or off it", () => {
    const config = { networks: { prod: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: "wss://node.example" } } };
    const stdin = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    try {
      for (const isTTY of [true, false]) {
        Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: isTTY });
        for (const net of ["mainnet", "kaspa-mainnet", "kaspa", "prod"]) {
          let refused: any;
          try {
            requireBroadcastConfirmation({ command: "tx batch", network: net, yes: undefined, config, mainnetConfirmed: true } as any);
          } catch (e) {
            refused = e;
          }
          expect(refused?.code, `${net} isTTY=${isTTY}`).toBe("MAINNET_CONFIRMATION_REQUIRED");
        }
      }
    } finally {
      if (stdin) Object.defineProperty(process.stdin, "isTTY", stdin);
      else delete (process.stdin as any).isTTY;
    }
  });
});

describe("Phase 2 CLI · the external-wallet PSKT route", () => {
  it("testnet-10 (unchanged): pskt export carries the summary, inspect shows it, --external-signed verifies the wallet's transaction (provenance external-pskt); a mainnet signer network is refused before the key file is read (MA-04)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-pskt-"));
    tmpDirs.push(dir);
    const pk = crypto.randomBytes(32).toString("hex");
    const senderKey = new kaspa.PrivateKey(pk);
    const senderAddr = String(senderKey.toAddress("testnet-10").toString());
    const destAddr = String(new kaspa.PrivateKey(crypto.randomBytes(32).toString("hex")).toAddress("testnet-10").toString());
    const spk = kaspa.payToAddressScript(senderAddr);
    const spkScript = typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex");
    const spkVersionScript = spk.version.toString(16).padStart(4, "0") + spkScript;

    const plan = finalizeTxPlanIdentity({
      schema: HardkasSchemas.TxPlan,
      hardkasVersion: HARDKAS_VERSION,
      version: "1.0.0-alpha",
      hashVersion: CURRENT_HASH_VERSION,
      planId: "plan-pskt-p2",
      createdAt: new Date().toISOString(),
      networkId: "testnet-10",
      mode: "rpc",
      execution: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" },
      from: { address: senderAddr },
      to: { address: destAddr },
      amountSompi: "100000000",
      estimatedFeeSompi: "10000",
      inputs: [
        {
          outpoint: { transactionId: "aa".repeat(32), index: 0 },
          address: senderAddr,
          amountSompi: "200000000",
          scriptPublicKey: spkVersionScript,
          blockDaaScore: "100",
          isCoinbase: false
        }
      ],
      outputs: [{ address: destAddr, amountSompi: "100000000" }],
      change: { address: senderAddr, amountSompi: "99990000" }
    } as any);

    const planPath = path.join(dir, "plan.json");
    const sessionPath = path.join(dir, "session.json");
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    // A18-1 (2026-12-12): a plan nobody planned here is not handed to a wallet; this one is recorded as this user's own
    // (as `hardkas tx plan` records the plans it makes), and then goes round with no flag and no node
    expect(await refusalOf(runPsktExport({ plan: planPath, out: sessionPath, force: true, json: true }))).toMatchObject({ code: "TX_PLAN_NOT_AUTHORED" });
    expect(fs.existsSync(sessionPath)).toBe(false);
    recordAuthoredPlan(plan);

    await runPsktExport({ plan: planPath, out: sessionPath, force: true, json: true });
    const exported = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
    expect(exported.metadata?.summary).toMatchObject({
      networkId: "testnet-10",
      from: senderAddr,
      to: destAddr,
      amountSompi: "100000000",
      feeSompi: "10000",
      inputCount: 1
    });

    // inspect --json exposes summary cleanly
    const chunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
      return true;
    }) as any);
    try {
      await runPsktInspect(sessionPath, { json: true });
      expect(JSON.parse(chunks.join("")).summary).toMatchObject({ from: senderAddr, to: destAddr, amountSompi: "100000000" });
    } finally {
      writeSpy.mockRestore();
    }

    // MA-04: --private-key-file for a mainnet signer network is refused, before the key file is read (it does not exist)
    expect(
      await refusalOf(runPsktSign(sessionPath, { privateKeyFile: path.join(dir, "no-such-key.hex"), network: "mainnet", out: path.join(dir, "bad.json"), force: true, json: true }))
    ).toMatchObject({ code: "MAINNET_SIGNING_DISABLED" });
    expect(fs.existsSync(path.join(dir, "bad.json"))).toBe(false);

    // External signature (KasWare / Ledger style): build unsigned from plan and sign externally
    const tx = new kaspa.Transaction({
      version: 0,
      inputs: [{
        previousOutpoint: { transactionId: "aa".repeat(32), index: 0 },
        signatureScript: "",
        sequence: 0n,
        sigOpCount: 1,
        utxo: { outpoint: { transactionId: "aa".repeat(32), index: 0 }, amount: 200_000_000n, scriptPublicKey: spk, blockDaaScore: 100n, isCoinbase: false }
      }],
      outputs: [
        { value: 100_000_000n, scriptPublicKey: kaspa.payToAddressScript(destAddr) },
        { value: 99_990_000n, scriptPublicKey: spk }
      ],
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: ""
    });
    const signedExternal = kaspa.signTransaction(tx, [senderKey], true);
    const extSignedPath = path.join(dir, "ext-signed.json");
    const outSignedPath = path.join(dir, "signed-artifact.json");
    fs.writeFileSync(extSignedPath, signedExternal.serializeToSafeJSON());

    await runPsktSign(sessionPath, { externalSigned: extSignedPath, plan: planPath, out: outSignedPath, force: true, json: true });
    const outSigned = JSON.parse(fs.readFileSync(outSignedPath, "utf8"));
    expect(outSigned.schema).toBe(HardkasSchemas.SignedTx);
    expect(outSigned.networkId).toBe("testnet-10");
    expect(outSigned.provenance?.signingMethod).toBe("external-pskt");
    expect(outSigned.txId).toBe(String(signedExternal.id));
    expect((await verifyArtifact(outSigned, { parent: plan, strict: true })).ok).toBe(true);
  });

  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("mainnet (MAINNET-ONE-DOOR-1, R-14): export and import act on the plan this workspace planned and stored, checked; the review lists every output, the change and the fee; an altered plan, a relabelled one, a signed session file and a HardKAS key are refused; the wallet's transaction is signed into the plan through sdk.tx.sign", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, tmpDirs);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-pskt-out-"));
    tmpDirs.push(outside);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const dest = mainnetAddressOf(randomKey());
    const attacker = mainnetAddressOf(randomKey());
    consoleFake.reset();
    // `hardkas pskt export` and `pskt sign` act on the workspace of the directory they run in
    process.chdir(ws);
    const sdk = await Hardkas.open({ cwd: ws, network: "mainnet" });
    try {
      // what `hardkas tx plan --out plan.json` leaves: the file the user named, and the copy in the store
      const { plan } = await prepareWalletPayment(sdk, { address: sender, to: dest, amount: "1" });
      const planPath = path.join(outside, "plan.json");
      await writeArtifact(planPath, plan);
      const change = BigInt((plan as any).change.amountSompi);
      const fee = 100_00000000n - 100000000n - change;

      // 1 · hardkas pskt export: the review, read back from the PSKT, before any wallet is asked; no summary in the file
      const sessionPath = path.join(outside, "session.json");
      const exportedText = await printedBy(() => runPsktExport({ plan: planPath, out: sessionPath, force: true, json: false }));
      expect(exportedText).toContain("MAINNET - real funds. The transaction the wallet signs:");
      expect(exportedText).toContain(`  Plan:          ${(plan as any).contentHash} (planned by this user on this computer)`);
      expect(exportedText).toContain("  Inputs:        1, holding 100 KAS (10000000000 sompi), as the plan states them (the send checks them at the node)");
      expect(exportedText).toContain("  Outputs:       2 (read from the transaction itself)");
      expect(exportedText).toContain(`    1. payment 1 KAS (100000000 sompi) -> ${dest}`);
      expect(exportedText).toMatch(new RegExp(` {4}2\\. change +[0-9.]+ KAS \\(${change} sompi\\) -> ${sender}`));
      expect(exportedText).toContain(`(${fee} sompi) = what the inputs hold above the outputs total; it goes to the miners`);
      const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
      expect(session.networkId).toBe("mainnet");
      expect(session.planId).toBe((plan as any).planId);
      expect(session.metadata?.summary).toBeUndefined();

      // 2 · the plan file is only a name: an altered plan is not in the store, and once written there it is not this user's
      const altered = alterPlanCarefully(plan, attacker, 25_00000000n);
      const alteredPath = path.join(outside, "altered.json");
      await writeArtifact(alteredPath, altered);
      const alteredSession = path.join(outside, "altered-session.json");
      expect(await refusalOf(runPsktExport({ plan: alteredPath, out: alteredSession, force: true, json: true }))).toMatchObject({
        code: "MAINNET_WALLET_PLAN_UNRESOLVED",
        exitCode: 3
      });
      await sdk.artifacts.write(altered);
      expect(await refusalOf(runPsktExport({ plan: alteredPath, out: alteredSession, force: true, json: true }))).toMatchObject({
        code: "MAINNET_FOREIGN_PLAN_REFUSED",
        exitCode: 3
      });
      expect(fs.existsSync(alteredSession)).toBe(false);
      // a mainnet plan that calls itself testnet-10 is known by its addresses
      const relabelled = { ...structuredClone(plan as any), networkId: "testnet-10", execution: { ...(plan as any).execution, network: "testnet-10" } };
      const relabelledPath = path.join(outside, "relabelled.json");
      fs.writeFileSync(relabelledPath, JSON.stringify(relabelled, null, 2));
      expect(await refusalOf(runPsktExport({ plan: relabelledPath, out: alteredSession, force: true, json: true }))).toMatchObject({
        code: "PSKT_NETWORK_MISMATCH",
        exitCode: 3
      });
      expect(fs.existsSync(alteredSession)).toBe(false);

      // 3 · no HardKAS key signs a mainnet PSKT: refused before the key file is read (it does not exist)
      expect(
        await refusalOf(runPsktSign(sessionPath, { privateKeyFile: path.join(outside, "no-such-key.hex"), out: path.join(outside, "bad.json"), force: true, json: true }))
      ).toMatchObject({ code: "MAINNET_SIGNING_DISABLED" });

      // 4 · the wallet signs the transaction HardKAS hands it, outside HardKAS
      const toSign = kaspa.Transaction.deserializeFromSafeJSON((await walletPaymentRequestOf(sdk, plan)).request.txJsonString);
      const walletSigned = kaspa.signTransaction(toSign, [new kaspa.PrivateKey(pk)], true);
      const walletSignedPath = path.join(outside, "wallet-signed.json");
      fs.writeFileSync(walletSignedPath, walletSigned.serializeToSafeJSON());
      const signedPath = path.join(outside, "signed.json");

      // a signed PSKT session file is not imported on mainnet
      expect(
        await refusalOf(runPsktSign(sessionPath, { externalSigned: sessionPath, plan: planPath, out: signedPath, force: true, json: true }))
      ).toMatchObject({ code: "MAINNET_PSKT_SESSION_IMPORT_REFUSED", exitCode: 3 });
      // the wallet's transaction against the altered plan: refused (it is not this user's plan)
      expect(
        await refusalOf(runPsktSign(sessionPath, { externalSigned: walletSignedPath, plan: alteredPath, out: signedPath, force: true, json: true }))
      ).toMatchObject({ code: "MAINNET_FOREIGN_PLAN_REFUSED", exitCode: 3 });
      expect(fs.existsSync(signedPath)).toBe(false);

      // 5 · hardkas pskt sign --external-signed: verified against the stored plan, signed into it by sdk.tx.sign
      const importedText = await printedBy(() =>
        runPsktSign(sessionPath, { externalSigned: walletSignedPath, plan: planPath, out: signedPath, force: true, json: false })
      );
      expect(importedText).toContain("MAINNET - real funds. The transaction the wallet signed (verified; not sent):");
      expect(importedText).toContain(`    1. payment 1 KAS (100000000 sompi) -> ${dest}`);
      expect(importedText).toContain(`(${fee} sompi) = what the inputs hold above the outputs total; it goes to the miners`);
      expect(importedText).toContain(`Send it with \`hardkas tx send ${signedPath}\`.`);
      const signed = JSON.parse(fs.readFileSync(signedPath, "utf8"));
      expect(signed.schema).toBe(HardkasSchemas.SignedTx);
      expect(signed.networkId).toBe("mainnet");
      expect(signed.txId).toBe(String(walletSigned.id));
      expect(signed.lineage?.parentArtifactId).toBe((plan as any).contentHash);
      // not the label the old route wrote: on mainnet nothing reads a provenance label
      expect(signed.provenance?.signingMethod).not.toBe("external-pskt");
      expect((await verifyArtifact(signed, { parent: plan as any, strict: true })).ok).toBe(true);
      // sdk.tx.sign stored it
      expect(((await sdk.artifacts.read({ artifact: signed.contentHash })) as any).txId).toBe(signed.txId);

      // nothing was sent, and nobody was asked
      expect(node.submits()).toBe(0);
      expect(consoleFake.opened).toBe(0);
    } finally {
      await sdk.close();
      process.chdir(previousCwd);
      await node.close();
    }
  });
});
