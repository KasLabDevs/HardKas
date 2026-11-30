import { describe, it, expect } from "vitest";
import {
  KCC20_DEFAULT_CONFIG,
  ecdsaCompressedPublicKey,
  kaspaSighashInputsFromWasm,
  kcc1Hash,
  kcc20HashChain,
  kcc20ParseBorrowAuth,
  kcc20ParseOwnerAuth,
  kcc20State,
  kcc20ThresholdGuard,
  kccBytes,
  kccHex,
  loadManagedKaspaWasmSync,
  silverSigFromInputSignature,
  verifyKaspaInputSignature,
  verifyKaspaInputSignatureEcdsa
} from "@hardkas/core";
import { buildV1WasmTransaction } from "@hardkas/accounts";
import { HardkasKcc20 } from "../src/index.js";

const k: any = loadManagedKaspaWasmSync();
const xonly = (priv: string) => String(new k.PrivateKey(priv).toPublicKey().toXOnlyPublicKey().toString()).toLowerCase();

const BOB_PRIV = "55".repeat(32);
const BOB_XONLY = xonly(BOB_PRIV);
const ALICE_PRIV = "66".repeat(32);
const ALICE_XONLY = xonly(ALICE_PRIV);
const ECDSA_PRIV = "77".repeat(32);
const ECDSA_COMP = ecdsaCompressedPublicKey(ECDSA_PRIV).toLowerCase();
const ECDSA_HASH = kccHex(kcc1Hash(kccBytes(ECDSA_COMP, "ecdsa33")));
const BORROW_PRIV = "88".repeat(32);
const BORROW_XONLY = xonly(BORROW_PRIV);
const ONETIME_PRIV = "99".repeat(32);
const ONETIME_XONLY = xonly(ONETIME_PRIV);
const ZERO = "00".repeat(32);
const COVENANT = "cd".repeat(32);
const P2SH_SPK = `0000aa20${"ab".repeat(32)}87`;
const P2SH_ADDR = String(k.addressFromScriptPublicKey(new k.ScriptPublicKey(0, `aa20${"ab".repeat(32)}87`), "simnet"));

const PROGRAM = {
  compileRecord: { contentHash: "ee".repeat(32), artifactSha256: "ff".repeat(32) },
  contract: "KCC20",
  constructorArgs: []
};

const makeHolding = (
  txByte: string,
  state: ReturnType<typeof kcc20State>,
  kasSompi = 1_000_000_000n
) => ({
  outpoint: `${txByte.repeat(32)}:0`,
  address: P2SH_ADDR,
  kasSompi,
  state,
  createdBy: `${txByte.repeat(32)}`,
  programState: {
    amount: { kind: "int", value: String(state.amount) },
    owner: { kind: "bytes", value: Array.from(kccBytes(state.owner, "o")) },
    owner_scheme: { kind: "byte", value: state.ownerScheme },
    borrow_scheme: { kind: "byte", value: state.borrowScheme },
    borrow_guard: { kind: "bytes", value: Array.from(kccBytes(state.borrowGuard, "g")) },
    extension_commitment: { kind: "bytes", value: Array.from(kccBytes(state.extensionCommitment, "e")) }
  },
  program: PROGRAM
});

function createTestKcc20(holdings: any[]) {
  const genesisCalls: any[] = [];
  const transitionCalls: any[] = [];
  const keys = {
    publicKeyOf: (name: string) =>
      ({
        bob: BOB_XONLY,
        alice: ALICE_XONLY,
        ecdsaHolder: ECDSA_COMP,
        borrowGuard: BORROW_XONLY,
        oneTime: ONETIME_XONLY
      })[name],
    privateKeyOf: async (name: string) =>
      ({
        bob: BOB_PRIV,
        alice: ALICE_PRIV,
        ecdsaHolder: ECDSA_PRIV,
        borrowGuard: BORROW_PRIV,
        oneTime: ONETIME_PRIV
      })[name]!
  };
  const sdk: any = {
    network: "simnet",
    config: {
      config: {
        accounts: {
          ecdsaHolder: {
            type: "plaintext",
            privateKey: ECDSA_PRIV,
            address: String(new k.PrivateKey(ECDSA_PRIV).toPublicKey().toAddressECDSA("simnet").toString()),
            keyScheme: "ecdsa"
          }
        }
      }
    },
    execution: { mode: "rpc", domain: "kaspa-l1", network: "simnet" },
    workspace: { root: "." },
    covenants: {
      defaultKeys: () => keys,
      planGenesis: async (options: any) => {
        genesisCalls.push(options);
        return { txVersion: 1, estimatedFeeSompi: "5000", inputs: [], outputs: options.outputs };
      },
      planTransition: async (options: any) => {
        transitionCalls.push(options);
        const inputs = options.inputs.map((inp: any) => {
          const found = holdings.find((h) => h.outpoint === `${inp.outpoint.transactionId}:${inp.outpoint.index}`);
          return {
            outpoint: inp.outpoint,
            amountSompi: String(found?.kasSompi ?? 1_000_000_000n),
            address: P2SH_ADDR,
            scriptPublicKey: P2SH_SPK,
            covenantId: COVENANT,
            kind: "covenant",
            computeBudget: typeof inp.computeBudget === "number" ? inp.computeBudget : 200,
            contract: inp.contract
          };
        });
        const outputs = options.continuations.map((c: any, idx: number) => ({
          address: P2SH_ADDR,
          amountSompi: String(c.amountSompi === "rest" ? 999_990_000n : c.amountSompi),
          covenant: { authorizingInput: 0, covenantId: COVENANT },
          state: c.state,
          index: idx
        }));
        return {
          txVersion: 1,
          networkId: "simnet",
          estimatedFeeSompi: String(options.feeSompi ?? 10_000n),
          estimatedMass: "0",
          storageMass: "1000",
          maxFeeSompi: "100000",
          inputs,
          outputs,
          covenantOutpoints: inputs.map((i: any) => `${i.outpoint.transactionId}:${i.outpoint.index}`),
          nextState: [{ covenantId: COVENANT, input: 0, outputs: outputs.map((_: any, i: number) => i), states: options.continuations.map((c: any) => c.state) }]
        };
      }
    }
  };
  const kcc: any = new HardkasKcc20(sdk);
  kcc.live = async () => ({ covenantId: COVENANT, holdings, findings: [] });
  kcc.facts = () => ({ contract: async () => ({ artifact: {}, contractName: "KCC20" }), successor: async () => ({}) });
  kcc.programOwnFields = () => ({});
  kcc.programState = (_b: any, _o: any, s: any) => s;
  return { kcc, keys, genesisCalls, transitionCalls };
}

function witnessBytesFromPlan(plan: any, inputIndex: number): Uint8Array {
  const args = plan.inputs[inputIndex].contract.args;
  const raw = inputIndex === 0 ? args[1].value : args[0].value;
  return Uint8Array.from(raw);
}

describe("KCC-20 owner schemes (0x01, 0x02 p2pkh-ecdsa) & PATH_BORROW (0x01, 0x02, 0x03)", () => {
  it("supports creating 0x01 and 0x02 holders and borrowScheme/borrowGuard in planDeploy and planTransfer", async () => {
    const thresholdGuard = kcc20ThresholdGuard(50n);
    const { kcc, genesisCalls } = createTestKcc20([]);
    const deploy = await kcc.planDeploy({
      program: PROGRAM,
      funder: "alice",
      holders: [
        { owner: BOB_XONLY, amount: 100n, ownerScheme: 0x01, borrowScheme: 0x01, borrowGuard: thresholdGuard },
        { owner: ECDSA_COMP, amount: 200n, ownerScheme: 0x02, borrowScheme: 0x02, borrowGuard: BORROW_XONLY }
      ]
    });
    expect(deploy.states[0]).toMatchObject({
      owner: kccHex(kcc1Hash(kccBytes(BOB_XONLY, "bob"))),
      ownerScheme: 0x01,
      borrowScheme: 0x01,
      borrowGuard: thresholdGuard
    });
    expect(deploy.states[1]).toMatchObject({
      owner: ECDSA_HASH,
      ownerScheme: 0x02,
      borrowScheme: 0x02,
      borrowGuard: BORROW_XONLY
    });
    expect(genesisCalls).toHaveLength(1);
  });

  it("signs and verifies ownerScheme 0x02 (p2pkh-ecdsa/v1) in planTransfer, and matches balance", async () => {
    const ecdsaState = kcc20State({
      amount: 300n,
      owner: ECDSA_HASH,
      ownerScheme: 0x02,
      borrowScheme: 0x00,
      borrowGuard: ZERO,
      extensionCommitment: ZERO
    });
    const h = makeHolding("a1", ecdsaState);
    const { kcc, keys } = createTestKcc20([h]);

    const bal = await kcc.balance(COVENANT, "ecdsaHolder");
    expect(bal.amount).toBe(300n);

    const planned = await kcc.planTransfer(
      {
        covenantId: COVENANT,
        from: "ecdsaHolder",
        to: [{ owner: ALICE_XONLY, amount: 120n }],
        funder: "alice"
      },
      { keys }
    );
    expect(planned.verdict.accepted).toBe(true);
    expect(planned.outputs.map((o: any) => o.state.amount)).toEqual([120n, 180n]);
    expect(planned.outputs[1].state.ownerScheme).toBe(0x02);
    expect(planned.outputs[1].state.owner).toBe(ECDSA_HASH);

    const w = witnessBytesFromPlan(planned.plan, 0);
    expect(w[0]).toBe(0x00);
    const parsed = kcc20ParseOwnerAuth(w.slice(1), 0x02);
    expect(parsed.scheme).toBe(0x02);
    if (parsed.scheme === 0x02) {
      expect(parsed.publicKey).toBe(ECDSA_COMP);
      const unsigned = buildV1WasmTransaction(k, planned.plan);
      const view = kaspaSighashInputsFromWasm(unsigned.serializeToObject());
      expect(
        verifyKaspaInputSignatureEcdsa({
          tx: view.tx,
          inputIndex: 0,
          utxo: view.utxos[0]!,
          publicKey: ECDSA_COMP,
          signature: parsed.signature
        })
      ).toBe(true);
    }

    // Wrong ECDSA signer rejected
    const badKeys = {
      publicKeyOf: (n: string) => keys.publicKeyOf(n),
      privateKeyOf: async () => BOB_PRIV
    };
    await expect(
      kcc.planTransfer({ covenantId: COVENANT, from: "ecdsaHolder", to: [{ owner: ALICE_XONLY, amount: 100n }] }, { keys: badKeys })
    ).rejects.toMatchObject({ code: "KCC20_SIGNER_NOT_OWNER" });
  });

  it("PATH_BORROW scheme 0x01 (amount-threshold/v1): succeeds strictly above threshold and rejects below/equal", async () => {
    const thresholdGuard = kcc20ThresholdGuard(20n);
    const receiver = makeHolding(
      "b1",
      kcc20State({ amount: 100n, owner: ALICE_XONLY, ownerScheme: 0x00, borrowScheme: 0x01, borrowGuard: thresholdGuard, extensionCommitment: ZERO })
    );
    const donor = makeHolding(
      "b2",
      kcc20State({ amount: 150n, owner: BOB_XONLY, ownerScheme: 0x00, borrowScheme: 0x00, borrowGuard: ZERO, extensionCommitment: ZERO })
    );
    const { kcc, keys } = createTestKcc20([receiver, donor]);

    const res = await kcc.planBorrowReceive(
      {
        covenantId: COVENANT,
        targetOutpoint: { transactionId: "b1".repeat(32), index: 0 },
        receiveAmount: 50n,
        from: "bob",
        funder: "alice"
      },
      { keys }
    );
    expect(res.verdict).toMatchObject({ accepted: true, path: "borrowed" });
    expect(res.outputs[0].state.amount).toBe(150n);
    expect(res.outputs[1].state.amount).toBe(100n);
    const w0 = witnessBytesFromPlan(res.plan, 0);
    expect(Array.from(w0)).toEqual([0x01]);

    // Rejects <= threshold (20n) before reading keys
    await expect(
      kcc.planBorrowReceive(
        {
          covenantId: COVENANT,
          targetOutpoint: { transactionId: "b1".repeat(32), index: 0 },
          receiveAmount: 20n,
          from: "bob",
          funder: "alice"
        },
        { keys }
      )
    ).rejects.toMatchObject({ code: "KCC20_TRANSFER_REJECTED" });
  });

  it("PATH_BORROW scheme 0x02 (schnorr-signature/v1): signs input 0 under borrowGuard and verifies signature", async () => {
    const receiver = makeHolding(
      "c1",
      kcc20State({ amount: 50n, owner: ALICE_XONLY, ownerScheme: 0x00, borrowScheme: 0x02, borrowGuard: BORROW_XONLY, extensionCommitment: ZERO })
    );
    const donor = makeHolding(
      "c2",
      kcc20State({ amount: 40n, owner: BOB_XONLY, ownerScheme: 0x00, borrowScheme: 0x00, borrowGuard: ZERO, extensionCommitment: ZERO })
    );
    const { kcc, keys } = createTestKcc20([receiver, donor]);

    const res = await kcc.planBorrowReceive(
      {
        covenantId: COVENANT,
        targetOutpoint: { transactionId: "c1".repeat(32), index: 0 },
        receiveAmount: 40n,
        from: "bob",
        borrowSigner: "borrowGuard",
        funder: "alice"
      },
      { keys }
    );
    expect(res.verdict).toMatchObject({ accepted: true, path: "borrowed" });
    const w0 = witnessBytesFromPlan(res.plan, 0);
    expect(w0[0]).toBe(0x01);
    const borrowParsed = kcc20ParseBorrowAuth(w0.slice(1), 0x02);
    expect(borrowParsed.scheme).toBe(0x02);
    if (borrowParsed.scheme === 0x02) {
      const unsigned = buildV1WasmTransaction(k, res.plan);
      const view = kaspaSighashInputsFromWasm(unsigned.serializeToObject());
      expect(
        verifyKaspaInputSignature({
          tx: view.tx,
          inputIndex: 0,
          utxo: view.utxos[0]!,
          publicKey: BORROW_XONLY,
          signature: borrowParsed.signature
        })
      ).toBe(true);
    }

    await expect(
      kcc.planBorrowReceive(
        {
          covenantId: COVENANT,
          targetOutpoint: { transactionId: "c1".repeat(32), index: 0 },
          receiveAmount: 40n,
          from: "bob",
          borrowSigner: "alice",
          funder: "alice"
        },
        { keys }
      )
    ).rejects.toMatchObject({ code: "KCC20_SIGNER_NOT_OWNER" });
  });

  it("PATH_BORROW scheme 0x03 (hash-chain/v1): advances borrowGuard cleanly and verifies oneTimeKey signature", async () => {
    const x0 = "42".repeat(32);
    const [x1] = kcc20HashChain(x0, [ONETIME_XONLY]);
    const receiver = makeHolding(
      "d1",
      kcc20State({ amount: 10n, owner: ALICE_XONLY, ownerScheme: 0x00, borrowScheme: 0x03, borrowGuard: x1!, extensionCommitment: ZERO })
    );
    const donor = makeHolding(
      "d2",
      kcc20State({ amount: 25n, owner: BOB_XONLY, ownerScheme: 0x00, borrowScheme: 0x00, borrowGuard: ZERO, extensionCommitment: ZERO })
    );
    const { kcc, keys } = createTestKcc20([receiver, donor]);

    const res = await kcc.planBorrowReceive(
      {
        covenantId: COVENANT,
        targetOutpoint: { transactionId: "d1".repeat(32), index: 0 },
        receiveAmount: 25n,
        from: "bob",
        revealedGuard: x0,
        oneTimeSigner: "oneTime",
        funder: "alice"
      },
      { keys }
    );
    expect(res.verdict).toMatchObject({ accepted: true, path: "borrowed" });
    expect(res.outputs[0].state.borrowGuard).toBe(x0);
    const w0 = witnessBytesFromPlan(res.plan, 0);
    expect(w0[0]).toBe(0x01);
    const borrowParsed = kcc20ParseBorrowAuth(w0.slice(1), 0x03);
    expect(borrowParsed.scheme).toBe(0x03);
    if (borrowParsed.scheme === 0x03) {
      expect(borrowParsed.revealedGuard).toBe(x0);
      expect(borrowParsed.oneTimePublicKey).toBe(ONETIME_XONLY);
      const unsigned = buildV1WasmTransaction(k, res.plan);
      const view = kaspaSighashInputsFromWasm(unsigned.serializeToObject());
      expect(
        verifyKaspaInputSignature({
          tx: view.tx,
          inputIndex: 0,
          utxo: view.utxos[0]!,
          publicKey: ONETIME_XONLY,
          signature: borrowParsed.signature
        })
      ).toBe(true);
    }

    await expect(
      kcc.planBorrowReceive(
        {
          covenantId: COVENANT,
          targetOutpoint: { transactionId: "d1".repeat(32), index: 0 },
          receiveAmount: 25n,
          from: "bob",
          revealedGuard: "00".repeat(32),
          oneTimeSigner: "oneTime",
          funder: "alice"
        },
        { keys }
      )
    ).rejects.toMatchObject({ code: "KCC20_TRANSFER_REJECTED" });
  });
});
