import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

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
import { buildP2pkSignatureScriptHex, signKaspaInputSchnorr, MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { toPlainOfficialTransaction } from "@hardkas/kaspa-rpc";
import { Hardkas } from "../src/index.js";
import { sentTransactionMismatch } from "../src/sent-reading.js";
import { consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import { kaspa, mainnetAddressOf, makeMainnetWorkspace, randomKey, spkHex, startMainnetStandIn, walletPayment } from "./helpers/mainnet-stand-in.js";
import { withSignedPayload } from "./helpers/official-signed-payload.js";

// A18-3 (audit of 2026-12-12) · what a payment plan never states and the console question never shows. A signature
// commits to a transaction's payload, subnetwork, gas and, per input, its sequence and signature-operation count; the
// plan check of a mainnet send held none of them to anything, so a payment the payer's own key signed with a payload
// added went through the question and out of the door. On mainnet they are now the ones of a payment as HardKAS builds
// it and hands a wallet (wallets/wallet-transaction.ts refuses the same before a wallet is asked), or the send refuses
// (SIGNED_PLAN_MISMATCH) before any question. Off mainnet nothing changes. A loopback stand-in node that says it is
// mainnet; the console is the test's; throwaway keys; nothing leaves this machine.

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const SIG = "41" + "00".repeat(65);

function planAndPayload() {
  kaspa();
  const payer = mainnetAddressOf(randomKey());
  const payee = mainnetAddressOf(randomKey());
  const outpoint = { transactionId: "0f".repeat(32), index: 0 };
  const plan = {
    contentHash: "aa".repeat(32),
    inputs: [{ outpoint, amountSompi: "1000000000", address: payer }],
    outputs: [{ address: payee, amountSompi: "100000000" }],
    change: { address: payer, amountSompi: "899990000" }
  };
  const tx = {
    version: 0,
    inputs: [{ previousOutpoint: outpoint, signatureScript: SIG, sequence: 0, sigOpCount: 1 }],
    outputs: [
      { amount: 100000000, scriptPublicKey: { version: 0, scriptPublicKey: spkHex(payee).slice(4) } },
      { amount: 899990000, scriptPublicKey: { version: 0, scriptPublicKey: spkHex(payer).slice(4) } }
    ],
    lockTime: 0,
    subnetworkId: "00".repeat(20),
    gas: 0,
    storageMass: 0,
    payload: ""
  };
  return { plan, tx };
}

const withInput = (tx: any, more: Record<string, unknown>) => ({ ...tx, inputs: [{ ...tx.inputs[0], ...more }] });

/** Each field alone, with the words the refusal must name it by. */
const UNSTATED: ReadonlyArray<readonly [string, (tx: any) => any, RegExp]> = [
  ["a payload of 4 bytes", (tx) => ({ ...tx, payload: "deadbeef" }), /payload of 4 byte/],
  ["a payload of 1 byte", (tx) => ({ ...tx, payload: "00" }), /payload of 1 byte/],
  ["a non-native subnetwork", (tx) => ({ ...tx, subnetworkId: "03" + "00".repeat(19) }), /subnetwork is 03/],
  ["gas 7", (tx) => ({ ...tx, gas: 7 }), /gas 7/],
  ["gas 1 as text", (tx) => ({ ...tx, gas: "1" }), /gas 1/],
  ["sequence 1 (a relative lock)", (tx) => withInput(tx, { sequence: 1 }), /input 1 states sequence 1/],
  ["the maximum sequence (a final input)", (tx) => withInput(tx, { sequence: "18446744073709551615" }), /input 1 states sequence 18446744073709551615/],
  ["9 signature operations", (tx) => withInput(tx, { sigOpCount: 9 }), /input 1 declares 9 signature operation/],
  ["0 signature operations", (tx) => withInput(tx, { sigOpCount: 0 }), /input 1 declares 0 signature operation/],
  ["a compute budget", (tx) => withInput(tx, { computeBudget: 12 }), /input 1 states compute budget 12/]
];

describe("A18-3 · the transaction as sent, read strictly (mainnet): the fields a payment plan never states", () => {
  it("control: the payment as HardKAS builds it is the plan's transaction, strict or not", () => {
    const { plan, tx } = planAndPayload();
    for (const body of [tx, withInput(tx, { computeBudget: 0 })]) {
      const raw = JSON.stringify(body);
      const sent = toPlainOfficialTransaction(raw).transaction;
      expect(sentTransactionMismatch(sent, plan, raw, { version: 0, strict: true })).toBeUndefined();
      expect(sentTransactionMismatch(sent, plan, raw, { version: 0, strict: false })).toBeUndefined();
    }
  });

  for (const [what, alter, names] of UNSTATED) {
    it(`${what}: not the plan's transaction on mainnet, and named in the refusal; off mainnet the reading is the one it was`, () => {
      const { plan, tx } = planAndPayload();
      const raw = JSON.stringify(alter(tx));
      const sent = toPlainOfficialTransaction(raw).transaction;
      const why = sentTransactionMismatch(sent, plan, raw, { version: 0, strict: true });
      expect(why).toBeTypeOf("string");
      expect(why).toMatch(names);
      expect(sentTransactionMismatch(sent, plan, raw, { version: 0, strict: false })).toBeUndefined();
    });
  }

  it("a second input that alone states a sequence or another count is found, by its position", () => {
    const { plan, tx } = planAndPayload();
    const second = { transactionId: "1e".repeat(32), index: 1 };
    const two = (more: Record<string, unknown>) => ({
      ...tx,
      inputs: [tx.inputs[0], { previousOutpoint: second, signatureScript: SIG, sequence: 0, sigOpCount: 1, ...more }]
    });
    const plan2 = { ...plan, inputs: [...plan.inputs, { outpoint: second, amountSompi: "1", address: plan.change.address }] };
    for (const [more, names] of [
      [{ sequence: 5 }, /input 2 states sequence 5/],
      [{ sigOpCount: 2 }, /input 2 declares 2 signature operation/]
    ] as const) {
      const raw = JSON.stringify(two(more));
      const sent = toPlainOfficialTransaction(raw).transaction;
      expect(sentTransactionMismatch(sent, plan2, raw, { version: 0, strict: true })).toMatch(names);
    }
    const raw = JSON.stringify(two({}));
    expect(sentTransactionMismatch(toPlainOfficialTransaction(raw).transaction, plan2, raw, { version: 0, strict: true })).toBeUndefined();
  });
});

// ----------------------------------------------------------------------------- end to end, through sdk.tx.send

const made: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let restoreStdin: (() => void) | undefined;

beforeAll(() => {
  kaspa();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-a18-3-authored-"));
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

/** The payload signed again by the payer's key after `alter` changed it (Schnorr, SIGHASH_ALL, over the altered transaction). */
function resigned(tx: any, plan: any, pk: string, alter: (tx: any) => any): any {
  const altered = alter(tx);
  const sighashTx = {
    version: Number(altered.version ?? 0),
    inputs: altered.inputs.map((i: any) => ({
      transactionId: String(i.previousOutpoint.transactionId),
      index: Number(i.previousOutpoint.index),
      sequence: BigInt(i.sequence ?? 0),
      sigOpCount: Number(i.sigOpCount ?? 1)
    })),
    outputs: altered.outputs.map((o: any) => ({
      value: BigInt(o.amount ?? o.value),
      scriptPublicKey: { version: Number(o.scriptPublicKey.version ?? 0), script: String(o.scriptPublicKey.scriptPublicKey ?? o.scriptPublicKey.script) }
    })),
    lockTime: BigInt(altered.lockTime ?? 0),
    subnetworkId: String(altered.subnetworkId ?? "00".repeat(20)),
    gas: BigInt(altered.gas ?? 0),
    payload: String(altered.payload ?? "")
  };
  const inputs = altered.inputs.map((input: any, i: number) => {
    const spk = String(plan.inputs[i].scriptPublicKey);
    const utxo = { amount: BigInt(plan.inputs[i].amountSompi), scriptPublicKey: { version: parseInt(spk.slice(0, 4), 16), script: spk.slice(4) } };
    const sig = signKaspaInputSchnorr({ tx: sighashTx, inputIndex: i, utxo, privateKey: pk });
    return { ...input, signatureScript: buildP2pkSignatureScriptHex(sig, 1) };
  });
  return { ...altered, inputs };
}

const SIGNED_BY_THE_PAYER: ReadonlyArray<readonly [string, (tx: any) => any, RegExp]> = [
  ["a payload of 4 bytes", (tx) => ({ ...tx, payload: "deadbeef" }), /payload of 4 byte/],
  ["sequence 1 on its input", (tx) => ({ ...tx, inputs: tx.inputs.map((i: any) => ({ ...i, sequence: "1" })) }), /states sequence 1/],
  ["gas 5", (tx) => ({ ...tx, gas: "5" }), /gas 5/]
];

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("A18-3 · sdk.tx.send on mainnet: a payment its payer signed with more than its plan states", () => {
  for (const [what, alter, names] of SIGNED_BY_THE_PAYER) {
    it(`${what}: refused before any question (SIGNED_PLAN_MISMATCH); the node receives no transaction`, async () => {
      const node = await startMainnetStandIn();
      const ws = makeMainnetWorkspace(node.url, made);
      const pk = randomKey();
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
      try {
        const { plan, completed } = await walletPayment(sdk, pk, mainnetAddressOf(randomKey()));
        const forged = withSignedPayload(completed.signed, (tx) => resigned(tx, plan, pk, alter));
        consoleFake.answers = ["code"];
        const refusal: any = await sdk.tx.send(forged, { confirm: "terminal" }).then(
          () => undefined,
          (e) => e
        );
        expect(refusal?.code).toBe("SIGNED_PLAN_MISMATCH");
        expect(String(refusal?.message)).toMatch(names);
        expect(String(refusal?.message)).toContain("Nothing was sent or recorded");
        // nobody was asked, and nothing reached the node
        expect(consoleFake.opened).toBe(0);
        expect(node.submits()).toBe(0);
      } finally {
        await sdk.close();
        await node.close();
      }
    });
  }

  it("control: the same payment as the wallet signed it is asked about once and sent once", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
    try {
      const { completed } = await walletPayment(sdk, randomKey(), mainnetAddressOf(randomKey()));
      consoleFake.answers = ["code"];
      const sent: any = await sdk.tx.send(completed.signed, { confirm: "terminal" });
      expect(sent?.submitted).toBe(true);
      expect(consoleFake.opened).toBe(1);
      expect(node.submits()).toBe(1);
      const out = node.submitted[0] as any;
      expect(String(out?.payload ?? "")).toBe("");
      expect(BigInt(out?.gas ?? 0)).toBe(0n);
      expect(String(out?.subnetworkId)).toMatch(/^0{40}$/);
      for (const input of out.inputs as any[]) {
        expect(BigInt(input.sequence ?? 0)).toBe(0n);
        expect(Number(input.sigOpCount)).toBe(1);
      }
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});
