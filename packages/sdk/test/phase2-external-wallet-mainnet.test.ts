import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1: the console device is played by the test (nothing in HardKAS answers the question), and the time
// limits are short. The send's own connection is the real one, to a loopback stand-in node.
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
import crypto from "node:crypto";
import { Hardkas, completeWalletPayment, connectBrowserWallet, formatWalletSignSummary, prepareWalletPayment } from "../src/index.js";
import { isAuthoredPlan, recordAuthoredPlan, recordPlanAuthoredHere } from "../src/plan-authorship.js";
import { MAINNET_OWN_KEY_SIGNING_ENABLED, MAINNET_WALLET_SIGNING_ENABLED, MAINNET_TRANSACTIONS_ENABLED, signKaspaInputEcdsa, signKaspaInputSchnorr } from "@hardkas/core";
import { calculateContentHash, checkExecutionFreshness, CURRENT_HASH_VERSION, HardkasSchemas, HARDKAS_VERSION } from "@hardkas/artifacts";
import { signTxPlanArtifact } from "@hardkas/accounts";
import { LoadBalancedRpcProvider, officialTxIdOf } from "@hardkas/kaspa-rpc";
import { MAINNET_WALLET_SIGNING_ENABLED as WALLET_BROWSER_PHASE2 } from "../src/wallets/networks.js";
import { anotherCode, consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import { codeOf, fakeKaswareWindow, kaspa, mainnetAddressOf, makeMainnetWorkspace, randomKey, startMainnetStandIn } from "./helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// Phase 2 · external-wallet mainnet payments and the audit hardening (MA-04..11, MB-02..14), on the one mainnet route
// of MAINNET-ONE-DOOR-1: `sdk.tx.send(signed, { confirm: "terminal" })`, which asks the person at this computer's
// console (here, the test's stand-in for it) and submits on its own connection. No node, no network: a loopback
// stand-in that says it serves mainnet; every key is a throwaway key made here.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let restoreStdin: (() => void) | undefined;

beforeAll(() => {
  kaspa();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-phase2-authored-"));
  tmpDirs.push(authored);
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
});
beforeEach(() => {
  consoleFake.reset();
  restoreStdin = stdinIsTerminal();
});
afterEach(() => {
  restoreStdin?.();
  restoreStdin = undefined;
});
afterAll(() => {
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const openMainnet = (cwd: string) => Hardkas.open({ cwd, network: "mainnet", policy: { allowPublic: true } });

describe("Phase 2 External-Wallet Mainnet & Audit Hardening (MA-04..11, MB-02..14)", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("end-to-end KasWare mainnet payment: summary required & verified, the person at the console confirms that exact transaction, broadcast accepted once", async () => {
    expect(MAINNET_WALLET_SIGNING_ENABLED).toBe(true);
    expect(WALLET_BROWSER_PHASE2).toBe(MAINNET_WALLET_SIGNING_ENABLED);
    expect(MAINNET_OWN_KEY_SIGNING_ENABLED).toBe(false);

    const pk = randomKey();
    const senderAddr = mainnetAddressOf(pk);
    const recipientAddr = mainnetAddressOf(randomKey());
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, tmpDirs);
    const sdk = await openMainnet(ws);
    try {
      const { plan, request } = await prepareWalletPayment(sdk, { address: senderAddr, to: recipientAddr, amount: "1" });
      expect(request.summary).toBeDefined();
      expect(request.summary!.networkId).toBe("mainnet");
      expect(request.summary!.from).toBe(senderAddr);
      expect(request.summary!.to).toBe(recipientAddr);
      expect(request.summary!.txId).toBe(request.txId);
      expect(formatWalletSignSummary(request.summary!)).toContain("MAINNET".toLowerCase());

      const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: fakeKaswareWindow(pk, senderAddr) });
      expect(session.networkId).toBe("mainnet");

      // MA-11: a missing or tampered summary on mainnet refuses BEFORE the wallet is touched
      await expect(session.signTransaction({ ...request, summary: undefined })).rejects.toMatchObject({ code: "MAINNET_SUMMARY_REQUIRED" });
      await expect(session.signTransaction({ ...request, summary: { ...request.summary!, amountSompi: "999999" } })).rejects.toMatchObject({ code: "WALLET_SUMMARY_MISMATCH" });

      const walletSigned = await session.signTransaction(request);
      const completed = await completeWalletPayment(sdk, { plan, request, returned: walletSigned.returned });
      expect(completed.txId).toBe(request.txId);

      // MB-03 + MA-10: a send that does not ask the person is refused; so is anything a program can put in the place of
      // the person's answer (the old boolean, the removed confirmation object), before anything is asked of the node
      await expect(sdk.tx.send(completed.signed)).rejects.toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED" });
      await expect(sdk.tx.send(completed.signed, { mainnetConfirmed: true } as any)).rejects.toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED" });
      const lookAlike = { kind: "hardkas.mainnetBroadcastConfirmation", txId: completed.txId, confirmedAt: new Date().toISOString() };
      for (const removed of [true, lookAlike]) {
        await expect(sdk.tx.send(completed.signed, { confirm: "terminal", mainnetConfirmation: removed } as any)).rejects.toMatchObject({ code: "SEND_OPTION_INVALID" });
      }
      // the person answers anything but the code the question shows: refused, nothing sent
      consoleFake.answers = [{ type: "y" }, { type: "yes" }];
      await expect(sdk.tx.send(completed.signed, { confirm: "terminal" })).rejects.toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED" });
      await expect(sdk.tx.send(completed.signed, { confirm: "terminal" })).rejects.toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED" });
      expect(node.submits()).toBe(0);

      // the code the question showed: sent once
      consoleFake.answers = ["code"];
      const sent: any = await sdk.tx.send(completed.signed, { confirm: "terminal" });
      expect(sent.submitted).toBe(true);
      expect(sent.txId).toBe(request.txId);
      expect(node.submits()).toBe(1);
      expect(officialTxIdOf(node.submitted[0])).toBe(request.txId);
      // one submission per txId: handed in again, it is not sent again and nobody is asked
      const questions = consoleFake.opened;
      consoleFake.answers = ["code"];
      await expect(sdk.tx.send(completed.signed, { confirm: "terminal" })).rejects.toMatchObject({ code: "TX_ALREADY_SUBMITTED" });
      expect(consoleFake.opened).toBe(questions);
      expect(node.submits()).toBe(1);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("MA-05 + MA-07 + MA-09: stale artifact without createdAt refused, tampered authorship rejected, mainnet authorship only from HardKAS's planner, non-SIGHASH_ALL refused, missing contentHash refused", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-ma05-"));
    tmpDirs.push(dir);

    // MA-05 (verify): executable artifact missing createdAt fails closed with STALE_ARTIFACT_REFUSED
    const baseTxPlan: any = {
      schema: HardkasSchemas.TxPlan,
      hardkasVersion: HARDKAS_VERSION,
      version: "1.0.0-alpha",
      hashVersion: CURRENT_HASH_VERSION,
      planId: "p-stale",
      networkId: "testnet-10",
      mode: "rpc",
      execution: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" },
      from: { address: "kaspatest:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2x27u" },
      to: { address: "kaspatest:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2x27u" },
      amountSompi: "100000000",
      estimatedFeeSompi: "10000",
      inputs: [],
      outputs: []
    };
    baseTxPlan.contentHash = calculateContentHash(baseTxPlan, CURRENT_HASH_VERSION);
    const v = checkExecutionFreshness(baseTxPlan, "sign");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe("STALE_ARTIFACT_REFUSED");

    // MA-05 (authorship HMAC): a valid record passes, a tampered record fails. MAINNET-ONE-DOOR-1 (decision 2): the
    // public recordAuthoredPlan refuses a mainnet plan and records nothing; HardKAS's own planner records it (internal)
    const authorshipDir = path.join(dir, "authorship");
    const authored = { contentHash: "ab".repeat(32), planId: "p1", networkId: "mainnet" };
    expect(await codeOf(() => recordAuthoredPlan(authored, authorshipDir))).toBe("MAINNET_PLAN_AUTHORSHIP_REFUSED");
    expect(isAuthoredPlan(authored, authorshipDir)).toBe(false);
    recordPlanAuthoredHere(authored, authorshipDir);
    expect(isAuthoredPlan(authored, authorshipDir)).toBe(true);
    const recordFile = path.join(authorshipDir, authored.contentHash.slice(0, 2), authored.contentHash);
    const rec = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    rec.planId = "tampered";
    fs.writeFileSync(recordFile, JSON.stringify(rec));
    expect(isAuthoredPlan(authored, authorshipDir)).toBe(false);
    // a testnet plan is still recorded by the public function (a planner of the caller's own)
    const testnetPlan = { contentHash: "cd".repeat(32), planId: "p2", networkId: "testnet-10" };
    recordAuthoredPlan(testnetPlan, authorshipDir);
    expect(isAuthoredPlan(testnetPlan, authorshipDir)).toBe(true);

    // MA-07 (SIGHASH_ALL default & non-canonical amounts)
    const dummyTx = {
      version: 0,
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: "",
      inputs: [{ transactionId: "aa".repeat(32), index: 0, sequence: 0n, sigOpCount: 1 }],
      outputs: [{ value: 1000n, scriptPublicKey: { version: 0, script: `20${"11".repeat(32)}ac` } }]
    };
    const pk = crypto.randomBytes(32).toString("hex");
    expect(() => signKaspaInputSchnorr({ tx: dummyTx as any, inputIndex: 0, utxo: { amount: 2000n, scriptPublicKey: { version: 0, script: `20${"11".repeat(32)}ac` } }, privateKey: pk, hashType: 0x04 })).toThrow(/SIGHASH_ALL/i);
    expect(() => signKaspaInputEcdsa({ tx: dummyTx as any, inputIndex: 0, utxo: { amount: 2000n, scriptPublicKey: { version: 0, script: `20${"11".repeat(32)}ac` } }, privateKey: pk, hashType: 0x02 })).toThrow(/SIGHASH_ALL/i);

    await expect(
      signTxPlanArtifact({
        target: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } as any,
        planArtifact: {
          ...baseTxPlan,
          createdAt: new Date().toISOString(),
          inputs: [{ outpoint: { transactionId: "aa".repeat(32), index: 0 }, address: baseTxPlan.from.address, amountSompi: "00123", scriptPublicKey: `000020${"11".repeat(32)}ac` }],
          outputs: [{ address: baseTxPlan.to.address, amountSompi: "100" }]
        },
        authorizers: { 0: { authorize: () => ({ kind: "signature-script", signatureScript: "00" }) } }
      })
    ).rejects.toMatchObject({ code: "TX_AMOUNT_NOT_CANONICAL" });

    // MA-09: tx.sign refuses a plan without contentHash on a real node network. On mainnet it is refused first as a plan
    // this user did not make here (MAINNET_FOREIGN_PLAN_REFUSED: allowForeignPlan lifts nothing there)
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, tmpDirs);
    const sdk = await openMainnet(ws);
    try {
      const noHashPlan = { ...baseTxPlan, networkId: "mainnet", createdAt: new Date().toISOString() };
      delete noHashPlan.contentHash;
      for (const allowForeignPlan of [undefined, true]) {
        await expect(
          sdk.tx.sign(noHashPlan, { authorizers: { 0: { authorize: () => ({ kind: "signature-script", signatureScript: "00" }) } }, ...(allowForeignPlan ? { allowForeignPlan } : {}) })
        ).rejects.toMatchObject({ code: "MAINNET_FOREIGN_PLAN_REFUSED" });
      }
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("MB-02 + MB-03 + MB-13: an unattended workflow cannot send on mainnet; an unknown outcome blocks re-planning the same payment until the person says it is a new one; the node's rejection is TX_SUBMISSION_REJECTED; signing-path labels refuse before any question", async () => {
    const pk = randomKey();
    const senderAddr = mainnetAddressOf(pk);
    const recipientAddr = mainnetAddressOf(randomKey());
    const node = await startMainnetStandIn({ submit: "silent" });
    const ws = makeMainnetWorkspace(node.url, tmpDirs);
    const sdk = await openMainnet(ws);
    try {
      // MB-03: workflow.run never asks the person: its tx.send is refused
      const wfRun: any = await sdk.workflow.run({ steps: [{ type: "tx.plan", from: senderAddr, to: recipientAddr, amount: "1" }, { type: "tx.send" }] });
      expect(wfRun.status).toBe("failed");
      expect(wfRun.errorEnvelope?.code).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(consoleFake.opened).toBe(0);

      // signed via the external wallet; the node never answers the submit -> TX_SUBMISSION_OUTCOME_UNKNOWN (MB-13)
      const { plan, request } = await prepareWalletPayment(sdk, { address: senderAddr, to: recipientAddr, amount: "1" });
      const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: fakeKaswareWindow(pk, senderAddr) });
      const wsSigned = await session.signTransaction(request);
      const completed = await completeWalletPayment(sdk, { plan, request, returned: wsSigned.returned });
      consoleFake.answers = ["code"];
      await expect(sdk.tx.send(completed.signed, { confirm: "terminal" })).rejects.toMatchObject({ code: "TX_SUBMISSION_OUTCOME_UNKNOWN" });
      expect(node.submits()).toBe(1);

      // MB-02: re-planning the same payment now fails with PAYMENT_OUTCOME_UNRESOLVED
      await expect(sdk.tx.plan({ from: senderAddr, to: recipientAddr, amount: "1" })).rejects.toMatchObject({ code: "PAYMENT_OUTCOME_UNRESOLVED" });
      // the explicit acknowledgement permits planning a new, separate payment
      const replanned = await sdk.tx.plan({ from: senderAddr, to: recipientAddr, amount: "1", allowNewPaymentAfterUnknown: true });
      expect(replanned.contentHash).toBeDefined();

      // MB-13: the node refuses a second, separate payment -> TX_SUBMISSION_REJECTED (after the person confirmed it)
      node.state.submit = "reject";
      const { plan: plan2, request: req2 } = await prepareWalletPayment(sdk, { address: senderAddr, to: recipientAddr, amount: "2" });
      const wsSigned2 = await session.signTransaction(req2);
      const completed2 = await completeWalletPayment(sdk, { plan: plan2, request: req2, returned: wsSigned2.returned });
      // an answer is for one question: a code other than the one this question shows (the earlier one, say) sends nothing
      consoleFake.answers = [(shown) => anotherCode(shown)];
      await expect(sdk.tx.send(completed2.signed, { confirm: "terminal" })).rejects.toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED" });
      expect(node.submits()).toBe(1);
      consoleFake.answers = ["code"];
      await expect(sdk.tx.send(completed2.signed, { confirm: "terminal" })).rejects.toMatchObject({ code: "TX_SUBMISSION_REJECTED" });
      expect(node.submits()).toBe(2);

      // MB-03: a signed artifact that names a HardKAS local or synthetic signing path is refused before any question
      const before = consoleFake.opened;
      for (const tainted of [
        { ...completed2.signed, metadata: { signingMethod: "hardkas-local-key" } },
        { ...completed2.signed, authorization: { kind: "synthetic" } }
      ]) {
        await expect(sdk.tx.send(tainted as any, { confirm: "terminal" })).rejects.toMatchObject({ code: "MAINNET_SIGNING_DISABLED" });
      }
      expect(consoleFake.opened).toBe(before);
      expect(node.submits()).toBe(2);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it("MB-12: LoadBalancedRpcProvider.broadcastWithoutFailover does not rotate to another node on error", async () => {
    const callsA: string[] = [];
    const callsB: string[] = [];
    const clientA: any = {
      rpcUrl: "wss://a.example",
      async getServerInfo() { callsA.push("getServerInfo"); return { isSynced: true }; },
      async submitTransaction() { callsA.push("submitTransaction"); throw new Error("timeout on node A"); }
    };
    const clientB: any = {
      rpcUrl: "wss://b.example",
      async getServerInfo() { callsB.push("getServerInfo"); return { isSynced: true }; },
      async submitTransaction() { callsB.push("submitTransaction"); return { transactionId: "aa".repeat(32) }; }
    };
    const provider = new LoadBalancedRpcProvider([clientA, clientB]);
    await expect(
      provider.withPinnedClient(async (pinned) => {
        await pinned.getServerInfo();
        return pinned.submitTransaction({} as any);
      })
    ).rejects.toThrow(/timeout on node A/);
    expect(callsA).toEqual(["getServerInfo", "submitTransaction"]);
    expect(callsB).toEqual([]);
  });
});
