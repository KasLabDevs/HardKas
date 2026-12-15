import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  MAINNET_BROADCAST_ENABLED,
  MAINNET_CONNECTIONS_ENABLED,
  MAINNET_NODE_MANAGEMENT_ENABLED,
  MAINNET_OWN_KEY_SIGNING_ENABLED,
  MAINNET_TRANSACTIONS_ENABLED,
  MAINNET_WALLET_SIGNING_ENABLED,
  loadManagedKaspaWasmSync,
  signKaspaInputEcdsa,
  signKaspaInputSchnorr
} from "@hardkas/core";
import { finalizeTxPlanIdentity, HardkasSchemas, HARDKAS_VERSION } from "@hardkas/artifacts";
import {
  signSilverSpend,
  signTxPlanArtifact,
  signV1Draft
} from "../src/index.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("MA-04 · HardKAS own-key mainnet signing stays permanently prohibited in Phase 2", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("policy flags enforce Option B split: external wallet Phase 2 open, own keys and local node permanently closed", () => {
    expect(MAINNET_CONNECTIONS_ENABLED).toBe(true);
    expect(MAINNET_WALLET_SIGNING_ENABLED).toBe(true);
    expect(MAINNET_BROADCAST_ENABLED).toBe(true);
    expect(MAINNET_OWN_KEY_SIGNING_ENABLED).toBe(false);
    expect(MAINNET_NODE_MANAGEMENT_ENABLED).toBe(false);
  });

  it("static contract: every own-key / local signing module invokes assertNoHardkasKeyOnMainnet", () => {
    const requiredModules = [
      "packages/accounts/src/signer.ts",
      "packages/accounts/src/kaspa-wasm-signer.ts",
      "packages/accounts/src/v1-draft.ts",
      "packages/accounts/src/v1-engine.ts",
      "packages/accounts/src/silver-spend.ts",
      "packages/accounts/src/silver-covenant.ts",
      "packages/accounts/src/hd-wallet-manager.ts",
      "packages/sdk/src/tx.ts",
      "packages/sdk/src/hd-wallet.ts",
      "packages/sdk/src/escrow.ts",
      "packages/sdk/src/covenants.ts",
      "packages/sdk/src/kcc20.ts",
      "packages/sdk/src/pskt/portable.ts",
      "packages/toolkit/src/wallet.ts",
      "packages/cli/src/runners/pskt/mutating.ts",
      "packages/cli/src/runners/tx-sign-runner.ts",
      "packages/cli/src/runners/accounts-consolidate-runner.ts",
      "packages/cli/src/commands/kcc.ts"
    ];
    for (const rel of requiredModules) {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(text, `${rel} must reference assertNoHardkasKeyOnMainnet`).toMatch(/assertNoHardkasKeyOnMainnet/);
    }
  });

  it("runtime contract: pure sighash and account signers refuse every mainnet spelling with MAINNET_SIGNING_DISABLED", async () => {
    const k = loadManagedKaspaWasmSync();
    const dummyTx = {
      version: 0,
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: "",
      inputs: [
        {
          transactionId: "aa".repeat(32),
          index: 0,
          sequence: 0n,
          sigOpCount: 1
        }
      ],
      outputs: [{ value: 100000000n, scriptPublicKey: { version: 0, script: `20${"11".repeat(32)}ac` } }]
    };
    const dummyUtxo = { amount: 200000000n, scriptPublicKey: { version: 0, script: `20${"11".repeat(32)}ac` } };
    const pk = crypto.randomBytes(32).toString("hex");
    const addr = String(new k.PrivateKey(pk).toAddress("mainnet").toString());

    for (const net of ["mainnet", "kaspa-mainnet", "kaspa", "Mainnet", "mainnet-1"]) {
      expect(() =>
        signKaspaInputSchnorr({ tx: dummyTx as any, inputIndex: 0, utxo: dummyUtxo, privateKey: pk, networkId: net })
      ).toThrowError(expect.objectContaining({ code: "MAINNET_SIGNING_DISABLED" }));
      expect(() =>
        signKaspaInputEcdsa({ tx: dummyTx as any, inputIndex: 0, utxo: dummyUtxo, privateKey: pk, networkId: net })
      ).toThrowError(expect.objectContaining({ code: "MAINNET_SIGNING_DISABLED" }));

      const plan = finalizeTxPlanIdentity({
        schema: HardkasSchemas.TxPlan,
        hardkasVersion: HARDKAS_VERSION,
        version: "1.0.0-alpha",
        planId: "p-ma04",
        createdAt: new Date().toISOString(),
        networkId: net,
        mode: "rpc",
        execution: { mode: "rpc", domain: "kaspa-l1", network: net },
        from: { address: addr },
        to: { address: addr },
        amountSompi: "100000000",
        estimatedFeeSompi: "10000",
        inputs: [
          {
            outpoint: { transactionId: "aa".repeat(32), index: 0 },
            address: addr,
            amountSompi: "200000000",
            scriptPublicKey: `000020${"11".repeat(32)}ac`
          }
        ],
        outputs: [{ address: addr, amountSompi: "100000000" }],
        change: { address: addr, amountSompi: "99990000" }
      } as any);

      await expect(
        signTxPlanArtifact({
          target: { mode: "rpc", domain: "kaspa-l1", network: net } as any,
          planArtifact: plan,
          account: { name: "own", kind: "kaspa", network: net as any, address: addr, privateKey: pk } as any,
          allowMainnet: true
        })
      ).rejects.toMatchObject({ code: "MAINNET_SIGNING_DISABLED" });
    }

    expect(() => signV1Draft({ draft: { networkId: "mainnet" } as any, plan: { networkId: "mainnet" }, account: "a", privateKey: pk })).toThrowError(expect.objectContaining({ code: "MAINNET_SIGNING_DISABLED" }));
    expect(() => signSilverSpend({ schema: "hardkas.silverSpendDraft", networkId: "kaspa-mainnet" } as any, pk)).toThrowError(expect.objectContaining({ code: "MAINNET_SIGNING_DISABLED" }));
  });
});
