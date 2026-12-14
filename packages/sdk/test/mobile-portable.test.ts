import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { DEFAULT_MAX_FEE_SOMPI } from "@hardkas/tx-builder";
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

function codeOfSync(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (e: any) {
    return e?.code ?? String(e?.message ?? e).split(":")[0];
  }
}

/** What a scripted node answers to submitTransaction. */
type SubmitAnswer =
  | { readonly kind: "txid"; readonly txId: string }
  | { readonly kind: "none" }
  | { readonly kind: "silence" }
  | { readonly kind: "error"; readonly message: string };

interface ScriptedNode {
  readonly url: string;
  /** submitTransaction requests received. */
  submits: number;
  close(): Promise<void>;
}

/**
 * TX-10: a loopback node whose getServerInfo and submitTransaction answers are scripted. `serverInfoAtSubmit` is what it
 * answers from the second getServerInfo on (the one the client reads right before a broadcast).
 */
async function startScriptedNode(opts: {
  readonly serverInfo: Record<string, unknown>;
  readonly serverInfoAtSubmit?: Record<string, unknown>;
  readonly submit?: () => SubmitAnswer;
}): Promise<ScriptedNode> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.on("listening", () => r()));
  let infoCalls = 0;
  const node: ScriptedNode = {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    submits: 0,
    close: () =>
      new Promise<void>((r) => {
        for (const c of server.clients) c.terminate();
        server.close(() => r());
      })
  };
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const msg = JSON.parse(String(data));
      const reply = (params: unknown) => socket.send(JSON.stringify({ id: msg.id, method: msg.method, params }));
      const fail = (message: string) => socket.send(JSON.stringify({ id: msg.id, error: { code: 0, message } }));
      if (msg.method === "getServerInfo") {
        infoCalls++;
        return reply(infoCalls > 1 && opts.serverInfoAtSubmit ? opts.serverInfoAtSubmit : opts.serverInfo);
      }
      if (msg.method === "submitTransaction") {
        node.submits++;
        const answer = opts.submit ? opts.submit() : ({ kind: "none" } as const);
        if (answer.kind === "silence") return;
        if (answer.kind === "error") return fail(answer.message);
        return reply(answer.kind === "txid" ? { transactionId: answer.txId } : {});
      }
      return fail(`scripted node does not implement ${msg.method}`);
    });
  });
  return node;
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
      // MA-01: the caller's own network and what its node lists at the signing address
      networkId: "simnet",
      nodeUtxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }],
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
      networkId: "simnet",
      nodeUtxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 100_000_000n }],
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

    // Remote plaintext mainnet ws:// refused pre-connect by MB-06
    const insecureMainRpc = new mobile.MobileKaspaRpcClient("ws://mainnet.example:16110", {
      expectedNetworkId: "mainnet",
      WebSocketImpl: WebSocket as any
    });
    expect(await codeOf(() => insecureMainRpc.connect())).toBe("INSECURE_TRANSPORT_FORBIDDEN");

    // Loopback node serving simnet when mainnet was expected -> rejected as NODE_NETWORK_MISMATCH
    const mainRpc = new mobile.MobileKaspaRpcClient(simnetNode.url, {
      expectedNetworkId: "mainnet",
      WebSocketImpl: WebSocket as any
    });
    expect(await codeOf(() => mainRpc.connect())).toBe("NODE_NETWORK_MISMATCH");

    // Node serving mainnet when simnet was expected -> rejected and disconnected immediately
    const lyingRpc = new mobile.MobileKaspaRpcClient(mainnetLyingNode.url, {
      expectedNetworkId: "simnet",
      WebSocketImpl: WebSocket as any
    });
    expect(await codeOf(() => lyingRpc.connect())).toBe("NODE_NETWORK_MISMATCH");
    await lyingRpc.close();

    // Loopback mainnet read works in Phase 1 while broadcast remains disabled
    const mainnetReadRpc = new mobile.MobileKaspaRpcClient(mainnetLyingNode.url, {
      expectedNetworkId: "mainnet",
      WebSocketImpl: WebSocket as any
    });
    await mainnetReadRpc.connect();
    expect((await mainnetReadRpc.getBlockDagInfo()).network).toBe("mainnet");
    expect(
      await codeOf(() =>
        mainnetReadRpc.submitTransaction({ version: 0, inputs: [], outputs: [], lockTime: "0", subnetworkId: "00".repeat(20), gas: "0", payload: "" })
      )
    ).toBe("MAINNET_BROADCAST_DISABLED");
    // MAINNET-CONFIRMATION-1 (R-4): no option lifts it — the old `mainnetConfirmed: true` is not read — nothing reaches
    // the node, and the client opened for mainnet keeps reading after the refusal
    expect(
      await codeOf(() =>
        mainnetReadRpc.submitTransaction(
          { version: 0, inputs: [], outputs: [], lockTime: "0", subnetworkId: "00".repeat(20), gas: "0", payload: "" },
          { mainnetConfirmed: true } as any
        )
      )
    ).toBe("MAINNET_BROADCAST_DISABLED");
    expect(mainnetLyingNode.methods.filter((m) => /^submitTransaction/.test(m))).toEqual([]);
    expect((await mainnetReadRpc.getBlockDagInfo()).network).toBe("mainnet");
    await mainnetReadRpc.close();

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

// -----------------------------------------------------------------------------
// FORENSIC 2026-11-27 · TX-09: the mobile signer signed any plan object (no value conservation, no fee limit, any
// sighash type). It now signs only what the plan shows, with the main path's codes, and SIGHASH_ALL only.
// -----------------------------------------------------------------------------
describe("FORENSIC TX-09 · signMobileTransaction signs only what the plan shows", () => {
  const account = (key: string) => mobile.createMobileAccount({ privateKeyHex: key, networkId: "simnet" });
  const plan = (extra: Record<string, unknown> = {}): any =>
    mobile.planSimpleMobilePayment({
      networkId: "simnet",
      fromAddress: account(ALICE_KEY).address,
      toAddress: account(BOB_KEY).address,
      amountSompi: 120_000_000n,
      feeSompi: 50_000n,
      utxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }],
      ...extra
    });
  // MA-01: the caller's own network and what its node lists at the signing address (the plan's one input)
  const NODE = [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }];
  const signCode = (p: any, extra: Record<string, unknown> = {}) =>
    codeOfSync(() =>
      mobile.signMobileTransaction({ plan: p, networkId: "simnet", nodeUtxos: NODE, privateKeyHex: ALICE_KEY, scheme: "schnorr", ...extra })
    );

  it("M9-1 the default fee limit is the main path's (DEFAULT_MAX_FEE_SOMPI of @hardkas/tx-builder, 0.1 KAS)", () => {
    expect(mobile.MOBILE_DEFAULT_MAX_FEE_SOMPI).toBe(DEFAULT_MAX_FEE_SOMPI);
  });

  it("M9-2 control: a plan as the planner made it is signed, also with SIGHASH_ALL given explicitly", () => {
    expect(signCode(plan())).toBeUndefined();
    expect(signCode(plan(), { hashType: 1 })).toBeUndefined();
  });

  it("M9-3 every sighash type but SIGHASH_ALL is refused: NONE, SINGLE, ALL|ANYONECANPAY", () => {
    for (const hashType of [2, 3, 0x81]) expect(signCode(plan(), { hashType })).toBe("MOBILE_SIGHASH_TYPE_UNSUPPORTED");
  });

  it("M9-4 value conservation: inputs that pay more than the outputs plus the stated fee are refused", () => {
    const p = plan();
    expect(signCode({ ...p, change: { ...p.change, amountSompi: String(BigInt(p.change.amountSompi) - 5_000_000n) } })).toBe(
      "TX_VALUE_NOT_CONSERVED"
    );
  });

  it("M9-5 the fee limit: above 0.1 KAS only with an explicit maxFeeSompi, at plan and at sign; a plan lowers the signer's limit, never raises it", () => {
    expect(codeOfSync(() => plan({ feeSompi: 20_000_000n }))).toBe("FEE_EXCEEDS_MAX");
    const allowed = plan({ feeSompi: 20_000_000n, maxFeeSompi: 30_000_000n });
    expect(allowed.maxFeeSompi).toBe("30000000");
    expect(signCode(allowed)).toBe("FEE_EXCEEDS_MAX");
    expect(signCode(allowed, { maxFeeSompi: 30_000_000n })).toBeUndefined();
    expect(signCode({ ...plan(), maxFeeSompi: "10000" })).toBe("FEE_EXCEEDS_MAX");
  });

  it("M9-6 what the plan shows is what is signed: a script that does not pay its address, a header naming another recipient or amount, a second payment", () => {
    const p = plan();
    const eve = account(EVE_KEY);
    expect(signCode({ ...p, outputs: [{ ...p.outputs[0], scriptPublicKey: eve.scriptPublicKey }] })).toBe("MOBILE_OUTPUT_SCRIPT_MISMATCH");
    expect(signCode({ ...p, outputs: [{ ...p.outputs[0], address: eve.address, scriptPublicKey: eve.scriptPublicKey }] })).toBe(
      "TX_PLAN_HEADER_MISMATCH"
    );
    expect(signCode({ ...p, amountSompi: "1" })).toBe("TX_PLAN_HEADER_MISMATCH");
    // a second payment taken out of the change: value conserved, header intact, still refused
    const second = { address: eve.address, amountSompi: "5000000", scriptPublicKey: eve.scriptPublicKey };
    expect(
      signCode({
        ...p,
        outputs: [p.outputs[0], second],
        change: { ...p.change, amountSompi: String(BigInt(p.change.amountSompi) - 5_000_000n) }
      })
    ).toBe("MOBILE_PLAN_OUTPUTS_UNSUPPORTED");
  });

  it("M9-7 the change goes back to the key that signs, or to the address the caller says it expects", () => {
    const p = plan();
    const eve = account(EVE_KEY);
    const redirected = { ...p, change: { ...p.change, address: eve.address, scriptPublicKey: eve.scriptPublicKey } };
    expect(signCode(redirected)).toBe("TX_CHANGE_NOT_PAYER");
    expect(signCode(redirected, { expectedChangeAddress: eve.address })).toBeUndefined();
  });

  it("M9-8 every amount is plain decimal sompi", () => {
    const p = plan();
    expect(signCode({ ...p, feeSompi: "0x10" })).toBe("TX_PLAN_AMOUNT_INVALID");
    expect(signCode({ ...p, inputs: [{ ...p.inputs[0], amountSompi: "2e8" }] })).toBe("TX_PLAN_AMOUNT_INVALID");
  });
});

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT MA-01 (2026-12-02): the mobile signer took the plan's network label as the truth. A key is the same
// key on every network (coin type 111111), so a plan labelled testnet whose input is a mainnet UTXO of the same key was
// signed, and that signature was valid on mainnet. The caller now states its own network and passes what its own node
// lists at the signing address; every input must be there (the A1 contract of the PSKT signer).
// -----------------------------------------------------------------------------
describe("MAINNET-PATH MA-01 · signMobileTransaction signs only inputs the caller's own node lists", () => {
  const account = (key: string, networkId = "simnet") => mobile.createMobileAccount({ privateKeyHex: key, networkId });
  const NODE = [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }];
  const plan = (networkId = "simnet"): any =>
    mobile.planSimpleMobilePayment({
      networkId,
      fromAddress: account(ALICE_KEY, networkId).address,
      toAddress: account(BOB_KEY, networkId).address,
      amountSompi: 120_000_000n,
      feeSompi: 50_000n,
      utxos: NODE
    });
  const signCode = (extra: Record<string, unknown>, p: any = plan()) =>
    codeOfSync(() => mobile.signMobileTransaction({ plan: p, privateKeyHex: ALICE_KEY, scheme: "schnorr", ...extra }));

  it("MA01-1 control: the caller's network and its node's list sign; the node's RPC shape (utxoEntry, script string, upper-case id) too", () => {
    expect(signCode({ networkId: "simnet", nodeUtxos: NODE })).toBeUndefined();
    const spk = account(ALICE_KEY).scriptPublicKey as any;
    const rpcShape = [
      {
        outpoint: { transactionId: OUTPOINT_0.toUpperCase(), index: 0 },
        utxoEntry: { amount: "200000000", scriptPublicKey: `0000${spk.script}` }
      }
    ];
    expect(signCode({ networkId: " simnet ", nodeUtxos: rpcShape })).toBeUndefined();
  });

  it("MA01-2 no network of the caller's own: MOBILE_SIGNER_NETWORK_REQUIRED, before the key is read", () => {
    expect(signCode({ nodeUtxos: NODE })).toBe("MOBILE_SIGNER_NETWORK_REQUIRED");
    expect(signCode({ networkId: "  ", nodeUtxos: NODE })).toBe("MOBILE_SIGNER_NETWORK_REQUIRED");
    expect(codeOfSync(() => mobile.signMobileTransaction({ plan: plan(), privateKeyHex: "zz", nodeUtxos: NODE } as any))).toBe(
      "MOBILE_SIGNER_NETWORK_REQUIRED"
    );
  });

  it("MA01-3 a plan for another network than the caller's: MOBILE_NETWORK_MISMATCH; mainnet on either side: MAINNET_SIGNING_DISABLED", () => {
    expect(signCode({ networkId: "testnet-10", nodeUtxos: NODE })).toBe("MOBILE_NETWORK_MISMATCH");
    expect(signCode({ networkId: "mainnet", nodeUtxos: NODE })).toBe("MAINNET_SIGNING_DISABLED");
    expect(signCode({ networkId: "simnet", nodeUtxos: NODE }, { ...plan(), networkId: "mainnet" })).toBe("MAINNET_SIGNING_DISABLED");
  });

  it("MA01-4 no list from the caller's node: MOBILE_INPUTS_UNVERIFIED (fail closed)", () => {
    expect(signCode({ networkId: "simnet" })).toBe("MOBILE_INPUTS_UNVERIFIED");
    expect(signCode({ networkId: "simnet", nodeUtxos: { entries: NODE } })).toBe("MOBILE_INPUTS_UNVERIFIED");
  });

  it("MA01-5 the attack: a testnet plan whose input the caller's testnet node does not list (a mainnet UTXO of the same key) is refused", () => {
    const tn = plan("testnet-10");
    const otherOutputs = [{ outpoint: { transactionId: OUTPOINT_1, index: 0 }, amountSompi: 200_000_000n }];
    expect(signCode({ networkId: "testnet-10", nodeUtxos: otherOutputs }, tn)).toBe("MOBILE_INPUT_NOT_ON_NETWORK");
    expect(signCode({ networkId: "testnet-10", nodeUtxos: [] }, tn)).toBe("MOBILE_INPUT_NOT_ON_NETWORK");
    const otherIndex = [{ outpoint: { transactionId: OUTPOINT_0, index: 1 }, amountSompi: 200_000_000n }];
    expect(signCode({ networkId: "testnet-10", nodeUtxos: otherIndex }, tn)).toBe("MOBILE_INPUT_NOT_ON_NETWORK");
    // control: the same plan signs when the caller's testnet node lists its input
    expect(signCode({ networkId: "testnet-10", nodeUtxos: NODE }, tn)).toBeUndefined();
  });

  it("MA01-6 the node lists the outpoint with another amount, no amount or another script: MOBILE_INPUT_NOT_ON_NETWORK", () => {
    expect(signCode({ networkId: "simnet", nodeUtxos: [{ ...NODE[0], amountSompi: 300_000_000n }] })).toBe("MOBILE_INPUT_NOT_ON_NETWORK");
    expect(signCode({ networkId: "simnet", nodeUtxos: [{ outpoint: NODE[0]!.outpoint }] })).toBe("MOBILE_INPUT_NOT_ON_NETWORK");
    const eve = account(EVE_KEY);
    expect(signCode({ networkId: "simnet", nodeUtxos: [{ ...NODE[0], scriptPublicKey: eve.scriptPublicKey }] })).toBe(
      "MOBILE_INPUT_NOT_ON_NETWORK"
    );
  });

  it("MA01-7 the node lists the input as a covenant's UTXO: COVENANT_UTXO_NOT_PAYMENT_INPUT", () => {
    expect(signCode({ networkId: "simnet", nodeUtxos: [{ ...NODE[0], utxoEntry: { covenantId: "cd".repeat(32) } }] })).toBe(
      "COVENANT_UTXO_NOT_PAYMENT_INPUT"
    );
  });
});

// -----------------------------------------------------------------------------
// FORENSIC 2026-11-27 · TX-10: the mobile RPC client broadcast with fail-open node checks and took an answer without a
// transaction id as success. It now follows the main send path: what was not sent is SUBMIT_NOT_SENT, what may have been
// is TX_SUBMISSION_OUTCOME_UNKNOWN, the node's refusal is TX_REJECTED, and success names the transaction computed here.
// -----------------------------------------------------------------------------
describe("FORENSIC TX-10 · MobileKaspaRpcClient.submitTransaction follows the main send path's rules", () => {
  const SIMNET = { networkId: "simnet", serverVersion: "2.1.0", isSynced: true, hasUtxoIndex: true };
  const without = (o: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  const signedPayment = () => {
    const alice = mobile.createMobileAccount({ privateKeyHex: ALICE_KEY, networkId: "simnet" });
    const bob = mobile.createMobileAccount({ privateKeyHex: BOB_KEY, networkId: "simnet" });
    const p = mobile.planSimpleMobilePayment({
      networkId: "simnet",
      fromAddress: alice.address,
      toAddress: bob.address,
      amountSompi: 120_000_000n,
      feeSompi: 50_000n,
      utxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }]
    });
    return mobile.signMobileTransaction({
      plan: p,
      networkId: "simnet",
      nodeUtxos: [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 200_000_000n }],
      privateKeyHex: ALICE_KEY,
      scheme: "schnorr"
    });
  };
  async function submitOn(node: ScriptedNode, tx: any, options: Record<string, unknown> = {}, requestTimeoutMs = 5_000) {
    const rpc = new mobile.MobileKaspaRpcClient(node.url, { expectedNetworkId: "simnet", WebSocketImpl: WebSocket as any, requestTimeoutMs });
    await rpc.connect();
    try {
      return { result: await rpc.submitTransaction(tx, options as any), code: undefined as string | undefined, error: undefined as any };
    } catch (e: any) {
      return { result: undefined, code: e?.code as string | undefined, error: e };
    } finally {
      await rpc.close();
    }
  }

  it("M10-1 control: an answer naming the transaction returns its id, the one computed here (the signer's)", async () => {
    const signed = signedPayment();
    const node = await startScriptedNode({ serverInfo: SIMNET, submit: () => ({ kind: "txid", txId: signed.transactionId }) });
    try {
      const r = await submitOn(node, signed.transaction);
      expect(r.code, String(r.error?.message)).toBeUndefined();
      expect(r.result?.transactionId).toBe(signed.transactionId);
      expect(node.submits).toBe(1);
    } finally {
      await node.close();
    }
  });

  it("M10-2 a node that does not say it is synced, or says it is not: refused before anything is sent", async () => {
    for (const serverInfo of [without(SIMNET, "isSynced"), { ...SIMNET, isSynced: false }]) {
      const node = await startScriptedNode({ serverInfo });
      try {
        expect((await submitOn(node, signedPayment().transaction)).code).toBe("NODE_NOT_SYNCED");
        expect(node.submits).toBe(0);
      } finally {
        await node.close();
      }
    }
  });

  it("M10-3 a node that does not say its network is not used; one that names another network right before the send gets nothing", async () => {
    const unnamed = await startScriptedNode({ serverInfo: without(SIMNET, "networkId") });
    try {
      const rpc = new mobile.MobileKaspaRpcClient(unnamed.url, { WebSocketImpl: WebSocket as any });
      expect(await codeOf(() => rpc.connect())).toBe("NODE_NETWORK_UNKNOWN");
      await rpc.close();
    } finally {
      await unnamed.close();
    }
    const moved = await startScriptedNode({ serverInfo: SIMNET, serverInfoAtSubmit: { ...SIMNET, networkId: "testnet-10" } });
    try {
      expect((await submitOn(moved, signedPayment().transaction)).code).toBe("NODE_NETWORK_MISMATCH");
      expect(moved.submits).toBe(0);
    } finally {
      await moved.close();
    }
  });

  it("M10-4 an answer naming no transaction or another one, and no answer at all: TX_SUBMISSION_OUTCOME_UNKNOWN after one submission", async () => {
    const signed = signedPayment();
    const cases: Array<[SubmitAnswer, number]> = [
      [{ kind: "none" }, 5_000],
      [{ kind: "txid", txId: "ab".repeat(32) }, 5_000],
      [{ kind: "silence" }, 400]
    ];
    for (const [answer, timeoutMs] of cases) {
      const node = await startScriptedNode({ serverInfo: SIMNET, submit: () => answer });
      try {
        const r = await submitOn(node, signed.transaction, {}, timeoutMs);
        expect(r.code, answer.kind).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
        expect(r.error?.metadata?.transactionId).toBe(signed.transactionId);
        expect(node.submits).toBe(1);
      } finally {
        await node.close();
      }
    }
  });

  it("M10-5 the node's refusal is TX_REJECTED; 'already in the mempool' is an unknown outcome", async () => {
    const refused = await startScriptedNode({ serverInfo: SIMNET, submit: () => ({ kind: "error", message: "transaction rejected: fee is too low" }) });
    try {
      expect((await submitOn(refused, signedPayment().transaction)).code).toBe("TX_REJECTED");
    } finally {
      await refused.close();
    }
    const known = await startScriptedNode({ serverInfo: SIMNET, submit: () => ({ kind: "error", message: "transaction is already in the mempool" }) });
    try {
      expect((await submitOn(known, signedPayment().transaction)).code).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
    } finally {
      await known.close();
    }
  });

  it("M10-6 an expectedTransactionId that is not a transaction id: nothing is sent", async () => {
    const node = await startScriptedNode({ serverInfo: SIMNET, submit: () => ({ kind: "txid", txId: "ab".repeat(32) }) });
    try {
      expect((await submitOn(node, signedPayment().transaction, { expectedTransactionId: "not-a-txid" })).code).toBe("SUBMIT_NOT_SENT");
      expect(node.submits).toBe(0);
    } finally {
      await node.close();
    }
  });
});
