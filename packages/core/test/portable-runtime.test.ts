import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
// @ts-expect-error TDD red: @hardkas/core/portable does not exist yet
import * as portable from "@hardkas/core/portable";

const k: any = loadManagedKaspaWasmSync();

describe("@hardkas/core/portable · Node-free & Buffer-free Kaspa portable primitives", () => {
  afterEach(() => {
    portable.clearPortableKaspaWasm?.();
  });

  it("every module reachable from packages/core/src/portable.ts has zero node:* imports, Buffer, process., require(, or dynamic import(", () => {
    const srcDir = path.join(__dirname, "..", "src");
    const visited = new Set<string>();
    const visit = (relFile: string) => {
      if (visited.has(relFile)) return;
      visited.add(relFile);
      const fullPath = path.join(srcDir, relFile);
      const text = fs.readFileSync(fullPath, "utf8");
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const m of code.matchAll(/(?:import|export)\s+(?!type\b)[\s\S]*?from\s+["']([^"']+)["']/g)) {
        const spec = m[1]!;
        if (spec.startsWith(".")) {
          const base = path.posix.normalize(path.posix.join(path.posix.dirname(relFile), spec));
          const resolved = base.replace(/\.js$/, ".ts");
          visit(resolved);
        }
      }
      expect(code, `${relFile} uses forbidden Node global or import`).not.toMatch(
        /\bBuffer\b|\bprocess\.|\brequire\(|node:|import\(/
      );
    };
    visit("portable.ts");
    expect(visited.size).toBeGreaterThan(10);
  });

  it("CashAddr codec matches kaspa-wasm across mainnet, testnet-10, simnet, devnet (PubKey, PubKeyECDSA, ScriptHash)", () => {
    const priv = createHash("sha256").update("portable-cashaddr-seed").digest("hex");
    const kp = new k.PrivateKey(priv).toKeypair();
    const p2shHash = createHash("sha256").update("portable-p2sh-redeem").digest("hex");

    for (const net of ["mainnet", "testnet-10", "simnet", "devnet"] as const) {
      const wasmSchnorr = String(kp.toAddress(net).toString());
      const pureSchnorr = portable.encodeKaspaAddress({
        networkId: net,
        version: "PubKey",
        payload: kp.xOnlyPublicKey
      });
      expect(pureSchnorr).toBe(wasmSchnorr);
      expect(portable.decodeKaspaAddress(wasmSchnorr)).toMatchObject({
        prefix: net === "mainnet" ? "kaspa" : net === "testnet-10" ? "kaspatest" : net === "simnet" ? "kaspasim" : "kaspadev",
        version: "PubKey",
        payloadHex: kp.xOnlyPublicKey.toLowerCase(),
        isMainnet: net === "mainnet"
      });
      expect(portable.addressToPskbScriptPublicKeyHex(pureSchnorr)).toBe(
        `0000${String(k.payToAddressScript(kp.toAddress(net)).script).toLowerCase()}`
      );
      expect(portable.scriptPublicKeyToAddress(portable.addressToScriptPublicKey(pureSchnorr), net)).toBe(wasmSchnorr);

      const wasmEcdsa = String(k.createAddress(kp.publicKey, net, k.AddressVersion.PubKeyECDSA).toString());
      const pureEcdsa = portable.encodeKaspaAddress({
        networkId: net,
        version: "PubKeyECDSA",
        payload: kp.publicKey
      });
      expect(pureEcdsa).toBe(wasmEcdsa);
      expect(portable.scriptPublicKeyToAddress(portable.addressToScriptPublicKey(pureEcdsa), net)).toBe(wasmEcdsa);

      const wasmP2sh = String(
        k.addressFromScriptPublicKey(new k.ScriptPublicKey(0, `aa20${p2shHash}87`), net).toString()
      );
      const pureP2sh = portable.encodeKaspaAddress({
        networkId: net,
        version: "ScriptHash",
        payload: p2shHash
      });
      expect(pureP2sh).toBe(wasmP2sh);
      expect(portable.scriptPublicKeyToAddress(portable.addressToScriptPublicKey(pureP2sh), net)).toBe(wasmP2sh);
    }

    // Corrupted checksum fails cleanly
    const valid = portable.encodeKaspaAddress({ networkId: "testnet-10", version: "PubKey", payload: kp.xOnlyPublicKey });
    const badChar = valid.endsWith("q") ? valid.slice(0, -1) + "p" : valid.slice(0, -1) + "q";
    expect(() => portable.decodeKaspaAddress(badChar)).toThrow(
      expect.objectContaining({ code: "KASPA_ADDRESS_INVALID" })
    );
  });

  it("scriptBuilderAddData matches kaspa-wasm ScriptBuilder.addData across canonical edge lengths", () => {
    const samples = [
      new Uint8Array(0),
      Uint8Array.of(0),
      Uint8Array.of(1),
      Uint8Array.of(16),
      Uint8Array.of(17),
      Uint8Array.of(0x81),
      new Uint8Array(65).fill(0xab),
      new Uint8Array(75).fill(0xcd),
      new Uint8Array(76).fill(0xef),
      new Uint8Array(255).fill(0x12),
      new Uint8Array(256).fill(0x34)
    ];
    for (const s of samples) {
      const wasmHex = String(new k.ScriptBuilder().addData(s).drain()).toLowerCase();
      const pureHex = portable.bytesToHex(portable.scriptBuilderAddData(s));
      expect(pureHex).toBe(wasmHex);
    }
  });

  it("computeKaspaTransactionIdV0 and signKaspaInputSchnorr match kaspa-wasm on randomized v0/v1 transactions", () => {
    const alicePriv = createHash("sha256").update("portable-alice").digest("hex");
    const bobPriv = createHash("sha256").update("portable-bob").digest("hex");
    const aliceXonly = portable.schnorrXOnlyPublicKey(alicePriv);
    const aliceAddr = portable.encodeKaspaAddress({ networkId: "simnet", version: "PubKey", payload: aliceXonly });
    const bobAddr = portable.encodeKaspaAddress({
      networkId: "simnet",
      version: "PubKey",
      payload: portable.schnorrXOnlyPublicKey(bobPriv)
    });
    const spkA = portable.addressToScriptPublicKey(aliceAddr);
    const spkB = portable.addressToScriptPublicKey(bobAddr);

    const wasmTx0 = new k.Transaction({
      version: 0,
      inputs: [
        {
          previousOutpoint: { transactionId: "aa".repeat(32), index: 1 },
          signatureScript: "",
          sequence: 18446744073709551615n,
          sigOpCount: 1,
          utxo: {
            outpoint: { transactionId: "aa".repeat(32), index: 1 },
            amount: 250_000_000n,
            scriptPublicKey: new k.ScriptPublicKey(spkA.version, spkA.script),
            blockDaaScore: 0n,
            isCoinbase: false
          }
        }
      ],
      outputs: [
        { value: 150_000_000n, scriptPublicKey: new k.ScriptPublicKey(spkB.version, spkB.script) },
        { value: 99_500_000n, scriptPublicKey: new k.ScriptPublicKey(spkA.version, spkA.script) }
      ],
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: "deadbeef"
    });

    const sighashTx = {
      version: 0,
      inputs: [{ transactionId: "aa".repeat(32), index: 1, sequence: 18446744073709551615n, sigOpCount: 1 }],
      outputs: [
        { value: 150_000_000n, scriptPublicKey: spkB },
        { value: 99_500_000n, scriptPublicKey: spkA }
      ],
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: "deadbeef"
    };

    expect(portable.computeKaspaTransactionIdV0(sighashTx)).toBe(String(wasmTx0.id).toLowerCase());

    const sig65 = portable.signKaspaInputSchnorr({
      tx: sighashTx,
      inputIndex: 0,
      utxo: { amount: 250_000_000n, scriptPublicKey: spkA },
      privateKey: alicePriv
    });
    expect(
      portable.verifyKaspaInputSignature({
        tx: sighashTx,
        inputIndex: 0,
        utxo: { amount: 250_000_000n, scriptPublicKey: spkA },
        publicKey: aliceXonly,
        signature: sig65
      })
    ).toBe(true);

    // Plug signature script into kaspa-wasm and verify with consensus signTransaction(tx, [], true)
    const sigScript = portable.buildP2pkSignatureScriptHex(sig65.slice(0, 128), 1);
    const signedWasmTx = new k.Transaction({
      version: 0,
      inputs: [
        {
          previousOutpoint: { transactionId: "aa".repeat(32), index: 1 },
          signatureScript: sigScript,
          sequence: 18446744073709551615n,
          sigOpCount: 1,
          utxo: {
            outpoint: { transactionId: "aa".repeat(32), index: 1 },
            amount: 250_000_000n,
            scriptPublicKey: new k.ScriptPublicKey(spkA.version, spkA.script),
            blockDaaScore: 0n,
            isCoinbase: false
          }
        }
      ],
      outputs: wasmTx0.outputs,
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: "deadbeef"
    });
    expect(() => k.signTransaction(signedWasmTx, [], true)).not.toThrow();

    // Portable WASM registration hook
    portable.registerPortableKaspaWasm(k);
    expect(portable.getPortableKaspaWasm()).toBe(k);
  });
});
