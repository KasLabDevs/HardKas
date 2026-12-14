/*
 * SWEEP-ONE-UTXO · on a real node (simnet level).
 *
 * A wallet holding one spendable UTXO could never be swept: HardKAS asked the kaspa-wasm Generator for its compound mode
 * (no outputs), which rusty-kaspa v2.1.0 makes a no-op below two UTXOs, and sweep() failed with UPSTREAM_PLANNER_EMPTY.
 * Fix B plans one UTXO as one output of its whole value, the fee taken from it. This suite checks the toolkit against a
 * real rusty-kaspad v2.1.0, the isolated simnet harness's own node (never the machine's localnet):
 *   - one UTXO swept to another address: one input, one output of its value less the fee; the node accepts it and its
 *     mempool fee is the planned fee, 203,600 sompi at the relay minimum (docs/guides/transactions/fees-and-mass.md);
 *     wallet.utxos.sweepPlan() previews exactly that transaction and signs nothing;
 *   - one mature coinbase UTXO: consolidate({ to }) at the node's fee estimate, swept the same way, and previewed by
 *     wallet.utxos.consolidate({ to });
 *   - one UTXO to the address that holds it: CONSOLIDATION_NOT_REQUIRED, nothing signed;
 *   - two UTXOs: the sweep path fix B left alone still spends both into one output;
 *   - the wallet swept first, now empty: NO_SPENDABLE_UTXOS, nothing signed;
 *   - a sweep's output swept on, at the same fee.
 * The wallets are WalletToolkit's synthetic simnet identities: their keys are computable from their names, by design
 * (WALLET-HD-0), so a spend is signed by @hardkas/accounts' KaspaWasmPrivateKeySigner with that key and planned, checked
 * and submitted by the toolkit itself. The tests run in order: the last two use what the first one left.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { KaspaWasmPrivateKeySigner } from "@hardkas/accounts";
import { KaspaJsonRpcClient } from "@hardkas/kaspa-rpc";
import { mineBlocks, startIsolatedSimnet, stopIsolatedSimnet, waitForTransaction, type IsolatedSimnetSession } from "../../testing/src/index.js";
import { WalletToolkit } from "../src/index.js";

const KAS = 100_000_000n;
/**
 * One Schnorr P2PK UTXO swept at the relay minimum (a fee rate of 1 pays it): the Generator prices the transaction with
 * room for a change output it then leaves out, 203,600 sompi, while the transaction's own mass, 1,624 g, would cost
 * 162,400 (docs/guides/transactions/fees-and-mass.md, "The whole balance").
 */
const ONE_UTXO_SWEEP_FEE = 203_600n;
const ONE_UTXO_SWEEP_MASS = 1_624n;

interface TestWallet {
  readonly wallet: WalletToolkit;
  readonly address: string;
  /** Every plan the wallet's signer was asked to sign. */
  readonly asked: unknown[];
}

let session: IsolatedSimnetSession;
let kaspa: any;
let workDir = "";
const clients: Array<{ close?: () => unknown }> = [];

let funder: TestWallet; // three coinbase UTXOs; pays the others
let single: TestWallet; // one 10 KAS payment UTXO
let singleDest: TestWallet;
let coinbase: TestWallet; // one mature coinbase UTXO
let coinbaseDest: TestWallet;
let selfOnly: TestWallet; // one 10 KAS UTXO, swept to itself
let pair: TestWallet; // two UTXOs, 5 + 7 KAS
let pairDest: TestWallet;

/** WalletToolkit's synthetic simnet key for a wallet name (deterministic-simulated-v1: account 0, receive chain, index 0). */
function syntheticKey(walletId: string): string {
  const seedRef = "seedref_" + createHash("sha256").update(`dev-fixture:${walletId}`).digest("hex").slice(0, 32);
  return createHash("sha256").update(`${seedRef}:m/44'/111111'/0'/0/0:simnet`).digest("hex");
}

async function openWallet(name: string): Promise<TestWallet> {
  const walletId = `sweep1-${name}`;
  const privateKey = syntheticKey(walletId);
  const address = String(new kaspa.PrivateKey(privateKey).toKeypair().toAddress("simnet").toString());
  const inner = new KaspaWasmPrivateKeySigner({ account: { kind: "kaspa", name: walletId, address, network: "simnet", privateKey } });
  const asked: unknown[] = [];
  const signer = {
    kind: "kaspa" as const,
    async signTxPlan(input: any) {
      asked.push(input.planArtifact);
      return inner.signTxPlan(input);
    }
  };
  const rpc = new KaspaJsonRpcClient({ url: session.rpcUrl, retry: { maxRetries: 0 }, expectedNetworkId: "simnet" });
  clients.push(rpc as { close?: () => unknown });
  const wallet = WalletToolkit.open(walletId, { storePath: path.join(workDir, `${walletId}.json`), networkId: "simnet", rpc, signer });
  await wallet.create();
  expect(await wallet.receive(), "the synthetic key controls the address the wallet receives at").toBe(address);
  return { wallet, address, asked };
}

const utxosAt = async (address: string) => (await session.rpc.getUtxosByAddress(address)) as any[];

async function mempoolSize(): Promise<number> {
  const raw: any = await session.rpc.getMempoolEntries();
  return (Array.isArray(raw) ? raw : (raw?.mempoolEntries ?? raw?.entries ?? [])).length;
}

/** The node's own fee for a transaction in its mempool (its inputs less its outputs). */
async function nodeFeeOf(txId: string): Promise<bigint> {
  const res: any = await session.rpc.call("getMempoolEntry", { transactionId: txId, includeOrphanPool: false, filterTransactionPool: false });
  const entry = res?.mempoolEntry ?? res?.entry ?? res;
  expect(entry?.fee, `the node's mempool entry for ${txId}`).toBeDefined();
  return BigInt(entry.fee);
}

/** Mines one block at a time, at most three, until the outputs of `txId` at `address` are in the node's UTXO index. */
async function confirm(address: string, txId: string) {
  for (let round = 0; round < 3; round++) {
    await mineBlocks(session, 1);
    try {
      return await waitForTransaction(session, address, txId, 5_000);
    } catch {
      /* not in a block yet */
    }
  }
  throw new Error(`NOT_CONFIRMED: ${txId} at ${address}`);
}

const inputsOfPlan = (plan: any): string[] => (plan.inputs as any[]).map((i) => `${i.outpoint.transactionId}:${i.outpoint.index}`).sort();
const inputsOfPreview = (preview: { inputs: ReadonlyArray<{ transactionId: string; outputIndex: number }> }): string[] =>
  preview.inputs.map((u) => `${u.transactionId}:${u.outputIndex}`).sort();
const outputsOfPlan = (plan: any): Array<[string, bigint]> => (plan.outputs as any[]).map((o) => [o.address, BigInt(o.amountSompi)]);
const outputsOfPreview = (preview: { outputs: any[] }): Array<[string, bigint]> => preview.outputs.map((o) => [o.address, BigInt(o.amount ?? o.amountSompi)]);

beforeAll(async () => {
  kaspa = loadManagedKaspaWasmSync();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sweep1-"));
  session = await startIsolatedSimnet();
  expect(session.containerName).not.toBe("hardkas-kaspad-toccata-v2");

  const wallets: TestWallet[] = [];
  for (const name of ["funder", "single", "single-dest", "coinbase", "coinbase-dest", "self", "pair", "pair-dest"]) wallets.push(await openWallet(name));
  [funder, single, singleDest, coinbase, coinbaseDest, selfOnly, pair, pairDest] = wallets as [TestWallet, TestWallet, TestWallet, TestWallet, TestWallet, TestWallet, TestWallet, TestWallet];

  // three coinbases for the funder, one for the coinbase wallet, then past the coinbase maturity (1000 DAA on simnet) and
  // the planners' 10-DAA margin
  await mineBlocks(session, 3, funder.address);
  await mineBlocks(session, 1, coinbase.address);
  await mineBlocks(session, 1_040);
  const funding = await funder.wallet.payMany({
    outputs: [
      { address: single.address, amount: 10n * KAS },
      { address: selfOnly.address, amount: 10n * KAS },
      { address: pair.address, amount: 5n * KAS },
      { address: pair.address, amount: 7n * KAS }
    ],
    feeRate: 1n
  });
  await confirm(single.address, funding.txId);

  expect((await utxosAt(single.address)).map((u) => [BigInt(u.amountSompi), Boolean(u.isCoinbase)])).toEqual([[10n * KAS, false]]);
  expect((await utxosAt(coinbase.address)).map((u) => Boolean(u.isCoinbase))).toEqual([true]);
  expect(await utxosAt(selfOnly.address)).toHaveLength(1);
  expect((await utxosAt(pair.address)).map((u) => BigInt(u.amountSompi)).sort((a, b) => (a < b ? -1 : 1))).toEqual([5n * KAS, 7n * KAS]);
  for (const dest of [singleDest, coinbaseDest, pairDest]) expect(await utxosAt(dest.address)).toHaveLength(0);
}, 300_000);

afterAll(async () => {
  for (const client of clients) {
    try {
      await client.close?.();
    } catch {
      /* closing anyway */
    }
  }
  if (session) await stopIsolatedSimnet(session);
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
}, 120_000);

describe("SWEEP-ONE-UTXO · the toolkit sweeps a wallet with one UTXO on a real node (rusty-kaspad v2.1.0 simnet)", () => {
  it("to another address: one input, one output of its value less the fee; sweepPlan() previews it without signing; the node accepts it and charges the planned fee", async () => {
    const preview = await single.wallet.utxos.sweepPlan({ destinationAddress: singleDest.address, feeRate: 1n });
    expect(single.asked, "the preview signs nothing").toHaveLength(0);

    const { txId, plan } = await single.wallet.sweep({ to: singleDest.address, feeRate: 1n });
    expect(single.asked).toHaveLength(1);
    const fee = BigInt(plan.estimatedFeeSompi);
    expect(fee).toBe(ONE_UTXO_SWEEP_FEE);
    expect(BigInt(plan.estimatedMass)).toBe(ONE_UTXO_SWEEP_MASS);
    expect(plan.inputs).toHaveLength(1);
    expect(plan.change ?? null).toBeNull();
    expect(outputsOfPlan(plan)).toEqual([[singleDest.address, 10n * KAS - fee]]);

    expect(inputsOfPreview(preview), "the preview spends what the sweep spent").toEqual(inputsOfPlan(plan));
    expect(outputsOfPreview(preview)).toEqual(outputsOfPlan(plan));
    expect(preview.estimatedFee).toBe(fee);

    expect(await nodeFeeOf(txId), "the node's fee is the planned fee").toBe(fee);
    const received = await confirm(singleDest.address, txId);
    expect(received.map((u) => u.amountSompi)).toEqual([10n * KAS - fee]);
    expect(await utxosAt(single.address)).toHaveLength(0);
  }, 120_000);

  it("one mature coinbase UTXO: consolidate({ to }) at the node's fee estimate sweeps it the same way; utxos.consolidate({ to }) previews it", async () => {
    const [held] = await utxosAt(coinbase.address);
    const value = BigInt(held.amountSompi);
    const preview = await coinbase.wallet.utxos.consolidate({ to: coinbaseDest.address });
    expect(coinbase.asked, "the preview signs nothing").toHaveLength(0);

    const { txId, plan } = await coinbase.wallet.consolidate({ to: coinbaseDest.address });
    const fee = BigInt(plan.estimatedFeeSompi);
    expect(plan.inputs).toHaveLength(1);
    expect(plan.change ?? null).toBeNull();
    expect(outputsOfPlan(plan)).toEqual([[coinbaseDest.address, value - fee]]);

    expect(inputsOfPreview(preview)).toEqual(inputsOfPlan(plan));
    expect(outputsOfPreview(preview)).toEqual(outputsOfPlan(plan));
    expect(preview.estimatedFee).toBe(fee);

    expect(await nodeFeeOf(txId)).toBe(fee);
    const received = await confirm(coinbaseDest.address, txId);
    expect(received.map((u) => u.amountSompi)).toEqual([value - fee]);
    expect(await utxosAt(coinbase.address)).toHaveLength(0);
  }, 120_000);

  it("one UTXO to the address that holds it: CONSOLIDATION_NOT_REQUIRED from consolidate() and sweep(), nothing signed or sent", async () => {
    await expect(selfOnly.wallet.consolidate({ feeRate: 1n })).rejects.toMatchObject({ code: "CONSOLIDATION_NOT_REQUIRED" });
    await expect(selfOnly.wallet.sweep({ to: selfOnly.address, feeRate: 1n })).rejects.toMatchObject({ code: "CONSOLIDATION_NOT_REQUIRED" });
    expect(selfOnly.asked).toHaveLength(0);
    expect(await mempoolSize()).toBe(0);
    expect(await utxosAt(selfOnly.address)).toHaveLength(1);
  }, 60_000);

  it("two UTXOs (the path fix B left alone): both spent into one output; the preview is that transaction; the node charges the planned fee", async () => {
    const preview = await pair.wallet.utxos.sweepPlan({ destinationAddress: pairDest.address, feeRate: 1n });

    const { txId, plan } = await pair.wallet.sweep({ to: pairDest.address, feeRate: 1n });
    const fee = BigInt(plan.estimatedFeeSompi);
    expect(plan.inputs).toHaveLength(2);
    expect(plan.change ?? null).toBeNull();
    expect(outputsOfPlan(plan)).toEqual([[pairDest.address, 12n * KAS - fee]]);

    expect(inputsOfPreview(preview)).toEqual(inputsOfPlan(plan));
    expect(outputsOfPreview(preview)).toEqual(outputsOfPlan(plan));
    expect(preview.estimatedFee).toBe(fee);

    expect(await nodeFeeOf(txId)).toBe(fee);
    const received = await confirm(pairDest.address, txId);
    expect(received.map((u) => u.amountSompi)).toEqual([12n * KAS - fee]);
    expect(await utxosAt(pair.address)).toHaveLength(0);
  }, 120_000);

  it("the wallet swept first, now empty: NO_SPENDABLE_UTXOS (a HardkasError), nothing signed", async () => {
    expect(await utxosAt(single.address), "the first test swept it").toHaveLength(0);
    const asked = single.asked.length;
    await expect(single.wallet.sweep({ to: singleDest.address, feeRate: 1n })).rejects.toMatchObject({ code: "NO_SPENDABLE_UTXOS", name: "HardkasError" });
    expect(single.asked).toHaveLength(asked);
  }, 60_000);

  it("a sweep's output swept on: one UTXO again, the same fee", async () => {
    const held = await utxosAt(singleDest.address);
    expect(held, "the first test's output").toHaveLength(1);
    const value = BigInt(held[0].amountSompi);
    const preview = await singleDest.wallet.utxos.sweepPlan({ destinationAddress: single.address, feeRate: 1n });

    const { txId, plan } = await singleDest.wallet.sweep({ to: single.address, feeRate: 1n });
    const fee = BigInt(plan.estimatedFeeSompi);
    expect(fee).toBe(ONE_UTXO_SWEEP_FEE);
    expect(outputsOfPlan(plan)).toEqual([[single.address, value - fee]]);
    expect(preview.estimatedFee).toBe(fee);

    expect(await nodeFeeOf(txId)).toBe(fee);
    const received = await confirm(single.address, txId);
    expect(received.map((u) => u.amountSompi)).toEqual([value - fee]);
    expect(await utxosAt(singleDest.address)).toHaveLength(0);
    expect(await mempoolSize()).toBe(0);
  }, 120_000);
});
