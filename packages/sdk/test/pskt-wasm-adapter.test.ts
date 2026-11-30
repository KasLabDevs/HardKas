import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  loadManagedKaspaWasmSync,
  kaspaSighashInputsFromWasm,
  verifyKaspaInputSignature,
  PsktOperationUnsupportedError
} from "@hardkas/core";
import { pskt } from "../src/index.js";
import { WasmPsktAdapter } from "../src/pskt/adapters/wasm.js";
import { UnavailablePsktAdapter } from "../src/pskt/adapters/unavailable.js";

const k: any = loadManagedKaspaWasmSync();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const ALICE_KEY = sha("wasm-pskt-alice");
const BOB_KEY = sha("wasm-pskt-bob");
const EVE_KEY = sha("wasm-pskt-eve");

const pubCompressed = (privHex: string) => String(new k.PrivateKey(privHex).toPublicKey().toString());
const pubXonly = (privHex: string) => String(new k.PrivateKey(privHex).toPublicKey().toXOnlyPublicKey().toString());
const addrOf = (privHex: string, net = "simnet") => String(new k.PrivateKey(privHex).toPublicKey().toAddress(net).toString());
const spkHexOf = (privHex: string) => {
  const spk = k.payToAddressScript(new k.PrivateKey(privHex).toPublicKey().toAddress("simnet"));
  return `${Number(spk.version ?? 0).toString(16).padStart(4, "0")}${String(spk.script).toLowerCase()}`;
};

const OUTPOINT_0 = sha("wasm-pskt-outpoint-0");
const OUTPOINT_1 = sha("wasm-pskt-outpoint-1");

async function codeOf(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (e: any) {
    return e?.code ?? String(e?.message ?? e).split(":")[0];
  }
}

describe("WasmPsktAdapter · end-to-end PSKT lifecycle over kaspa-wasm", () => {
  it("probe advertises all operations and pskt-binary-base64 with honest trustProfile", async () => {
    const caps = await pskt.capabilities("kaspa-wasm-local");
    expect(caps.providerId).toBe("kaspa-wasm-local");
    expect(caps.providerKind).toBe("wasm");
    expect(caps.providerVersion).toBe("2.1.0");
    expect(caps.formats).toEqual(["pskt-binary-base64"]);
    expect(caps.operations).toEqual({
      export: true,
      import: true,
      inspect: true,
      sign: true,
      combine: true,
      finalize: true,
      extract: true
    });

    const adapter = new WasmPsktAdapter();
    expect(adapter.trustProfile).toMatchObject({
      processBoundary: "same-process",
      privateKeysLeaveProcess: false,
      payloadLeavesProcess: false,
      verifiesUnsignedTxIdentity: true,
      transportEncrypted: false,
      adapterAuthenticated: false
    });
  });

  it("UnavailablePsktAdapter still refuses every operation with PSKT_OPERATION_UNSUPPORTED", async () => {
    const unavailable = new UnavailablePsktAdapter();
    await expect(unavailable.exportPlan({} as any)).rejects.toThrow(PsktOperationUnsupportedError);
  });

  it("full multi-party flow: exportSession -> independent signSession -> mergeSessions -> finalizeSession -> extractSession (cryptographically valid)", async () => {
    const plan = {
      planId: "plan-wasm-multisig-inputs",
      networkId: "simnet",
      from: { address: addrOf(ALICE_KEY), input: "alice" },
      to: { address: addrOf(BOB_KEY), input: "bob" },
      amountSompi: "150000000",
      estimatedFeeSompi: "500000",
      estimatedMass: "2000",
      inputs: [
        {
          outpoint: { transactionId: OUTPOINT_0, index: 0 },
          amountSompi: "100000000",
          address: addrOf(ALICE_KEY)
        },
        {
          outpoint: { transactionId: OUTPOINT_1, index: 1 },
          amountSompi: "100000000",
          address: addrOf(BOB_KEY),
          // unversioned 20...ac form (like expectedScriptPublicKeyHex) should also normalize cleanly
          scriptPublicKey: spkHexOf(BOB_KEY).slice(4)
        }
      ],
      outputs: [
        { address: addrOf(BOB_KEY), amountSompi: "150000000" }
      ],
      change: {
        address: addrOf(ALICE_KEY),
        amountSompi: "49500000"
      }
    };

    const baseSession = await pskt.createSession(plan, "kaspa-wasm-local", {
      participants: [
        { id: "alice", role: "co-signer", publicKey: pubCompressed(ALICE_KEY) },
        { id: "bob", role: "co-signer", publicKey: pubCompressed(BOB_KEY) }
      ],
      requirements: [
        { inputIndex: 0, threshold: 1, eligibleParticipants: ["alice"], fulfilledBy: [] },
        { inputIndex: 1, threshold: 1, eligibleParticipants: ["bob"], fulfilledBy: [] }
      ]
    });

    expect(baseSession.payload.format).toBe("pskt-binary-base64");
    expect(baseSession.unsignedTransactionId).toMatch(/^[0-9a-f]{64}$/);
    const inspection = await new WasmPsktAdapter().importPayload(baseSession.payload);
    expect(inspection.unsignedTransactionId).toBe(baseSession.unsignedTransactionId);
    expect(inspection.fee).toBe("500000");

    const fakeNode = {
      async getUtxosByAddress(address: string) {
        if (address === addrOf(ALICE_KEY)) {
          return [{ outpoint: { transactionId: OUTPOINT_0, index: 0 }, amountSompi: 100_000_000n }];
        }
        if (address === addrOf(BOB_KEY)) {
          return [{ outpoint: { transactionId: OUTPOINT_1, index: 1 }, amountSompi: 100_000_000n }];
        }
        return [];
      }
    };

    const aliceSigned = await pskt.signSession(
      baseSession,
      {
        participantId: "alice",
        keyMaterial: Uint8Array.from(Buffer.from(ALICE_KEY, "hex")),
        inputIndexes: [0]
      },
      { networkId: "simnet", node: fakeNode }
    );
    expect(aliceSigned.revision).toBe(1);

    const bobSigned = await pskt.signSession(
      baseSession,
      {
        participantId: "bob",
        keyMaterial: Uint8Array.from(Buffer.from(BOB_KEY, "hex")),
        inputIndexes: [1]
      },
      { networkId: "simnet", node: fakeNode }
    );
    expect(bobSigned.revision).toBe(1);

    const merged = await pskt.mergeSessions([aliceSigned, bobSigned]);
    expect(merged.unsignedTransactionId).toBe(baseSession.unsignedTransactionId);

    // Extracting before finalizing refuses with PSKT_NOT_FINALIZED
    expect(await codeOf(() => pskt.extractSession(merged))).toBe("PSKT_NOT_FINALIZED");

    const finalized = await pskt.finalizeSession(merged);
    expect(finalized.state).toBe("finalized");

    const extracted = await pskt.extractSession(finalized);
    expect(extracted.networkId).toBe("simnet");
    expect(extracted.transactionId).toBe(baseSession.unsignedTransactionId);
    expect(extracted.transaction.inputs).toHaveLength(2);
    expect(extracted.transaction.outputs).toHaveLength(2);

    // Verify extracted signatures cryptographically via core kaspaSighash + verifyKaspaInputSignature
    const wasmTx = new k.Transaction({
      version: extracted.transaction.version,
      inputs: extracted.transaction.inputs.map((inp: any, i: number) => ({
        previousOutpoint: inp.previousOutpoint,
        signatureScript: inp.signatureScript,
        sequence: BigInt(inp.sequence),
        sigOpCount: inp.sigOpCount,
        utxo: {
          outpoint: inp.previousOutpoint,
          amount: 100_000_000n,
          scriptPublicKey: k.payToAddressScript(new k.Address(i === 0 ? addrOf(ALICE_KEY) : addrOf(BOB_KEY))),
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
    expect(String(wasmTx.id)).toBe(extracted.transactionId);

    const { tx, utxos } = kaspaSighashInputsFromWasm(wasmTx.serializeToObject());
    expect(
      verifyKaspaInputSignature({
        tx,
        inputIndex: 0,
        utxo: utxos[0]!,
        publicKey: pubXonly(ALICE_KEY),
        signature: extracted.transaction.inputs[0].signatureScript.slice(2)
      })
    ).toBe(true);
    expect(
      verifyKaspaInputSignature({
        tx,
        inputIndex: 1,
        utxo: utxos[1]!,
        publicKey: pubXonly(BOB_KEY),
        signature: extracted.transaction.inputs[1].signatureScript.slice(2)
      })
    ).toBe(true);
  });

  it("enforces HK-13, A1, and §2.3 item 4 security invariants on WasmPsktAdapter", async () => {
    const adapter = new WasmPsktAdapter();
    const payload = await adapter.exportPlan({
      planId: "plan-sec",
      networkId: "testnet-10",
      inputs: [
        {
          outpoint: { transactionId: OUTPOINT_0, index: 0 },
          amountSompi: "100000000",
          address: addrOf(ALICE_KEY, "testnet-10")
        }
      ],
      outputs: [{ address: addrOf(BOB_KEY, "testnet-10"), amountSompi: "90000000" }]
    });

    // Wrong private key refuses with PRIVATE_KEY_DOES_NOT_CONTROL_INPUT
    expect(
      await codeOf(() =>
        adapter.sign(payload, {
          participantId: "eve",
          keyMaterial: Uint8Array.from(Buffer.from(EVE_KEY, "hex")),
          inputIndexes: [0],
          networkId: "testnet-10"
        } as any)
      )
    ).toBe("PRIVATE_KEY_DOES_NOT_CONTROL_INPUT");

    // Mainnet refuses with MAINNET_SIGNING_DISABLED
    expect(
      await codeOf(() =>
        adapter.sign(payload, {
          participantId: "alice",
          keyMaterial: Uint8Array.from(Buffer.from(ALICE_KEY, "hex")),
          inputIndexes: [0],
          networkId: "mainnet"
        } as any)
      )
    ).toBe("MAINNET_SIGNING_DISABLED");

    // Missing networkId refuses with PSKT_NETWORK_REQUIRED
    expect(
      await codeOf(() =>
        adapter.sign(payload, {
          participantId: "alice",
          keyMaterial: Uint8Array.from(Buffer.from(ALICE_KEY, "hex")),
          inputIndexes: [0]
        } as any)
      )
    ).toBe("PSKT_NETWORK_REQUIRED");

    // Combine mismatched transactions refuses with PSKT_UNSIGNED_TX_MISMATCH
    const otherPayload = await adapter.exportPlan({
      planId: "plan-other",
      networkId: "testnet-10",
      inputs: [
        {
          outpoint: { transactionId: OUTPOINT_1, index: 0 },
          amountSompi: "100000000",
          address: addrOf(ALICE_KEY, "testnet-10")
        }
      ],
      outputs: [{ address: addrOf(BOB_KEY, "testnet-10"), amountSompi: "90000000" }]
    });
    expect(await codeOf(() => adapter.combine([payload, otherPayload]))).toBe("PSKT_UNSIGNED_TX_MISMATCH");

    // Finalize without any partial signatures refuses with PSKT_FINALIZATION_FAILED
    expect(await codeOf(() => adapter.finalize(payload))).toBe("PSKT_FINALIZATION_FAILED");
  });
});
