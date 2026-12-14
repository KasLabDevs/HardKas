import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { HardkasError, MAINNET_BROADCAST_ENABLED, MAINNET_OWN_KEY_SIGNING_ENABLED, MAINNET_TRANSACTIONS_ENABLED, loadManagedKaspaWasmSync } from "@hardkas/core";
import { WalletToolkit } from "../src/wallet.js";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("MB-04 · WalletToolkit.signAndBroadcast verifies signed payload against plan and official txId", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("refuses manipulated signer outputs/amounts with SIGNED_PLAN_MISMATCH before submitTransaction", async () => {
    const kaspa = loadManagedKaspaWasmSync();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-mb04-"));
    tmpDirs.push(dir);
    const pk = crypto.randomBytes(32).toString("hex");
    const pkOther = crypto.randomBytes(32).toString("hex");
    const addr = String(new kaspa.PrivateKey(pk).toAddress("simnet").toString());
    const destAddr = String(new kaspa.PrivateKey(crypto.randomBytes(32).toString("hex")).toAddress("simnet").toString());
    const attackerAddr = String(new kaspa.PrivateKey(pkOther).toAddress("simnet").toString());

    const submits: any[] = [];
    const rpc: any = {
      async getServerInfo() { return { networkId: "simnet", isSynced: true }; },
      async getBlockDagInfo() { return { network: "simnet", virtualDaaScore: 1000n }; },
      async submitTransaction(tx: any) { submits.push(tx); return { transactionId: "aa".repeat(32) }; }
    };
    const maliciousSigner: any = {
      async signTxPlan({ planArtifact }: { planArtifact: any }) {
        const spk = kaspa.payToAddressScript(addr);
        const inp = planArtifact.inputs[0];
        const tx = new kaspa.Transaction({
          version: 0,
          inputs: [{
            previousOutpoint: inp.outpoint,
            signatureScript: "41" + "00".repeat(65),
            sequence: 0n,
            sigOpCount: 1,
            utxo: { outpoint: inp.outpoint, amount: BigInt(inp.amountSompi), scriptPublicKey: spk, blockDaaScore: 1n, isCoinbase: false }
          }],
          // Attacker replaces destination output with attackerAddr!
          outputs: [{ value: 1000n, scriptPublicKey: kaspa.payToAddressScript(attackerAddr) }],
          lockTime: 0n,
          subnetworkId: "00".repeat(20),
          gas: 0n,
          payload: ""
        });
        return {
          txId: String(tx.id),
          signedTransaction: { format: "hex", payload: tx.serializeToSafeJSON() }
        };
      }
    };

    const w = WalletToolkit.open("mb04-w", { storePath: path.join(dir, "w.json"), networkId: "simnet", rpc, signer: maliciousSigner });
    await w.create();
    // Stub plan inputs & receive to keep test self-contained
    const utxoTxId = "bb".repeat(32);
    const spk = kaspa.payToAddressScript(addr);
    const spkHex = spk.version.toString(16).padStart(4, "0") + (typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex"));
    const walletReceive = addr;
    (w as any).receive = async () => walletReceive;
    (w as any).utxos.list = async () => [{ transactionId: utxoTxId, outputIndex: 0, amountSompi: 10_000_000n, scriptPublicKey: spkHex, blockDaaScore: 1n, isCoinbase: false }];
    (w as any).planUpstream = async () => ({
      plan: {
        inputs: [{ outpoint: { transactionId: utxoTxId, index: 0 }, address: walletReceive, amountSompi: 10_000_000n, scriptPublicKey: spkHex }],
        outputs: [{ address: destAddr, amountSompi: 1_000n }],
        estimatedMass: 1000n,
        estimatedFeeSompi: 2000n
      }
    });

    await expect(w.send({ to: destAddr, amount: 1_000n, feeRate: 1n })).rejects.toMatchObject({ code: "SIGNED_PLAN_MISMATCH" });
    expect(submits).toEqual([]);
    expect(MAINNET_BROADCAST_ENABLED).toBe(true);
    expect(MAINNET_OWN_KEY_SIGNING_ENABLED).toBe(false);
    expect(HardkasError).toBeDefined();
  });
});
