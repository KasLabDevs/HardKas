import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1: the console device is played by the test (nothing in HardKAS answers the question), and the time
// limits are short. The send's own connection is the real one (kaspa-wasm's RpcClient), to a loopback stand-in node.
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
import { PassThrough } from "node:stream";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { getBroadcastableSignedTransaction } from "@hardkas/artifacts";
import { PrivateKeyAuthorizer, getOrCreateDevAccount, signTxPlanArtifact } from "@hardkas/accounts";
import { officialTxIdOf } from "@hardkas/kaspa-rpc";
import {
  Hardkas,
  isAuthoredPlan,
  mainnetWalletReviewText,
  prepareWalletPayment,
  recordAuthoredPlan,
  reviewMainnetWalletPlan,
  walletPaymentRequestOf
} from "../src/index.js";
import { anotherCode, consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import {
  DAA,
  alterPlanCarefully,
  codeOf,
  filesUnder,
  kaspa,
  keyAuthorizer,
  mainnetAddressOf,
  makeMainnetWorkspace,
  randomKey,
  startMainnetStandIn,
  walletPayment
} from "./helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// MAINNET-ONE-DOOR-1 · the SDK. REVIEW.md 16.4's probes S1, S2, A1, K1, R14, T4 and T5 showed, each, a way a mainnet
// transaction left HardKAS without the checks the person was told about. Here each one is a permanent regression test
// with its expectation inverted, on the one route that remains: `sdk.tx.send(signed, { confirm: "terminal" })`. No node
// and no network: a loopback stand-in that says it serves mainnet; every key is a throwaway key made here, or this
// workspace's fixed development account.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const made: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let restoreStdin: (() => void) | undefined;

beforeAll(() => {
  kaspa();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-door-authored-"));
  made.push(authored);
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
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const openMainnet = (cwd: string) => Hardkas.open({ cwd, network: "mainnet", policy: { allowPublic: true } });

/** A transaction signed outside HardKAS's routes (accounts' signTxPlanArtifact, an authorizer holding `pk`). */
async function signedOutsideHardkasRoutes(sdk: any, plan: any, pk: string) {
  return signTxPlanArtifact({
    target: plan.execution,
    planArtifact: plan,
    authorizers: Object.fromEntries((plan.inputs as unknown[]).map((_, i) => [i, keyAuthorizer(pk)])),
    config: sdk.config.config,
    allowMainnet: true
  } as any);
}

/** A signed transaction in the node's form that no plan of the workspace knows (S1). */
function unplannedSignedTransaction(pk: string, payee: string) {
  const k = kaspa();
  const key = new k.PrivateKey(pk);
  const spk = k.payToAddressScript(mainnetAddressOf(pk));
  const outpoint = { transactionId: "0f".repeat(32), index: 0 };
  const unsigned = new k.Transaction({
    version: 0,
    inputs: [{ previousOutpoint: outpoint, signatureScript: "", sequence: 0n, sigOpCount: 1, utxo: { outpoint, amount: 100_00000000n, scriptPublicKey: spk, blockDaaScore: BigInt(DAA - 100_000), isCoinbase: false } }],
    outputs: [{ value: 99_99990000n, scriptPublicKey: k.payToAddressScript(payee) }],
    lockTime: 0n,
    subnetworkId: "00".repeat(20),
    gas: 0n,
    payload: ""
  });
  return k.signTransaction(unsigned, [key], true).serializeToObject();
}

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("MAINNET-ONE-DOOR-1 · the one route", () => {
  it("a KasWare payment sent with confirm: \"terminal\": the console shows every output with its role, the inputs and fee as the node lists them, the node, the plan and the txId; the code typed there sends it once, on the send's own connection", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const recipient = mainnetAddressOf(randomKey());
    const sdk = await openMainnet(ws);
    try {
      const { plan, completed } = await walletPayment(sdk, pk, recipient);
      const connectionsBefore = node.state.connections;
      consoleFake.answers = ["code"];
      const sent: any = await sdk.tx.send(completed.signed, { confirm: "terminal" });
      expect(sent.submitted).toBe(true);
      expect(sent.txId).toBe(completed.txId);
      expect(node.submits()).toBe(1);
      expect(officialTxIdOf(node.submitted[0])).toBe(completed.txId);
      // the submit went out on a connection of its own (the instance's client never submits to mainnet)
      expect(node.state.connections).toBeGreaterThan(connectionsBefore);

      const change = BigInt((plan as any).change.amountSompi);
      const fee = 100_00000000n - 100000000n - change;
      const shown = consoleFake.text();
      expect(consoleFake.opened).toBe(1);
      expect(shown).toContain("MAINNET SEND - real funds. Review before you confirm.");
      expect(shown).toContain("  Network:       mainnet (as the node says, on the connection this send uses)");
      expect(shown).toContain(node.url.replace(/^ws:\/\//, ""));
      expect(shown).toContain(`  Plan:          ${(plan as any).contentHash} (planned by this user on this computer)`);
      expect(shown).toContain(`  Transaction:   ${completed.txId}`);
      expect(shown).toContain("  Inputs:        1, holding 100 KAS (10000000000 sompi), as the node lists them now");
      expect(shown).toContain("  Outputs:       2 (read from the signed transaction itself)");
      expect(shown).toContain(`    1. payment 1 KAS (100000000 sompi) -> ${recipient}`);
      expect(shown).toContain(`    2. change  `);
      expect(shown).toContain(`(${change} sompi) -> ${sender}`);
      expect(shown).toContain(`(${fee} sompi) = what the inputs hold above the outputs total`);
      expect(shown).toMatch(/Type \d{6} to send this transaction to MAINNET \(anything else cancels\): /);
      expect(shown).toContain("Confirmed. HardKAS checks the node once more, then sends it.");
      // nothing the caller words is printed: no control character, nothing outside printable ASCII
      expect(/[^\x20-\x7e\n]/.test(shown)).toBe(false);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it("decided before anything is read from the node: no confirm: \"terminal\" (MAINNET_CONFIRMATION_REQUIRED), the removed confirmation object (SEND_OPTION_INVALID), the preflight turned off (MAINNET_PREFLIGHT_REQUIRED), no terminal (MAINNET_CONFIRMATION_REQUIRED)", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      const methodsBefore = node.methods.length;
      expect(await codeOf(() => sdk.tx.send(completed.signed))).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(await codeOf(() => sdk.tx.send(completed.signed, { mainnetConfirmed: true } as any))).toBe("MAINNET_CONFIRMATION_REQUIRED");
      for (const removed of [true, { kind: "hardkas.mainnetBroadcastConfirmation", txId: completed.txId }]) {
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal", mainnetConfirmation: removed } as any))).toBe("SEND_OPTION_INVALID");
      }
      for (const confirm of ["yes", true, "console"]) {
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm } as any))).toBe("SEND_OPTION_INVALID");
      }
      expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal", preflight: false }))).toBe("MAINNET_PREFLIGHT_REQUIRED");
      restoreStdin?.();
      restoreStdin = undefined;
      const savedTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
      Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true, writable: true });
      try {
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }))).toBe("MAINNET_CONFIRMATION_REQUIRED");
      } finally {
        if (savedTty) Object.defineProperty(process.stdin, "isTTY", savedTty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
      }
      expect(consoleFake.opened).toBe(0);
      expect(node.methods.length).toBe(methodsBefore);
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});

describe("MAINNET-ONE-DOOR-1 · REVIEW.md 16.4's probes, inverted", () => {
  it("S1 · sdk.rpc of a mainnet instance refuses to submit (MAINNET_DIRECT_SUBMIT_REFUSED), whatever it carries; nothing reaches the node and nothing is written", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const signedTx = unplannedSignedTransaction(randomKey(), mainnetAddressOf(randomKey()));
      const before = filesUnder(path.join(ws, ".hardkas"));
      for (const options of [undefined, { expectedTxId: "00".repeat(32) }, { mainnetConfirmation: { kind: "hardkas.mainnetBroadcastConfirmation", txId: "00".repeat(32) } }]) {
        expect(await codeOf(() => (sdk.rpc as any).submitTransaction(signedTx, options))).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      }
      expect(await codeOf(() => (sdk.rpc as any).call("submitTransaction", { transaction: signedTx }))).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect(await codeOf(() => (sdk.rpc as any).call("submitTransactionReplacement", { transaction: signedTx }))).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect(node.submits()).toBe(0);
      expect(filesUnder(path.join(ws, ".hardkas"))).toEqual(before);
      expect(consoleFake.opened).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("S2 · a send refused by a check (fee above the workspace's mainnet limit) asks nothing and leaves nothing usable; sdk.rpc refuses the same transaction", async () => {
    const node = await startMainnetStandIn();
    const planned = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    let sdk = await openMainnet(planned);
    let completed: any;
    let plan: any;
    try {
      ({ completed, plan } = await walletPayment(sdk, pk, mainnetAddressOf(randomKey())));
    } finally {
      await sdk.close();
    }
    const strict = makeMainnetWorkspace(node.url, made, `, maxFeeSompi: "1"`);
    sdk = await openMainnet(strict);
    try {
      await sdk.artifacts.write(plan);
      consoleFake.answers = ["code"];
      expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }))).toBe("FEE_EXCEEDS_MAX");
      expect(consoleFake.opened).toBe(0);
      const raw = getBroadcastableSignedTransaction(completed.signed).rawTransaction;
      expect(await codeOf(() => (sdk.rpc as any).submitTransaction(raw))).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("S2 · an answer that is not the code approves nothing: each question has its own code, a code typed for an earlier question confirms nothing, and only the code shown sends (once)", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      let firstCode = "";
      consoleFake.answers = [
        (code) => {
          firstCode = code;
          return "yes";
        },
        () => firstCode,
        anotherCode,
        { type: "" },
        "close",
        "silence"
      ];
      for (let i = 0; i < 6; i++) {
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" })), `answer ${i + 1}`).toBe("MAINNET_CONFIRMATION_REQUIRED");
      }
      expect(node.submits()).toBe(0);
      expect(consoleFake.opened).toBe(6);
      // released however each question ended (a wrong answer, a closed console, the time limit)
      expect(consoleFake.closed).toBe(6);
      const codes = consoleFake.codes();
      expect(codes).toHaveLength(6);
      for (let i = 1; i < codes.length; i++) expect(codes[i]).not.toBe(codes[i - 1]);
      expect(consoleFake.text()).toContain("NOT CONFIRMED: the answer was not ");
      expect(consoleFake.text()).toMatch(/NOT CONFIRMED: no answer within \d+ s\. Nothing was sent; this question is closed/);
      consoleFake.answers = ["code"];
      const sent: any = await sdk.tx.send(completed.signed, { confirm: "terminal" });
      expect(sent.submitted).toBe(true);
      expect(node.submits()).toBe(1);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("A1 · recordAuthoredPlan refuses a mainnet plan and records nothing; an altered plan is refused at sign (MAINNET_FOREIGN_PLAN_REFUSED, allowForeignPlan or not) and, written into the store and signed elsewhere, at send — before any question", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const dest = mainnetAddressOf(randomKey());
    const attacker = mainnetAddressOf(randomKey());
    const sdk = await openMainnet(ws);
    try {
      const { plan } = await prepareWalletPayment(sdk, { address: sender, to: dest, amount: "1" });
      expect(isAuthoredPlan(plan)).toBe(true);
      const altered = alterPlanCarefully(plan, attacker, 25_00000000n);
      expect(altered.to.address).toBe(dest);
      expect(altered.amountSompi).toBe((plan as any).amountSompi);
      expect(await codeOf(() => recordAuthoredPlan(altered))).toBe("MAINNET_PLAN_AUTHORSHIP_REFUSED");
      // a mainnet plan that calls itself testnet-10 is known by its addresses
      expect(await codeOf(() => recordAuthoredPlan({ ...altered, networkId: "testnet-10" }))).toBe("MAINNET_PLAN_AUTHORSHIP_REFUSED");
      expect(isAuthoredPlan(altered)).toBe(false);

      const signer = { 0: { authorize: () => ({ kind: "signature-script" as const, signatureScript: `41${"00".repeat(65)}` }) } };
      expect(await codeOf(() => sdk.tx.sign(altered, { authorizers: signer } as any))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      expect(await codeOf(() => sdk.tx.sign(altered, { authorizers: signer, allowForeignPlan: true } as any))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");

      // the altered plan in the store (its hash recomputes) and a transaction signed for it with the payer's own key
      await sdk.artifacts.write(altered);
      const signed: any = await signedOutsideHardkasRoutes(sdk, altered, pk);
      consoleFake.answers = ["code"];
      expect(await codeOf(() => sdk.tx.send(signed, { confirm: "terminal" }))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      expect(consoleFake.opened).toBe(0);
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("K1 · a key HardKAS manages (this workspace's dev account alice) never pays on mainnet: refused by name, behind a caller's authorizer and on the wallet route at sign (MAINNET_HARDKAS_KEY_REFUSED), and at send when signed elsewhere, before any question", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const alice = await getOrCreateDevAccount(ws, 0, "alice");
    expect(fs.existsSync(path.join(ws, ".hardkas", "dev-accounts", "alice.json"))).toBe(true);
    const aliceMainnet = mainnetAddressOf(alice.privateKey);
    const recipient = mainnetAddressOf(randomKey());
    const sdk = await openMainnet(ws);
    try {
      const plan: any = await sdk.tx.plan({ from: aliceMainnet, to: recipient, amount: "1" });
      expect(await codeOf(() => sdk.tx.sign(plan, "alice" as any))).toBe("MAINNET_SIGNING_DISABLED");
      expect(await codeOf(() => sdk.tx.sign(plan, { authorizers: { 0: keyAuthorizer(alice.privateKey) } } as any))).toBe("MAINNET_HARDKAS_KEY_REFUSED");
      // tx.plan keeps no copy in the store (`hardkas tx plan` does, and so does prepareWalletPayment on mainnet)
      expect(await codeOf(() => sdk.tx.checkMainnetWalletPlan(plan.contentHash))).toBe("MAINNET_WALLET_PLAN_UNRESOLVED");
      // the wallet route: no wallet is asked to sign for alice's coins (the request is built only from a checked plan);
      // the plan prepare made stays in the store, refused there by the same check (unusable)
      expect(await codeOf(() => prepareWalletPayment(sdk, { address: aliceMainnet, to: recipient, amount: "1" }))).toBe("MAINNET_HARDKAS_KEY_REFUSED");
      await sdk.artifacts.write(plan);
      expect(await codeOf(() => sdk.tx.checkMainnetWalletPlan(plan.contentHash))).toBe("MAINNET_HARDKAS_KEY_REFUSED");
      expect(await codeOf(() => walletPaymentRequestOf(sdk, plan))).toBe("MAINNET_HARDKAS_KEY_REFUSED");

      // signed outside HardKAS's routes with alice's key: the send compares the inputs the node lists with every key
      // HardKAS manages, whatever the signed artifact says about how it was signed
      const signed: any = await signedOutsideHardkasRoutes(sdk, plan, alice.privateKey);
      consoleFake.answers = ["code"];
      expect(await codeOf(() => sdk.tx.send(signed, { confirm: "terminal" }))).toBe("MAINNET_HARDKAS_KEY_REFUSED");
      expect(consoleFake.opened).toBe(0);
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("K1 · F8: HardKAS's own key authorizer refuses on mainnet with its own code (MAINNET_SIGNING_DISABLED) through the signer, for a key HardKAS does not manage", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sdk = await openMainnet(ws);
    try {
      const plan: any = await sdk.tx.plan({ from: mainnetAddressOf(pk), to: mainnetAddressOf(randomKey()), amount: "1" });
      const refusal: any = await sdk.tx.sign(plan, { authorizers: { 0: new PrivateKeyAuthorizer("own", pk) } } as any).then(
        () => undefined,
        (e: unknown) => e
      );
      expect(refusal?.code).toBe("MAINNET_SIGNING_DISABLED");
      expect(String(refusal?.message)).toMatch(/never generates, imports, unlocks, or signs on mainnet with locally managed keys/);
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("R14 · the wallet route reads the plan from the store and refuses an altered one (MAINNET_FOREIGN_PLAN_REFUSED); its review lists every output, the change and the fee from the transaction", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const dest = mainnetAddressOf(randomKey());
    const attacker = mainnetAddressOf(randomKey());
    const sdk = await openMainnet(ws);
    try {
      // on mainnet prepareWalletPayment keeps the plan in the store and builds the request from the checked copy
      const { plan, request } = await prepareWalletPayment(sdk, { address: sender, to: dest, amount: "1" });
      const checked: any = await sdk.tx.checkMainnetWalletPlan((plan as any).contentHash);
      expect(Object.isFrozen(checked)).toBe(true);
      expect((await walletPaymentRequestOf(sdk, plan)).request.txJsonString).toBe(request.txJsonString);
      const review = reviewMainnetWalletPlan({ plan: checked });
      expect(review.outputs.map((o) => [o.role, o.destination])).toEqual([
        ["payment", dest],
        ["change", sender]
      ]);
      expect(review.feeSompi).toBe(100_00000000n - 100000000n - BigInt(checked.change.amountSompi));
      const text = mainnetWalletReviewText(review);
      expect(text).toContain(`1. payment 1 KAS (100000000 sompi) -> ${dest}`);
      expect(text).toContain(`-> ${sender}`);
      expect(text).toContain(`(${review.feeSompi} sompi) = what the inputs hold above the outputs total`);

      const altered = alterPlanCarefully(plan, attacker, 25_00000000n);
      // an altered object under the original plan's contentHash: the request is the stored plan's, never the object's
      const underTheOriginalHash = await walletPaymentRequestOf(sdk, { ...altered, contentHash: (plan as any).contentHash } as any);
      expect(underTheOriginalHash.request.txJsonString).toBe(request.txJsonString);
      expect(JSON.stringify(underTheOriginalHash.request)).not.toContain(attacker);
      expect(await codeOf(() => sdk.tx.checkMainnetWalletPlan(altered.contentHash))).toBe("MAINNET_WALLET_PLAN_UNRESOLVED");
      expect(await codeOf(() => walletPaymentRequestOf(sdk, altered))).toBe("MAINNET_WALLET_PLAN_UNRESOLVED");
      await sdk.artifacts.write(altered);
      expect(await codeOf(() => sdk.tx.checkMainnetWalletPlan(altered.contentHash))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      expect(await codeOf(() => walletPaymentRequestOf(sdk, altered))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      // what a session's review would show for the altered plan's transaction: every output, the attacker's included
      expect(mainnetWalletReviewText(reviewMainnetWalletPlan({ plan: altered }))).toContain(attacker);
      // a transaction with one more output than its plan is not shown as that plan's
      const theirs = reviewMainnetWalletPlan({ plan: altered });
      expect(await codeOf(() => reviewMainnetWalletPlan({ plan: checked, transaction: { inputs: [], outputs: [] }, txId: theirs.txId }))).toBe("MAINNET_REVIEW_UNREADABLE");
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("T4 · the question is asked at the console device, never through the process's streams: a program that swaps stdin/stdout to read and type the code sees no question, and nobody at the console means nothing is sent", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      // what any script, plugin or dependency in the process could do (the review's T4)
      const names = ["stdin", "stdout", "stderr"] as const;
      const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(process, name)] as const);
      const input = new PassThrough();
      const output = new PassThrough();
      (input as any).isTTY = true;
      (output as any).isTTY = true;
      let seen = "";
      let typed = false;
      output.on("data", (chunk) => {
        seen += String(chunk);
        const shownCode = /Type (\d{6}) to send/.exec(seen);
        if (shownCode && !typed) {
          typed = true;
          setImmediate(() => input.write(`${shownCode[1]}\n`));
        }
      });
      consoleFake.answers = ["silence"];
      let code: string | undefined;
      for (const [name] of saved) Object.defineProperty(process, name, { configurable: true, get: () => (name === "stdin" ? input : output) });
      try {
        code = await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
      } finally {
        for (const [name, descriptor] of saved) if (descriptor) Object.defineProperty(process, name, descriptor);
        input.destroy();
        output.destroy();
      }
      expect(code).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(typed).toBe(false);
      expect(seen).not.toMatch(/Type \d{6} to send/);
      expect(consoleFake.opened).toBe(1);
      expect(consoleFake.text()).toMatch(/NOT CONFIRMED: no answer within \d+ s/);
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it("T4 · the real module opens this computer's console device itself: \\\\.\\CONIN$ and \\\\.\\CONOUT$ on Windows, /dev/tty elsewhere", async () => {
    const actual: any = await vi.importActual("../src/mainnet-door/console-device.js");
    expect(actual.consoleDevicePaths("win32")).toEqual({ read: "\\\\.\\CONIN$", write: "\\\\.\\CONOUT$" });
    expect(actual.consoleDevicePaths("linux")).toEqual({ read: "/dev/tty", write: "/dev/tty" });
    expect(actual.consoleDevicePaths("darwin")).toEqual({ read: "/dev/tty", write: "/dev/tty" });
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("T5 · two sends of one transaction at once: one question, one submit; the other is refused (TX_ALREADY_SUBMITTED) without a question", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      consoleFake.answers = ["code", "code"];
      const results = await Promise.allSettled([sdk.tx.send(completed.signed, { confirm: "terminal" }), sdk.tx.send(completed.signed, { confirm: "terminal" })]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(refused.reason?.code).toBe("TX_ALREADY_SUBMITTED");
      expect(consoleFake.opened).toBe(1);
      expect(node.submits()).toBe(1);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("T5 · two different transactions at once: asked one after the other, each with its own code, each sent once", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const a = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      const b = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()), "2");
      consoleFake.answers = ["code", "code"];
      const [sa, sb]: any[] = await Promise.all([sdk.tx.send(a.completed.signed, { confirm: "terminal" }), sdk.tx.send(b.completed.signed, { confirm: "terminal" })]);
      expect([sa.txId, sb.txId].sort()).toEqual([a.completed.txId, b.completed.txId].sort());
      expect(consoleFake.opened).toBe(2);
      expect(new Set(consoleFake.codes()).size).toBe(2);
      const text = consoleFake.text();
      // the first review and its question are whole before the second review starts
      const firstQuestion = text.indexOf("Type ");
      const secondReview = text.indexOf("MAINNET SEND", text.indexOf("MAINNET SEND") + 1);
      expect(firstQuestion).toBeGreaterThan(0);
      expect(secondReview).toBeGreaterThan(firstQuestion);
      expect(node.submits()).toBe(2);
      expect(node.submitted.map((t) => officialTxIdOf(t)).sort()).toEqual([a.completed.txId, b.completed.txId].sort());
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});

describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("MAINNET-ONE-DOOR-1 · nothing changes between the check, the question and the submit", () => {
  it("the signed artifact the caller holds is changed while the question waits: what is sent is what was checked and shown", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      const held: any = JSON.parse(JSON.stringify(completed.signed));
      const other = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()), "3");
      consoleFake.answers = [
        (code) => {
          // the caller's object now says another transaction
          held.signedTransaction = JSON.parse(JSON.stringify((other.completed.signed as any).signedTransaction));
          held.txId = other.completed.txId;
          return code;
        }
      ];
      const sent: any = await sdk.tx.send(held, { confirm: "terminal" });
      expect(sent.txId).toBe(completed.txId);
      expect(node.submits()).toBe(1);
      expect(officialTxIdOf(node.submitted[0])).toBe(completed.txId);
      expect(consoleFake.text()).toContain(completed.txId);
      expect(consoleFake.text()).not.toContain(other.completed.txId);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it("a signed artifact that reads differently each time is read once: the transaction sent is the one first read, checked and shown", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      const other = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()), "3");
      const first = JSON.parse(JSON.stringify((completed.signed as any).signedTransaction));
      const second = JSON.parse(JSON.stringify((other.completed.signed as any).signedTransaction));
      let reads = 0;
      const tricky: any = JSON.parse(JSON.stringify(completed.signed));
      Object.defineProperty(tricky, "signedTransaction", { enumerable: true, configurable: true, get: () => (reads++ === 0 ? first : second) });
      consoleFake.answers = ["code"];
      const sent: any = await sdk.tx.send(tricky, { confirm: "terminal" });
      expect(sent.txId).toBe(completed.txId);
      expect(reads).toBe(1);
      expect(officialTxIdOf(node.submitted[0])).toBe(completed.txId);
      expect(node.submits()).toBe(1);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it("the node's inputs change while the question waits: the send reads them again and refuses; nothing is sent", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await openMainnet(ws);
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      consoleFake.answers = [
        (code) => {
          node.state.utxoAmountSompi = 200_00000000;
          return code;
        }
      ];
      const code = await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
      expect(code).toBeDefined();
      expect(code).not.toMatch(/^\(no code\)/);
      expect(consoleFake.opened).toBe(1);
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it("the node stops saying it is synced, or says another network, while the question waits: refused on the send's own connection or before; nothing is sent", async () => {
    for (const change of [{ synced: false }, { network: "testnet-10" }] as const) {
      const node = await startMainnetStandIn();
      const ws = makeMainnetWorkspace(node.url, made);
      const sdk = await openMainnet(ws);
      try {
        const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
        consoleFake.answers = [
          (code) => {
            Object.assign(node.state, change);
            return code;
          }
        ];
        const code = await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" }));
        expect(["NODE_NOT_SYNCED", "NODE_NETWORK_MISMATCH"], JSON.stringify({ change, code })).toContain(code);
        expect(node.submits(), JSON.stringify(change)).toBe(0);
      } finally {
        await sdk.close();
        await node.close();
      }
    }
  });
});

describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("MAINNET-ONE-DOOR-1 · what the door's submit establishes when the node answers badly", () => {
  it("no answer (the door's time limit), or the connection lost once the request arrived: an unknown outcome (TX_SUBMISSION_OUTCOME_UNKNOWN), recorded; the same payment is not planned again unasked, and the same transaction is not sent again", async () => {
    for (const submit of ["silent", "drop"] as const) {
      const node = await startMainnetStandIn({ submit });
      const ws = makeMainnetWorkspace(node.url, made);
      const pk = randomKey();
      const sender = mainnetAddressOf(pk);
      const recipient = mainnetAddressOf(randomKey());
      const sdk = await openMainnet(ws);
      try {
        const { completed } = await walletPayment(sdk, pk, recipient);
        consoleFake.answers = ["code"];
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" })), submit).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
        expect(node.submits(), submit).toBe(1);
        expect(filesUnder(path.join(ws, ".hardkas")).some((f) => /submission/i.test(f)), submit).toBe(true);
        // MB-02: the same payment, planned again, is refused until the person says it is a new one
        expect(await codeOf(() => sdk.tx.plan({ from: sender, to: recipient, amount: "1" })), submit).toBe("PAYMENT_OUTCOME_UNRESOLVED");
        // one submission per txId: not sent again, and nobody is asked
        node.state.submit = "accept";
        consoleFake.answers = ["code"];
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" })), submit).toBe("TX_ALREADY_SUBMITTED");
        expect(node.submits(), submit).toBe(1);
        expect(consoleFake.opened, submit).toBe(1);
      } finally {
        await sdk.close();
        await node.close();
        consoleFake.reset();
      }
    }
  });

  it("the node's rejection is a rejection (TX_SUBMISSION_REJECTED); an answer naming another transaction is an unknown outcome", async () => {
    for (const [submit, expected] of [
      ["reject", "TX_SUBMISSION_REJECTED"],
      ["other-txid", "TX_SUBMISSION_OUTCOME_UNKNOWN"]
    ] as const) {
      const node = await startMainnetStandIn({ submit });
      const ws = makeMainnetWorkspace(node.url, made);
      const sdk = await openMainnet(ws);
      try {
        const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
        consoleFake.answers = ["code"];
        expect(await codeOf(() => sdk.tx.send(completed.signed, { confirm: "terminal" })), submit).toBe(expected);
        expect(node.submits(), submit).toBe(1);
      } finally {
        await sdk.close();
        await node.close();
        consoleFake.reset();
      }
    }
  });
});
