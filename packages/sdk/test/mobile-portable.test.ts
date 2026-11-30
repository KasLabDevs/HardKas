import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { pskt } from "@hardkas/sdk";
import { startFakeNode, type FakeNode } from "../../cli/test/helpers/int9-a-fake-node.js";
import * as mobile from "@hardkas/sdk/mobile";

const k: any = loadManagedKaspaWasmSync();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const ALICE_KEY = sha("mobile-alice-key");
const BOB_KEY = sha("mobile-bob-key");
const EVE_KEY = sha("mobile-eve-key");

const OUTPOINT_0 = sha("mobile-outpoint-0");
const OUTPOINT_1 = sha("mobile-outpoint-1");

async function codeOf(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (e: any) {
    return e?.code ?? String(e?.message ?? e).split(":")[0];
  }
}

describe("@hardkas/sdk/mobile · portable React Native / Expo / WebView runtime", () => {
  let simnetNode: FakeNode;
  let mainnetLyingNode: FakeNode;
  let unsyncedNode: FakeNode;

  beforeAll(async () => {
    const aliceAddr = new k.PrivateKey(ALICE_KEY).toKeypair().toAddress("simnet").toString();
    const bobAddr = new k.PrivateKey(BOB_KEY).toKeypair().toAddress("simnet").toString();

    simnetNode = await startFakeNode("mobile-simnet", {
      network: "simnet",
      isSynced: true,
      utxos: [
        { address: aliceAddr, transactionId: OUTPOINT_0, index: 0, amount: "200000000", blockDaaScore: "10" },
        { address: bobAddr, transactionId: OUTPOINT_1, index: 1, amount: "150000000", blockDaaScore: "10" }
      ]
    });
    mainnetLyingNode = await startFakeNode("mobile-lying-mainnet", {
      network: "mainnet",
      isSynced: true
    });
    unsyncedNode = await startFakeNode("mobile-unsynced", {
      network: "testnet-10",
      isSynced: false
    });
  });

  afterAll(async () => {
    await simnetNode?.close();
    await mainnetLyingNode?.close();
    await unsyncedNode?.close();
  });

  it("every module reachable from packages/sdk/src/mobile.ts is Node-free and Buffer-free", () => {
    const sdkSrcDir = path.join(__dirname, "..", "src");
    const coreSrcDir = path.join(__dirname, "..", "..", "core", "src");
    const visited = new Set<string>();

    const scanFile = (absFile: string, pkgSrcRoot: string) => {
      if (visited.has(absFile)) return;
      visited.add(absFile);
      const text = fs.readFileSync(absFile, "utf8");
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const m of code.matchAll(/(?:import|export)\s+(?!type\b)[\s\S]*?from\s+["']([^"']+)["']/g)) {
        const spec = m[1]!;
        if (spec === "@hardkas/core/portable") {
          scanFile(path.join(coreSrcDir, "portable.ts"), coreSrcDir);
        } else if (spec.startsWith(".")) {
          const nextAbs = path.resolve(path.dirname(absFile), spec).replace(/\.js$/, ".ts");
          scanFile(nextAbs, pkgSrcRoot);
        } else {
          // Must never pull @hardkas/core root (Node), @hardkas/tx-builder, @hardkas/kaspa-rpc, ws, node:*, etc.
          expect(spec, `${absFile} must only import portable packages`).toMatch(/^@(?:noble\/|hardkas\/core\/portable$)/);
        }
      }
      expect(code, `${absFile} uses forbidden Node module or global`).not.toMatch(
        /\bBuffer\b|\bprocess\.|\brequire\(|["']node:|import\(/
      );
    };

    scanFile(path.join(sdkSrcDir, "mobile.ts"), sdkSrcDir);
    expect(visited.size).toBeGreaterThan(10);

    // Also verify the compiled ESM bundle dist/mobile.js pulls zero node:* builtins or Buffer globals.
    const distMobile = fs.readFileSync(path.join(__dirname, "..", "dist", "mobile.js"), "utf8");
    expect(distMobile).not.toMatch(/\bnode:[a-z0-9_-]+|createRequire\(|from\s+["']ws["']/);
  });

  it("mobile keypair, CashAddr derivation, Kaspa URIs, and QR session encoding work pure-JS", () => {
    const generatedPriv = mobile.generateMobilePrivateKey();
    expect(generatedPriv).toMatch(/^[0-9a-f]{64}$/);

    const aliceSchnorr = mobile.createMobileAccount({ privateKeyHex: ALICE_KEY, networkId: "testnet-10" });
    expect(aliceSchnorr.address).toBe(String(new k.PrivateKey(ALICE_KEY).toKeypair().toAddress("testnet-10").toString()));
    expect(aliceSchnorr.scheme).toBe("schnorr");

    const aliceEcdsa = mobile.createMobileAccount({
      privateKeyHex: ALICE_KEY,
      networkId: "simnet",
      scheme: "ecdsa"
    });
    const parsedWasmEcdsa = new k.Address(aliceEcdsa.address);
    expect(parsedWasmEcdsa.version).toBe("PubKeyECDSA");
    expect(k.payToAddressScript(parsedWasmEcdsa).script).toBe(aliceEcdsa.scriptPublicKey.script);

    const uri = mobile.buildKaspaUri({
      address: aliceSchnorr.address,
      amountSompi: 125_000_000n,
      label: "Mobile Shop",
      message: "Order #42"
    });
    expect(uri).toContain("amount=1.25");
    expect(mobile.parseKaspaUri(uri)).toMatchObject({
      address: aliceSchnorr.address,
      networkId: "testnet-10",
      amountSompi: 125_000_000n,
      label: "Mobile Shop",
      message: "Order #42"
    });
  });

  it("planSimpleMobilePayment + signMobileTransaction builds consensus-valid v0 Schnorr & ECDSA transactions without WASM", () => {
    const alice = mobile.createMobileAccount({ privateKeyHex: ALICE_KEY, networkId: "simnet" });
    const bob = mobile.createMobileAccount({ privateKeyHex: BOB_KEY, networkId: "simnet" });

    // Covenant UTXOs must never be spent in a payment plan!
    const plan = mobile.planSimpleMobilePayment({
      networkId: "simnet",
      fromAddress: alice.address,
      toAddress: bob.address,
      amountSompi: 120_000_000n,
      feeSompi: 50_000n,
      utxos: [
        {
          outpoint: { transactionId: OUTPOINT_1, index: 0 },
          amountSompi: 500_000_000n,
          covenantId: "cd".repeat(32)
        },
        {
          outpoint: { transactionId: OUTPOINT_0, index: 0 },
          amountSompi: 200_000_000n
        }
      ]
    });

    expect(plan.inputs).toHaveLength(1);
    expect(plan.inputs[0]!.outpoint.transactionId).toBe(OUTPOINT_0);
    expect(plan.outputs.find((o: any) => o.address === bob.address)?.amountSompi).toBe("120000000");
    expect(plan.change?.amountSompi).toBe("79950000");

    // Default KIP-9 fee estimator when feeSompi is omitted must clear rusty-kaspad 100-sompi/gram floor
    const autoFeePlan = mobile.planSimpleMobilePayment({
      networkId: "simnet",
      fromAddress: alice.address,
      toAddress: bob.address,
      amountSompi: 25_000_000n,
      utxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }]
    });
    expect(BigInt(autoFeePlan.feeSompi)).toBeGreaterThanOrEqual(250_000n);

    const signed = mobile.signMobileTransaction({
      plan,
      privateKeyHex: ALICE_KEY,
      scheme: "schnorr"
    });
    expect(signed.transactionId).toMatch(/^[0-9a-f]{64}$/);

    // Verify with kaspa-wasm consensus verifier!
    const wasmTx = new k.Transaction({
      version: signed.transaction.version,
      inputs: signed.transaction.inputs.map((inp: any) => ({
        previousOutpoint: inp.previousOutpoint,
        signatureScript: inp.signatureScript,
        sequence: BigInt(inp.sequence),
        sigOpCount: inp.sigOpCount,
        utxo: {
          outpoint: inp.previousOutpoint,
          amount: 200_000_000n,
          scriptPublicKey: k.payToAddressScript(new k.Address(alice.address)),
          blockDaaScore: 0n,
          isCoinbase: false
        }
      })),
      outputs: signed.transaction.outputs.map((o: any) => ({
        value: BigInt(o.value),
        scriptPublicKey: new k.ScriptPublicKey(o.scriptPublicKey.version, o.scriptPublicKey.script)
      })),
      lockTime: BigInt(signed.transaction.lockTime),
      subnetworkId: signed.transaction.subnetworkId,
      gas: 0n,
      payload: signed.transaction.payload
    });
    expect(String(wasmTx.id)).toBe(signed.transactionId);
    expect(() => k.signTransaction(wasmTx, [], true)).not.toThrow();

    // Mainnet signing must fail closed
    expect(() =>
      mobile.signMobileTransaction({
        plan: { ...plan, networkId: "mainnet" },
        privateKeyHex: ALICE_KEY,
        scheme: "schnorr"
      })
    ).toThrow(expect.objectContaining({ code: "MAINNET_SIGNING_DISABLED" }));

    // ECDSA P2PK pure-JS signing + txId parity
    const aliceEcdsa = mobile.createMobileAccount({ privateKeyHex: ALICE_KEY, networkId: "simnet", scheme: "ecdsa" });
    const ecdsaPlan = mobile.planSimpleMobilePayment({
      networkId: "simnet",
      fromAddress: aliceEcdsa.address,
      toAddress: bob.address,
      amountSompi: 50_000_000n,
      feeSompi: 20_000n,
      utxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 100_000_000n }]
    });
    const signedEcdsa = mobile.signMobileTransaction({
      plan: ecdsaPlan,
      privateKeyHex: ALICE_KEY,
      scheme: "ecdsa"
    });
    expect(signedEcdsa.transaction.inputs[0]!.signatureScript).toMatch(/^41[0-9a-f]{128}01$/);
    const sig65Hex = signedEcdsa.transaction.inputs[0]!.signatureScript.slice(2);
    expect(
      mobile.verifyKaspaInputSignatureEcdsa({
        tx: {
          version: 0,
          inputs: [{ transactionId: OUTPOINT_0, index: 0, sequence: 0n, sigOpCount: 1 }],
          outputs: signedEcdsa.transaction.outputs.map((o: any) => ({
            value: BigInt(o.value),
            scriptPublicKey: o.scriptPublicKey
          })),
          lockTime: 0n,
          subnetworkId: "00".repeat(20),
          gas: 0n,
          payload: ""
        },
        inputIndex: 0,
        utxo: { amount: 100_000_000n, scriptPublicKey: aliceEcdsa.scriptPublicKey },
        publicKey: aliceEcdsa.compressedPublicKeyHex,
        signature: sig65Hex
      })
    ).toBe(true);
  });

  it("MobileKaspaRpcClient connects over W3C WebSocket, refuses mainnet/lying nodes, and checks isSynced on submit", async () => {
    const rpc = new mobile.MobileKaspaRpcClient(simnetNode.url, {
      expectedNetworkId: "simnet",
      WebSocketImpl: WebSocket as any
    });
    await rpc.connect();
    const dag = await rpc.getBlockDagInfo();
    expect(dag.network).toBe("simnet");

    const aliceAddr = new k.PrivateKey(ALICE_KEY).toKeypair().toAddress("simnet").toString();
    const utxos = await rpc.getUtxosByAddress(aliceAddr);
    expect(utxos).toHaveLength(1);
    expect(utxos[0]!.outpoint.transactionId).toBe(OUTPOINT_0);
    await rpc.close();

    // Direct mainnet refusal before socket opens
    const mainRpc = new mobile.MobileKaspaRpcClient(simnetNode.url, {
      expectedNetworkId: "mainnet",
      WebSocketImpl: WebSocket as any
    });
    expect(await codeOf(() => mainRpc.connect())).toBe("MAINNET_CONNECTION_DISABLED");

    // Node lying that it is mainnet -> rejected and disconnected immediately
    const lyingRpc = new mobile.MobileKaspaRpcClient(mainnetLyingNode.url, {
      expectedNetworkId: "simnet",
      WebSocketImpl: WebSocket as any
    });
    expect(await codeOf(() => lyingRpc.connect())).toBe("MAINNET_CONNECTION_DISABLED");
    await lyingRpc.close();

    // Unsynced node refuses submitTransaction
    const unsyncedRpc = new mobile.MobileKaspaRpcClient(unsyncedNode.url, {
      expectedNetworkId: "testnet-10",
      WebSocketImpl: WebSocket as any
    });
    await unsyncedRpc.connect();
    expect(
      await codeOf(() =>
        unsyncedRpc.submitTransaction({ version: 0, inputs: [], outputs: [], lockTime: "0", subnetworkId: "00".repeat(20), gas: "0", payload: "" })
      )
    ).toBe("NODE_NOT_SYNCED");
    await unsyncedRpc.close();
  });

  it("Backend <-> Mobile PSKT lifecycle: Backend creates session -> Mobile verifies UTXOs via MobileKaspaRpcClient & signs pure-JS -> Backend merges/finalizes/extracts", async () => {
    const aliceAddr = new k.PrivateKey(ALICE_KEY).toKeypair().toAddress("simnet").toString();
    const bobAddr = new k.PrivateKey(BOB_KEY).toKeypair().toAddress("simnet").toString();

    const plan = {
      planId: "plan-backend-mobile-pskt",
      networkId: "simnet",
      from: { address: aliceAddr, input: "alice" },
      to: { address: bobAddr, input: "bob" },
      amountSompi: "250000000",
      estimatedFeeSompi: "500000",
      estimatedMass: "2000",
      inputs: [
        { outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: "200000000", address: aliceAddr },
        { outpoint: { transactionId: OUTPOINT_1, index: 1 }, amountSompi: "150000000", address: bobAddr }
      ],
      outputs: [{ address: bobAddr, amountSompi: "250000000" }],
      change: { address: aliceAddr, amountSompi: "99500000" }
    };

    // 1. Backend creates session with Node WASM adapter and encodes for mobile QR / HTTP transport
    const backendSession = await pskt.createSession(plan, "kaspa-wasm-local");
    const qrPayload = mobile.encodeMobileSessionQr(backendSession);
    const receivedOnMobile = mobile.decodeMobileSessionQr(qrPayload);

    // 2. Mobile inspects exact outputs & totals safely BEFORE prompting user to sign!
    const preview = mobile.inspectPortablePsktSession(receivedOnMobile);
    expect(preview.inputs).toHaveLength(2);
    expect(preview.outputs).toHaveLength(2);
    expect(preview.totalInputSompi).toBe("350000000");
    expect(preview.totalOutputSompi).toBe("349500000");
    expect(preview.feeSompi).toBe("500000");

    // 3. Mobile checks UTXOs directly via MobileKaspaRpcClient over W3C WebSocket & signs input 0 using PortablePsktAdapter (NO WASM)
    const rpc = new mobile.MobileKaspaRpcClient(simnetNode.url, {
      expectedNetworkId: "simnet",
      WebSocketImpl: WebSocket as any
    });
    await rpc.connect();
    try {
      const mobileSignedAlice = await mobile.signPortablePsktSession(
        receivedOnMobile,
        {
          participantId: "mobile-alice",
          keyMaterial: Uint8Array.from(Buffer.from(ALICE_KEY, "hex")),
          inputIndexes: [0]
        },
        { networkId: "simnet", node: rpc }
      );
      expect(mobileSignedAlice.revision).toBe(1);
      expect(mobileSignedAlice.attestations[0]?.adapter).toBe("portable-js");
      expect(mobileSignedAlice.runtimeBinding.adapterId).toBe("portable-js");

      // Wrong key on mobile fails closed with PRIVATE_KEY_DOES_NOT_CONTROL_INPUT
      expect(
        await codeOf(() =>
          mobile.signPortablePsktSession(
            receivedOnMobile,
            {
              participantId: "eve",
              keyMaterial: Uint8Array.from(Buffer.from(EVE_KEY, "hex")),
              inputIndexes: [0]
            },
            { networkId: "simnet", node: rpc }
          )
        )
      ).toBe("PRIVATE_KEY_DOES_NOT_CONTROL_INPUT");

      // 4. Bob co-signs input 1 on backend -> merge -> finalize -> extract
      const bobSigned = await pskt.signSession(
        backendSession,
        {
          participantId: "bob",
          keyMaterial: Uint8Array.from(Buffer.from(BOB_KEY, "hex")),
          inputIndexes: [1]
        },
        { networkId: "simnet", node: rpc }
      );
      const merged = await pskt.mergeSessions([mobileSignedAlice, bobSigned]);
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
            amount: i === 0 ? 200_000_000n : 150_000_000n,
            scriptPublicKey: k.payToAddressScript(new k.Address(i === 0 ? aliceAddr : bobAddr)),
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
    } finally {
      await rpc.close();
    }
  });
});
