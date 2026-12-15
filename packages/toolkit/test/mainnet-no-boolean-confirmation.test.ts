/*
 * MAINNET-CONFIRMATION-1 (review of the mainnet branch, R-4) · WalletToolkit. `mainnetConfirmed: true` used to stand
 * for "a person confirmed" while being a value the program sets; with it and an external signer, the toolkit's own
 * mainnet rule let a spend through. It is no longer read: the toolkit does not spend on mainnet, whatever the signer
 * and whatever the options, and it refuses before it asks the node anything.
 * In-process fakes only: no network, no wallet with funds.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MAINNET_TRANSACTIONS_ENABLED, loadManagedKaspaWasmSync } from "@hardkas/core";
import { WalletToolkit } from "../src/index.js";

const kaspa = loadManagedKaspaWasmSync();
const SRC = String(new kaspa.PrivateKey("11".repeat(32)).toAddress("mainnet").toString());
const DEST = String(new kaspa.PrivateKey("22".repeat(32)).toAddress("mainnet").toString());

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hk-toolkit-mainnet-"));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

let n = 0;

/**
 * A wallet declared for mainnet, on a node that says mainnet, with an EXTERNAL signer. The rest of the spend path (the
 * wallet's address, its UTXOs, the planner) is stood in, so the network rule is the only thing between the call and a
 * signature.
 */
function mainnetWallet(options: Record<string, unknown>) {
  const log: string[] = [];
  const rpc: any = {
    async getServerInfo() {
      log.push("server");
      return { networkId: "mainnet" };
    },
    async getBlockDagInfo() {
      log.push("dag");
      return { network: "mainnet", virtualDaaScore: 1000n };
    },
    async submitTransaction() {
      log.push("submit");
      return { transactionId: "ff".repeat(32) };
    }
  };
  const signer: any = {
    async signTxPlan() {
      log.push("sign");
      return { txId: "ff".repeat(32), signedTransaction: { format: "hex", payload: "{}" } };
    }
  };
  const w = WalletToolkit.open(`m${++n}`, {
    storePath: path.join(tmp, `m${n}.json`),
    networkId: "mainnet",
    rpc,
    signer,
    coinbaseMaturity: 100n,
    ...(options as any)
  });
  vi.spyOn(w, "receive").mockResolvedValue(SRC);
  vi.spyOn(w.utxos, "list").mockResolvedValue([
    { transactionId: "aa".repeat(32), outputIndex: 0, amountSompi: 10_000_000n, scriptPublicKey: "00", blockDaaScore: 1n, isCoinbase: false }
  ] as any);
  const plan = {
    inputs: [{ outpoint: { transactionId: "aa".repeat(32), index: 0 }, address: SRC, amountSompi: 10_000_000n }],
    outputs: [{ address: DEST, amountSompi: 1_000n }],
    estimatedMass: 1000n,
    estimatedFeeSompi: 2000n
  };
  vi.spyOn(w as any, "planUpstream").mockResolvedValue({ plan });
  return { w, log };
}

const SPENDS: Array<[string, (w: WalletToolkit) => Promise<unknown>]> = [
  ["send", (w) => w.send({ to: DEST, amount: 1_000n, feeRate: 1n })],
  ["payMany", (w) => w.payMany({ outputs: [{ address: DEST, amount: 1_000n }], feeRate: 1n })],
  ["sweep", (w) => w.sweep({ to: DEST, feeRate: 1n })],
  ["consolidate", (w) => w.consolidate({ feeRate: 1n })],
  ["split", (w) => w.split({ outputsCount: 2, amountPerOutput: 1_000n, feeRate: 1n })]
];

/** What a caller could pass hoping it counts as a confirmation. */
const OPTIONS: Array<Record<string, unknown>> = [
  {},
  { mainnetConfirmed: true },
  { mainnetConfirmed: "yes" },
  { mainnetConfirmation: true },
  { mainnetConfirmation: { kind: "hardkas.mainnetBroadcastConfirmation", txId: "ff".repeat(32), confirmedAt: "x" } }
];

describe("MAINNET-CONFIRMATION-1 · WalletToolkit does not spend on mainnet, and `mainnetConfirmed` is not read", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED).each(SPENDS)(
    "%s with an external signer: MAINNET_BROADCAST_DISABLED whatever is passed as a confirmation; the node is not asked, nothing is signed or sent",
    async (_name, spend) => {
      for (const options of OPTIONS) {
        const { w, log } = mainnetWallet(options);
        let refused: any;
        try {
          await spend(w);
        } catch (e) {
          refused = e;
        }
        expect(refused?.code, JSON.stringify(options)).toBe("MAINNET_BROADCAST_DISABLED");
        expect(String(refused?.message)).toContain("mainnetConfirmed is not read");
        expect(String(refused?.message)).toContain("hardkas tx send <signed.json>");
        expect(String(refused?.message)).toContain("Nothing was signed or sent.");
        // no read of the node's identity, no signature, no submit
        expect(log, JSON.stringify(options)).toEqual([]);
      }
    }
  );

  it("the refusal no longer tells the caller to set a boolean", async () => {
    const { w } = mainnetWallet({});
    let refused: any;
    try {
      await w.send({ to: DEST, amount: 1_000n, feeRate: 1n });
    } catch (e) {
      refused = e;
    }
    expect(String(refused?.message)).not.toMatch(/mainnetConfirmed: true/);
    expect(String(refused?.message)).not.toMatch(/require explicit human confirmation/);
  });
});
