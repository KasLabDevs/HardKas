import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { pskt } from "@hardkas/sdk";
import {
  encodeMobileSessionQr,
  generateMobilePrivateKey,
  createMobileAccount
} from "@hardkas/sdk/mobile";
import { startFakeNode, type FakeNode } from "../../../packages/cli/test/helpers/int9-a-fake-node.js";
import { renderQrSvg } from "../web/qr.js";
import {
  previewPsktQr,
  refreshNodeAndBalance,
  runOnDeviceSdkDiagnostics,
  signPsktQrOnDevice
} from "../web/wallet-core.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const labDir = path.resolve(__dirname, "..");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// Inject Node WebSocket for running the browser wallet core inside Vitest
(globalThis as any).WebSocket = WebSocket;

describe("@hardkas/example-mobile-android-wallet", () => {
  const k: any = loadManagedKaspaWasmSync();
  const aliceKey = sha("android-wallet-alice");
  const bobKey = sha("android-wallet-bob");
  const out0 = sha("android-wallet-utxo-0");
  const out1 = sha("android-wallet-utxo-1");
  let fakeSimnet: FakeNode;

  beforeAll(async () => {
    const aliceAddr = createMobileAccount({ privateKeyHex: aliceKey, networkId: "simnet" }).address;
    const bobAddr = createMobileAccount({ privateKeyHex: bobKey, networkId: "simnet" }).address;
    fakeSimnet = await startFakeNode("android-wallet-simnet", {
      network: "simnet",
      isSynced: true,
      utxos: [
        { address: aliceAddr, transactionId: out0, index: 0, amount: "500000000", blockDaaScore: "100" },
        { address: bobAddr, transactionId: out1, index: 0, amount: "250000000", blockDaaScore: "101" }
      ]
    });
  });

  afterAll(async () => {
    await fakeSimnet?.close();
  });

  it("renders crisp QR SVGs and passes all on-device cryptographic/policy checks", async () => {
    const priv = generateMobilePrivateKey();
    const acct = createMobileAccount({ privateKeyHex: priv, networkId: "simnet" });
    const svg = renderQrSvg(acct.address, acct.address);
    expect(svg).toContain("<svg");
    expect(svg).toContain("shape-rendering=\"crispEdges\"");
    expect(svg).toContain("<path fill=\"#071014\"");

    const results = await runOnDeviceSdkDiagnostics("simnet", priv);
    expect(results).toHaveLength(5);
    for (const r of results) {
      expect(r.ok, `${r.name}: ${r.detail}`).toBe(true);
    }
  });

  it("queries simnet balance and co-signs a backend PSKT session cleanly", async () => {
    const alice = createMobileAccount({ privateKeyHex: aliceKey, networkId: "simnet" });
    const bob = createMobileAccount({ privateKeyHex: bobKey, networkId: "simnet" });

    const snap = await refreshNodeAndBalance(fakeSimnet.url, "simnet", alice.address);
    expect(snap.balanceSompi).toBe("500000000");
    expect(snap.balanceKas).toBe("5");
    expect(snap.spendableCount).toBe(1);

    const plan = {
      planId: "plan-android-pskt",
      networkId: "simnet",
      from: { address: alice.address, input: "alice" },
      to: { address: bob.address, input: "bob" },
      amountSompi: "600000000",
      estimatedFeeSompi: "50000",
      estimatedMass: "2000",
      inputs: [
        { outpoint: { transactionId: out0, index: 0 }, amountSompi: "500000000", address: alice.address },
        { outpoint: { transactionId: out1, index: 0 }, amountSompi: "250000000", address: bob.address }
      ],
      outputs: [{ address: bob.address, amountSompi: "600000000" }],
      change: { address: alice.address, amountSompi: "149950000" }
    };

    const backendSession = await pskt.createSession(plan, "kaspa-wasm-local");
    const qr = encodeMobileSessionQr(backendSession);
    const { preview } = previewPsktQr(qr);
    expect(preview.feeSompi).toBe("50000");

    const signed = await signPsktQrOnDevice({
      qrOrJson: qr,
      endpoint: fakeSimnet.url,
      networkId: "simnet",
      privateKeyHex: aliceKey,
      participantId: "android-pocket",
      inputIndexes: [0]
    });
    expect(signed.signedSession.revision).toBe(1);
    expect(signed.signedSession.runtimeBinding.adapterId).toBe("portable-js");

    // Co-sign bob on backend & verify with kaspa-wasm
    const bobSigned = await pskt.signSession(
      backendSession,
      {
        participantId: "bob",
        keyMaterial: Uint8Array.from(Buffer.from(bobKey, "hex")),
        inputIndexes: [1]
      },
      { networkId: "simnet", node: fakeSimnet.url ? { getUtxosByAddress: (a: string) => refreshNodeAndBalance(fakeSimnet.url, "simnet", a).then((r) => r.utxos) } : undefined }
    );
    const merged = await pskt.mergeSessions([signed.signedSession, bobSigned]);
    const finalized = await pskt.finalizeSession(merged);
    const extracted = await pskt.extractSession(finalized);

    const wasmTx = new k.Transaction({
      version: extracted.transaction.version,
      inputs: extracted.transaction.inputs.map((inp: any, i: number) => ({
        previousOutpoint: inp.previousOutpoint,
        signatureScript: inp.signatureScript,
        sequence: BigInt(inp.sequence),
        sigOpCount: inp.sigOpCount,
        utxo: {
          outpoint: inp.previousOutpoint,
          amount: i === 0 ? 500_000_000n : 250_000_000n,
          scriptPublicKey: k.payToAddressScript(new k.Address(i === 0 ? alice.address : bob.address)),
          blockDaaScore: 0n,
          isCoinbase: false
        }
      })),
      outputs: extracted.transaction.outputs.map((o: any) => ({
        value: BigInt(o.value),
        scriptPublicKey: new k.ScriptPublicKey(o.scriptPublicKey.version, o.scriptPublicKey.script)
      })),
      lockTime: BigInt(extracted.transaction.lockTime),
      subnetworkId: extracted.transaction.subnetworkId,
      gas: 0n,
      payload: extracted.transaction.payload
    });
    expect(() => k.signTransaction(wasmTx, [], true)).not.toThrow();

    // Ensure dist bundle has zero Node builtins if already built
    const builtApp = path.join(labDir, "dist", "android-assets", "www", "app.js");
    if (fs.existsSync(builtApp)) {
      const code = fs.readFileSync(builtApp, "utf8");
      expect(code).not.toMatch(/\bfrom\s+["']node:|createRequire\(/);
    }
  });
});
