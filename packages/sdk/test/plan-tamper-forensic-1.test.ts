import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { calculateContentHash, CURRENT_HASH_VERSION, expectedScriptPublicKeyHex, recomputeMass } from "@hardkas/artifacts";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { Hardkas } from "../src/index.js";
import { authoredPlansDir, isAuthoredPlan } from "../src/plan-authorship.js";
import { refuseForeignPlan, refusePlanForeignChange, refusePlanHeaderMismatch } from "../src/tx.js";
import { withClientUrl } from "./helpers/rpc-instance.js";

// FORENSIC 2026-11-27 · TX-01 / TX-02 / SEC-01. A plan's contentHash is unkeyed: a plan edited and re-sealed verifies.
//   TX-02: an amount spelled other than canonical decimal (0x…, padded, signed…) made the header check SKIP the plan (it
//          returned), so its first output could pay someone else while the header, the signed artifact and the receipt
//          named the original recipient. Every amount is canonical now, or nothing is signed.
//   TX-01: the change, usually most of the value spent, was bound to nothing. It goes back to who pays now: the account
//          that signs, an address every input is spent from, or the address the caller states it expects.
// The auditor's cases, on the simulator and on the real signing path (kaspa-wasm, simnet, a stand-in node; random
// throwaway keys; nothing is sent).

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (e: any) {
    return e?.code ?? `ERR:${e?.message}`;
  }
};

/** What a tool that can write the plan file does: edit it and seal it again (the auditor's reseal). */
const reseal = (p: any) => {
  const body = structuredClone(p);
  delete body.contentHash;
  delete body.planId;
  const h = calculateContentHash(body, CURRENT_HASH_VERSION);
  body.contentHash = h;
  body.planId = `plan-${h.slice(0, 16)}`;
  if (body.lineage) body.lineage.artifactId = h;
  return body;
};

const hexOf = (decimal: string) => `0x${BigInt(decimal).toString(16)}`;

// The plans these tests make are recorded in a directory of this file's own, never in the user's HARDKAS_HOME
const ownPlansDir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-fpt1-authored-"));
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
beforeAll(() => {
  process.env.HARDKAS_AUTHORED_PLANS_DIR = ownPlansDir;
});
afterAll(() => {
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  fs.rmSync(ownPlansDir, { recursive: true, force: true });
});

describe("FORENSIC-PLAN-TAMPER-1 · simulator", () => {
  let dir: string;
  let hk: Hardkas;
  let plan: any;
  let carol: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-fpt1-"));
    hk = await Hardkas.create({ network: "simulated", autoBootstrap: true, cwd: dir });
    plan = await hk.tx.plan({ from: "alice", to: "bob", amount: 5 });
    carol = (await hk.accounts.resolve("carol")).address;
  });
  afterAll(async () => {
    await hk.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("FPT-1 (TX-01 · V1) the change sent to another account and re-sealed is refused, whether the signer is named or read from the plan", async () => {
    expect(plan.change?.address).toBe(plan.from.address);
    const evil = reseal({ ...plan, change: { ...plan.change, address: carol } });
    expect(await codeOf(hk.tx.sign(evil, "alice"))).toBe("TX_CHANGE_NOT_PAYER");
    expect(await codeOf(hk.tx.sign(evil))).toBe("TX_CHANGE_NOT_PAYER");
  });

  it("FPT-2 a change address the caller states it expects (never read from the plan) is signed", async () => {
    const other = reseal({ ...plan, change: { ...plan.change, address: carol } });
    expect(await codeOf(hk.tx.sign(other, { account: "alice", expectedChangeAddress: carol }))).toBe("OK");
  });

  it("FPT-3 (TX-02 · V4) the first output redirected with its amount spelled 0x… (same value) is refused, not skipped", async () => {
    const first = plan.outputs[0];
    const evil = reseal({ ...plan, outputs: [{ ...first, address: carol, amountSompi: hexOf(first.amountSompi) }, ...plan.outputs.slice(1)] });
    expect(await codeOf(hk.tx.sign(evil, "alice"))).toBe("TX_PLAN_AMOUNT_INVALID");
  });

  it("FPT-4 every non-canonical spelling, in every amount a plan signs, is refused", () => {
    const v = String(plan.outputs[0].amountSompi);
    const spellings = [hexOf(v), "0b1", "0o7", ` ${v}`, `${v} `, "", `-${v}`, "1e9", `0${v}`, `${v}.0`, "18446744073709551616"];
    const places: Array<[string, (p: any, s: string) => void]> = [
      ["amountSompi", (p, s) => (p.amountSompi = s)],
      ["outputs[0]", (p, s) => (p.outputs[0].amountSompi = s)],
      ["inputs[0]", (p, s) => (p.inputs[0].amountSompi = s)],
      ["change", (p, s) => (p.change.amountSompi = s)],
      ["estimatedFeeSompi", (p, s) => (p.estimatedFeeSompi = s)]
    ];
    for (const [where, place] of places) {
      for (const s of spellings) {
        const p = structuredClone(plan);
        place(p, s);
        let code: string | undefined;
        try {
          refusePlanHeaderMismatch(p);
        } catch (e: any) {
          code = e.code;
        }
        expect(code, `${where} = ${JSON.stringify(s)}`).toBe("TX_PLAN_AMOUNT_INVALID");
      }
    }
    expect(() => refusePlanHeaderMismatch(plan)).not.toThrow();
  });

  // FINDINGS-CHECK 2026-12-02 (P0): `networkProfile` was both the plan's network and an artifact reference
  it("FPT-14 networkProfile is an artifact reference only: the plan stays on this instance's network and records the profile", async () => {
    const profile: any = {
      schema: "hardkas.networkProfile.v1",
      hardkasVersion: "1.0.1",
      version: "1.0.0-alpha",
      hashVersion: CURRENT_HASH_VERSION,
      networkId: "simnet",
      mode: "simulator",
      createdAt: new Date().toISOString(),
      networkProfileId: "fpt14-profile",
      layer: "L1",
      capabilities: { utxo: true }
    };
    profile.contentHash = calculateContentHash(profile, CURRENT_HASH_VERSION);
    const { contentHash } = await hk.artifacts.write(profile);
    const withProfile: any = await hk.tx.plan({ from: "alice", to: "bob", amount: 5, networkProfile: contentHash });
    expect(withProfile.networkId).toBe(plan.networkId);
    expect(withProfile.mode).toBe("simulator");
    expect(withProfile.networkProfileRef).toBe(contentHash);
    // a network name is not a reference (it planned for that network before): refused, nothing planned for testnet-10
    const named = await codeOf(hk.tx.plan({ from: "alice", to: "bob", amount: 5, networkProfile: "testnet-10" }));
    expect(named).not.toBe("OK");
  });
});

describe("FORENSIC-PLAN-TAMPER-1 · real signing path (kaspa-wasm, simnet, stand-in node)", () => {
  const k = loadManagedKaspaWasmSync();
  const keyHex = () => crypto.randomBytes(32).toString("hex");
  const addressOf = (pk: string) => String(new k.PrivateKey(pk).toPublicKey().toAddress("simnet").toString());
  const payerKey = keyHex();
  const FROM = addressOf(payerKey);
  const BOB = addressOf(keyHex());
  const ATTACKER = addressOf(keyHex());
  const script = (address: string) => expectedScriptPublicKeyHex(address)!;
  const UTXOS = [
    { outpoint: { transactionId: "a".repeat(64), index: 0 }, address: FROM, amountSompi: 100_000_000_000n, scriptPublicKey: script(FROM), blockDaaScore: 1000n, isCoinbase: false }
  ];
  const payer = { name: "payer", kind: "kaspa", network: "simnet", address: FROM, privateKey: payerKey } as any;
  const ext = (address: string) => ({ name: address, kind: "external-wallet", network: "simnet", address }) as any;
  let ws: string;
  let sdk: Hardkas;
  let plan: any;

  beforeEach(async () => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-fpt1-node-"));
    fs.mkdirSync(path.join(ws, ".hardkas"));
    sdk = await Hardkas.create({ cwd: ws, autoBootstrap: true, network: "simnet" });
    const cfg: any = sdk.config.config;
    cfg.networks = { ...(cfg.networks ?? {}), simnet: { kind: "kaspa-node", network: "simnet", rpcUrl: "ws://127.0.0.1:1" } };
    vi.spyOn(sdk.rpc, "getUtxosByAddress").mockImplementation(async () => UTXOS.map((u) => ({ ...u })) as any);
    vi.spyOn(sdk.rpc, "getMempoolEntriesByAddresses").mockResolvedValue({ entries: [] } as any);
    vi.spyOn(sdk.rpc, "getBlockDagInfo").mockResolvedValue({ networkId: "simnet", virtualDaaScore: 1_000_000n, tipHashes: ["s"], virtualParentHashes: ["s"], sink: "s" } as any);
    vi.spyOn(sdk.rpc, "getServerInfo").mockResolvedValue({ networkId: "simnet", serverVersion: "2.1.0", isSynced: true } as any);
    vi.spyOn(sdk.rpc, "getSinkBlueScore").mockResolvedValue({ blueScore: "5000" } as any);
    withClientUrl(sdk, "http://127.0.0.1:16110");
    plan = await sdk.tx.plan({ from: ext(FROM), to: ext(BOB), amount: "5", feeRate: 1000n } as any);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await sdk.close();
    fs.rmSync(ws, { recursive: true, force: true });
  });

  const signedOutputs = (signed: any) =>
    JSON.parse(signed.signedTransaction.payload).outputs.map((o: any) => ({ script: String(o.scriptPublicKey?.scriptPublicKey ?? o.scriptPublicKey), amount: String(o.amount) }));

  it("FPT-5 control: the plan as planned signs, and what is signed is exactly its outputs and its change", async () => {
    expect(plan.change?.address).toBe(FROM);
    const signed: any = await sdk.tx.sign(plan, payer);
    expect(signedOutputs(signed)).toEqual([
      ...plan.outputs.map((o: any) => ({ script: script(o.address), amount: String(o.amountSompi) })),
      { script: script(FROM), amount: String(plan.change.amountSompi) }
    ]);
  });

  it("FPT-6 (TX-01 · R1) the change sent to an attacker and re-sealed is refused before the signer is asked", async () => {
    const evil = reseal({ ...plan, change: { ...plan.change, address: ATTACKER } });
    expect(await codeOf(sdk.tx.sign(evil, payer))).toBe("TX_CHANGE_NOT_PAYER");
  });

  it("FPT-7 (TX-02 · R2/R2b) the first output redirected is refused: amount spelled 0x… (it was skipped) and decimal (as before)", async () => {
    const first = plan.outputs[0];
    const hex = reseal({ ...plan, outputs: [{ ...first, address: ATTACKER, amountSompi: hexOf(first.amountSompi) }] });
    expect(await codeOf(sdk.tx.sign(hex, payer))).toBe("TX_PLAN_AMOUNT_INVALID");
    const decimal = reseal({ ...plan, outputs: [{ ...first, address: ATTACKER }] });
    expect(await codeOf(sdk.tx.sign(decimal, payer))).toBe("TX_PLAN_HEADER_MISMATCH");
  });

  it("FPT-8 without a signing account (external signer, authorizers), the change must be the address EVERY input is spent from", async () => {
    await expect(refusePlanForeignChange(plan, undefined, undefined)).resolves.toBeUndefined();
    const toAttacker = { ...plan, change: { ...plan.change, address: ATTACKER } };
    await expect(refusePlanForeignChange(toAttacker, undefined, undefined)).rejects.toMatchObject({ code: "TX_CHANGE_NOT_PAYER" });
    // the attacker adds an input of their own (to sign it themselves afterwards) and takes the change: refused
    const withTheirs = {
      ...toAttacker,
      inputs: [...plan.inputs, { outpoint: { transactionId: "c".repeat(64), index: 0 }, address: ATTACKER, amountSompi: "1000", scriptPublicKey: script(ATTACKER) }]
    };
    await expect(refusePlanForeignChange(withTheirs, undefined, undefined)).rejects.toMatchObject({ code: "TX_CHANGE_NOT_PAYER" });
    await expect(refusePlanForeignChange(toAttacker, undefined, ATTACKER)).resolves.toBeUndefined();
  });

  it("FPT-9 (PLAN-AUTHORSHIP-1) an output ADDED to a re-sealed plan (paid from the change; header, change address, fee and mass consistent) is refused: it is not a plan this user made", async () => {
    const extra = 1_000_000_000n;
    const added: any = structuredClone(plan);
    added.outputs.push({ address: ATTACKER, amountSompi: extra.toString() });
    added.change.amountSompi = (BigInt(plan.change.amountSompi) - extra).toString();
    added.estimatedMass = recomputeMass(added).toString();
    const evil = reseal(added);
    const refused = await sdk.tx.sign(evil, payer).then(() => undefined, (e: any) => e);
    expect(refused?.code).toBe("TX_PLAN_NOT_AUTHORED");
    expect(String(refused?.message)).toContain(`2. ${ATTACKER} ${extra} sompi`); // the refusal says what it would have signed
  });

  it("FPT-10 the plan as planned is recorded and signs (a JSON copy too); the same plan with no record (planned elsewhere) is refused, and signs only with allowForeignPlan", async () => {
    expect(isAuthoredPlan(plan)).toBe(true);
    expect(await codeOf(sdk.tx.sign(JSON.parse(JSON.stringify(plan)), payer))).toBe("OK");
    fs.rmSync(path.join(authoredPlansDir(), plan.contentHash.slice(0, 2), plan.contentHash));
    expect(await codeOf(sdk.tx.sign(plan, payer))).toBe("TX_PLAN_NOT_AUTHORED");
    expect(await codeOf(sdk.tx.sign(plan, { account: payer, allowForeignPlan: true }))).toBe("OK");
    // a plan object with no identity at all (TX-03) cannot be one this user made either
    const { contentHash: _c, ...unidentified } = plan;
    expect(await codeOf(sdk.tx.sign(unidentified, payer))).toBe("TX_PLAN_NOT_AUTHORED");
  });

  // FINDINGS-CHECK 2026-12-02 (P0): `mode: "simulator"` written into a node plan and re-sealed skipped the change,
  // authorship and covenant checks, also before an external signer that signs for real.
  it("FPT-11 a node plan re-sealed as the simulator's is refused (TX_PLAN_MODE_MISMATCH), and an external signer is never asked", async () => {
    const evil = reseal({ ...plan, mode: "simulator", change: { ...plan.change, address: ATTACKER } });
    expect(await codeOf(sdk.tx.sign(evil, payer))).toBe("TX_PLAN_MODE_MISMATCH");
    let asked = 0;
    (sdk as any).signer = { signTransaction: async () => { asked++; throw new Error("the external signer was asked"); } };
    expect(await codeOf(sdk.tx.sign(evil))).toBe("TX_PLAN_MODE_MISMATCH");
    expect(await codeOf(sdk.tx.sign(reseal({ ...plan, mode: "simulator" })))).toBe("TX_PLAN_MODE_MISMATCH");
    expect(asked).toBe(0);
  });

  it("FPT-12 the change and authorship rules take the signing instance's mode, never the plan's", async () => {
    const toAttacker = { ...plan, mode: "simulator", from: { ...plan.from, address: ATTACKER }, change: { ...plan.change, address: ATTACKER } };
    // on a node instance (simulated = false) the simulator's from-is-payer exception does not apply
    await expect(refusePlanForeignChange(toAttacker, undefined, undefined, false)).rejects.toMatchObject({ code: "TX_CHANGE_NOT_PAYER" });
    await expect(refusePlanForeignChange(toAttacker, undefined, undefined)).rejects.toMatchObject({ code: "TX_CHANGE_NOT_PAYER" });
    expect(() => refuseForeignPlan(reseal({ ...plan, mode: "simulator" }), undefined)).toThrow(expect.objectContaining({ code: "TX_PLAN_NOT_AUTHORED" }));
    expect(() => refuseForeignPlan(reseal({ ...plan, mode: "simulator" }), undefined, true)).not.toThrow();
  });

  // FINDINGS-CHECK 2026-12-02 (P0): `{ threshold }`, `{ append, plan }` and `{}` were taken as the signing ACCOUNT
  it("FPT-13 options without an account ({}, { threshold }, { append: false }) are options: the same outcome as no options at all", async () => {
    const outcome = (p: Promise<unknown>) => p.then(() => "OK", (e: any) => `${e?.code ?? ""}:${String(e?.message ?? e)}`);
    const none = await outcome(sdk.tx.sign(plan));
    for (const options of [{}, { threshold: 1 }, { append: false }]) {
      expect(await outcome(sdk.tx.sign(plan, options as any)), JSON.stringify(options)).toBe(none);
    }
    expect(await codeOf(sdk.tx.sign(plan, { threshold: 1, account: payer } as any))).toBe("OK");
  });
});
