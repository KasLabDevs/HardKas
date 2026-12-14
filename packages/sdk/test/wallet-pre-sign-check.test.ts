import { describe, it, expect, beforeAll } from "vitest";
import crypto from "node:crypto";
import { addressToPskbScriptPublicKeyHex, encodeKaspaAddress as coreEncode, loadManagedKaspaWasmSync, MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { addressOfScriptPublicKey, decodeWalletAddress, encodeWalletAddress, scriptPublicKeyOfAddress } from "../src/wallets/kaspa-address.js";
import { readWalletPaymentTransaction } from "../src/wallets/wallet-transaction.js";
import { walletPaymentPlanIssue } from "../src/wallets/wallet-payments.js";
import {
  WALLET_SIGN_REQUEST_SCHEMA,
  connectBrowserWallet,
  deriveWalletSignSummary,
  formatWalletSignSummary,
  validateWalletSignSummary,
  type WalletSignRequest
} from "../src/wallets/index.js";

// -----------------------------------------------------------------------------
// R1-5 (2026-12-07, ordered by the owner) · validation before an external wallet signs. A signature over a transaction
// with a wrong recipient can be broadcast by whoever holds it, even if HardKAS refuses to send it later: so the page reads
// the transaction it is about to hand the wallet strictly, derives the summary from it, holds the request's summary (and,
// when the page knows it, what the person asked for) to it, and refuses before the wallet is asked. Every refusal below
// is checked against a wallet that counts its calls: it is never asked. Hermetic: kaspa-wasm builds the transactions, no
// node, no network; the wallet is a stand-in (its signatures are well formed, not valid: the page checks structure only).
// -----------------------------------------------------------------------------

let k: any;
beforeAll(() => {
  k = loadManagedKaspaWasmSync();
});

// BIP340 test-vector keys (throwaway): the payer, the recipient, a thief
const KEY_PAYER = "b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef";
const KEY_TO = "c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9";
const KEY_THIEF = "0b432b2677937381aef05bb02a66ecd012773062cf3fa2549e44f58ed2401710";
const SIG_SCRIPT = `41${"ab".repeat(64)}01`;

const addressOf = (key: string, network: string): string => String(new k.PrivateKey(key).toPublicKey().toAddress(network).toString());
const xOnlyOf = (key: string): string => String(new k.PrivateKey(key).toPublicKey().toXOnlyPublicKey().toString()).toLowerCase();

interface Payment {
  readonly json: string;
  readonly txId: string;
  readonly payer: string;
  readonly to: string;
  readonly thief: string;
  readonly network: string;
}

/** A payment as kaspa-wasm builds it: inputs of the payer, `outputs` (default: 7 KAS to the recipient, the change back). */
function payment(network: string, o: { outputs?: Array<[string, bigint]>; inputs?: bigint[]; version?: number } = {}): Payment {
  const payer = addressOf(KEY_PAYER, network);
  const to = addressOf(KEY_TO, network);
  const thief = addressOf(KEY_THIEF, network);
  const payerSpk = k.payToAddressScript(payer);
  const inputs = (o.inputs ?? [600_000_000n, 500_000_000n]).map((amount, n) => ({
    previousOutpoint: { transactionId: String(n + 1).repeat(64), index: n },
    signatureScript: "",
    sequence: 0n,
    sigOpCount: 1,
    utxo: { address: payer, outpoint: { transactionId: String(n + 1).repeat(64), index: n }, amount, scriptPublicKey: payerSpk, blockDaaScore: 10n, isCoinbase: false }
  }));
  const outputs = (o.outputs ?? [
    [to, 700_000_000n],
    [payer, 399_990_000n]
  ]).map(([address, value]) => ({ value, scriptPublicKey: k.payToAddressScript(address) }));
  const tx = new k.Transaction({ version: o.version ?? 0, inputs, outputs, lockTime: 0n, subnetworkId: "00".repeat(20), gas: 0n, payload: "" });
  return { json: String(tx.serializeToSafeJSON()), txId: String(tx.id), payer, to, thief, network };
}

/** The request HardKAS builds for `p` (every input, finalized by the wallet), with the summary derived from its transaction. */
function requestOf(p: Payment, networkId = p.network, over: Partial<WalletSignRequest> = {}): WalletSignRequest {
  const inputCount = JSON.parse(p.json).inputs.length as number;
  const base = {
    schema: WALLET_SIGN_REQUEST_SCHEMA,
    purpose: "payment" as const,
    networkId,
    address: p.payer,
    publicKey: xOnlyOf(KEY_PAYER),
    txJsonString: p.json,
    txId: p.txId,
    signInputs: Array.from({ length: inputCount }, (_, index) => ({ index, sighashType: 1 as const })),
    autoFinalized: true,
    planArtifactId: "ab".repeat(32)
  };
  const derived = deriveWalletSignSummary(base);
  if ("issue" in derived) throw new Error(`fixture: ${derived.issue}`);
  return { ...base, summary: derived.summary, ...over };
}

/** The same transaction text with `change` applied (kept as compact JSON, its id text unchanged: a forger's edit). */
function forged(json: string, change: (tx: any) => void): string {
  const tx = JSON.parse(json);
  change(tx);
  return JSON.stringify(tx);
}

/** A request whose transaction was forged; its summary re-derived from the forgery (`consistent`) or left as it was. */
function forgedRequest(p: Payment, change: (tx: any) => void, consistent: boolean): WalletSignRequest {
  const honest = requestOf(p);
  const txJsonString = forged(p.json, change);
  if (!consistent) return { ...honest, txJsonString };
  const derived = deriveWalletSignSummary({ ...honest, txJsonString });
  return "issue" in derived ? { ...honest, txJsonString } : { ...honest, txJsonString, summary: derived.summary };
}

/** KasWare as a stand-in that counts every signature request (and signs whatever it is handed, structurally). */
function countingKasware(address: string, network: string) {
  const asked: any[] = [];
  const provider = {
    requestAccounts: async () => [address],
    getAccounts: async () => [address],
    getNetwork: async () => network,
    on: () => undefined,
    removeListener: () => undefined,
    async signPskt(arg: any) {
      asked.push(arg);
      const tx = JSON.parse(arg.txJsonString);
      for (const { index } of arg.options.signInputs) tx.inputs[index].signatureScript = SIG_SCRIPT;
      return JSON.stringify(tx);
    }
  };
  return { window: { kasware: provider }, asked };
}

const kaswareNetwork = (network: string) => (network === "mainnet" ? "kaspa_mainnet" : `kaspa_${network.replace(/-/g, "_")}`);

async function sessionFor(p: Payment) {
  const wallet = countingKasware(p.payer, kaswareNetwork(p.network));
  const session = await connectBrowserWallet("kasware", { networkId: p.network, window: wallet.window });
  return { session, asked: wallet.asked };
}

const settle = (pr: Promise<unknown>) => pr.then(() => "RESOLVED", (e: any) => String(e?.code ?? "UNCODED"));

// ------------------------------------------------------------------------------------------------ the address codec
describe("R1-5 · the page's address codec is @hardkas/core's (pinned; it is a copy) and kaspa-wasm's", () => {
  it("4 prefixes x 3 versions x 25 payloads: the same address as core, decoded back, the same script both ways", () => {
    const versions = [
      ["PubKey", 0, 32],
      ["PubKeyECDSA", 1, 33],
      ["ScriptHash", 8, 32]
    ] as const;
    let checked = 0;
    for (const prefix of ["kaspa", "kaspatest", "kaspasim", "kaspadev"]) {
      for (const [name, byte, length] of versions) {
        for (let i = 0; i < 25; i++) {
          const payload = crypto.createHash("sha512").update(`${prefix}/${name}/${i}`).digest().subarray(0, length).toString("hex");
          const core = coreEncode({ prefix, version: name, payload });
          expect(encodeWalletAddress(prefix, byte, payload)).toBe(core);
          expect(decodeWalletAddress(core)).toEqual({ prefix, version: byte, payloadHex: payload });
          expect(scriptPublicKeyOfAddress(core)).toBe(addressToPskbScriptPublicKeyHex(core));
          expect(addressOfScriptPublicKey(addressToPskbScriptPublicKeyHex(core), prefix)).toBe(core);
          checked++;
        }
      }
    }
    expect(checked).toBe(300);
  });

  it("kaspa-wasm's own addresses and output scripts (Schnorr, ECDSA, P2SH) on every network read the same", () => {
    for (const network of ["mainnet", "testnet-10", "simnet", "devnet"]) {
      const prefix = { mainnet: "kaspa", "testnet-10": "kaspatest", simnet: "kaspasim", devnet: "kaspadev" }[network]!;
      for (let i = 0; i < 8; i++) {
        const pub = new k.PrivateKey(crypto.createHash("sha256").update(`key/${network}/${i}`).digest("hex")).toPublicKey();
        const schnorr = String(pub.toAddress(network).toString());
        const ecdsa = String(pub.toAddressECDSA(network).toString());
        const p2sh = String(k.addressFromScriptPublicKey(k.payToScriptHashScript(`51${i.toString(16).padStart(2, "0")}`), network).toString());
        const tx = new k.Transaction({
          version: 0,
          inputs: [],
          outputs: [schnorr, ecdsa, p2sh].map((a) => ({ value: 1n, scriptPublicKey: k.payToAddressScript(a) })),
          lockTime: 0n,
          subnetworkId: "00".repeat(20),
          gas: 0n,
          payload: ""
        });
        const scripts = JSON.parse(String(tx.serializeToSafeJSON())).outputs.map((o: any) => o.scriptPublicKey);
        [schnorr, ecdsa, p2sh].forEach((address, j) => {
          expect(decodeWalletAddress(address)?.prefix).toBe(prefix);
          expect(scriptPublicKeyOfAddress(address)).toBe(scripts[j]);
          expect(addressOfScriptPublicKey(scripts[j], prefix)).toBe(address);
        });
      }
    }
  });

  it("only the canonical text is read: upper case, a changed character, a checksum of another prefix, two colons, another length — refused", () => {
    const a = addressOf(KEY_PAYER, "testnet-10");
    expect(decodeWalletAddress(a)).toBeDefined();
    expect(decodeWalletAddress(a.toUpperCase())).toBeUndefined();
    expect(decodeWalletAddress(a.slice(0, -1) + (a.endsWith("q") ? "p" : "q"))).toBeUndefined();
    expect(decodeWalletAddress(`kaspa:${a.split(":")[1]}`)).toBeUndefined();
    expect(decodeWalletAddress(`kaspatest:${a}`)).toBeUndefined();
    expect(decodeWalletAddress(" " + a)).toBeUndefined();
    expect(encodeWalletAddress("kaspatest", 0, "ab".repeat(33))).toBeUndefined();
    expect(encodeWalletAddress("kaspatest", 2, "ab".repeat(32))).toBeUndefined();
    expect(encodeWalletAddress("bitcoin", 0, "ab".repeat(32))).toBeUndefined();
    expect(addressOfScriptPublicKey(`0001${"20" + "ab".repeat(32) + "ac"}`, "kaspatest")).toBeUndefined();
    expect(addressOfScriptPublicKey(`000020${"AB".repeat(32)}ac`, "kaspatest")).toBeUndefined();
    expect(addressOfScriptPublicKey(`0000${"51"}`, "kaspatest")).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------- the reading and the summary
describe("R1-5 · the summary is derived from the transaction itself", () => {
  it("a kaspa-wasm payment on every network: every output (payment, then the change back to the payer), the fee, the inputs", () => {
    for (const network of ["mainnet", "testnet-10", "simnet", "devnet"]) {
      const p = payment(network);
      const r = readWalletPaymentTransaction({ txJsonString: p.json, networkId: network, payer: p.payer, txId: p.txId });
      expect(r.ok, network).toBe(true);
      const d = deriveWalletSignSummary(requestOf(p));
      if ("issue" in d) throw new Error(d.issue);
      expect(d.summary).toEqual({
        networkId: network,
        from: p.payer,
        to: p.to,
        amountSompi: "700000000",
        changeAddress: p.payer,
        changeSompi: "399990000",
        feeSompi: "10000",
        inputCount: 2,
        txId: p.txId,
        outputs: [
          { address: p.to, amountSompi: "700000000", role: "payment" },
          { address: p.payer, amountSompi: "399990000", role: "change" }
        ]
      });
      expect(validateWalletSignSummary(requestOf(p))).toBeUndefined();
    }
  });

  it("one output back to the payer (a consolidation) is a payment, not change; a payment to the payer before the change is a payment", () => {
    const sweep = payment("testnet-10", { outputs: [[addressOf(KEY_PAYER, "testnet-10"), 1_099_990_000n]] });
    const d = deriveWalletSignSummary(requestOf(sweep));
    if ("issue" in d) throw new Error(d.issue);
    expect(d.summary.outputs).toEqual([{ address: sweep.payer, amountSompi: "1099990000", role: "payment" }]);
    expect([d.summary.to, d.summary.changeAddress]).toEqual([sweep.payer, undefined]);
    const self = payment("testnet-10", { outputs: [[addressOf(KEY_PAYER, "testnet-10"), 5n], [addressOf(KEY_PAYER, "testnet-10"), 1_099_985_000n]] });
    const s = deriveWalletSignSummary(requestOf(self));
    if ("issue" in s) throw new Error(s.issue);
    expect(s.summary.outputs!.map((o) => o.role)).toEqual(["payment", "change"]);
  });

  it("the summary shown lists every output", () => {
    const p = payment("mainnet");
    const text = formatWalletSignSummary(requestOf(p).summary!);
    expect(text).toContain("Outputs: 2");
    expect(text).toContain(`1. payment 700000000 sompi -> ${p.to}`);
    expect(text).toContain(`2. change  399990000 sompi -> ${p.payer}`);
    expect(text).toContain("Fee:     10000 sompi");
  });

  it("off mainnet, what the SDK builds there stays readable: version 1, a covenant binding, a lock time, a payload, a UTXO without an address; on mainnet each is refused", () => {
    const variants: Array<[string, (tx: any) => void]> = [
      ["version 1", (tx) => (tx.version = 1)],
      ["a covenant binding", (tx) => ((tx.version = 1), (tx.outputs[0].covenant = { authorizingInput: 0, covenantId: "cc".repeat(32) }))],
      ["a lock time", (tx) => (tx.lockTime = "5")],
      ["a payload", (tx) => (tx.payload = "beef")],
      ["a sequence", (tx) => (tx.inputs[0].sequence = "3")],
      ["a UTXO without an address", (tx) => (tx.inputs[0].utxo.address = null)]
    ];
    for (const [what, change] of variants) {
      const t = payment("testnet-10");
      expect(readWalletPaymentTransaction({ txJsonString: forged(t.json, change), networkId: "testnet-10", payer: t.payer, txId: t.txId }).ok, what).toBe(true);
      const m = payment("mainnet");
      const r = readWalletPaymentTransaction({ txJsonString: forged(m.json, change), networkId: "mainnet", payer: m.payer, txId: m.txId });
      expect(r.ok, `mainnet: ${what}`).toBe(false);
    }
  });
});

// ------------------------------------------------------------------------------- the adversarial table (the wallet counts)
/** Edits that change what is paid: caught by the summary (stated) and, when it was forged to match, by the person's intent. */
const PAYMENT_FORGERIES: Array<[string, (tx: any, p: Payment) => void]> = [
  ["an extra output to another address", (tx, p) => tx.outputs.splice(1, 0, { value: "1000", scriptPublicKey: scriptPublicKeyOfAddress(p.thief), covenant: null })],
  ["an altered amount", (tx) => (tx.outputs[0].value = "700000001")],
  ["a substituted recipient", (tx, p) => (tx.outputs[0].scriptPublicKey = scriptPublicKeyOfAddress(p.thief))],
  ["the recipient swapped for a P2SH script", (tx) => (tx.outputs[0].scriptPublicKey = `0000aa20${"77".repeat(32)}87`)],
  ["the recipient swapped for its ECDSA script", (tx) => (tx.outputs[0].scriptPublicKey = `000021${xOnlyOf(KEY_TO).padStart(66, "02")}ab`)],
  ["the change sent to another address", (tx, p) => (tx.outputs[1].scriptPublicKey = scriptPublicKeyOfAddress(p.thief))],
  ["the change reduced (the fee raised)", (tx) => (tx.outputs[1].value = "100000")],
  ["an input's amount raised (the fee raised)", (tx) => (tx.inputs[0].utxo.amount = "900000000")],
  ["the outputs reordered", (tx) => tx.outputs.reverse()],
  ["an output removed (the change dropped: all to the miners)", (tx) => tx.outputs.pop()]
];

/** Edits HardKAS's reading refuses outright (whatever the summary says). */
const STRUCTURAL_FORGERIES: Array<[string, (json: string, p: Payment) => string]> = [
  ["a duplicate key", (json) => json.replace('"version":0,', '"version":0,"version":0,')],
  ["an escaped key", (json) => json.replace('"version"', '"\\u0076ersion"')],
  ["whitespace", (json) => JSON.stringify(JSON.parse(json), null, 1)],
  ["an amount as a JSON number", (json) => json.replace('"value":"700000000"', '"value":700000000')],
  ["an amount past 2^53 as a JSON number", (json) => json.replace('"value":"700000000"', '"value":9007199254740993')],
  ["an amount with a leading zero", (json) => json.replace('"value":"700000000"', '"value":"0700000000"')],
  ["a negative amount", (json) => json.replace('"value":"700000000"', '"value":"-1"')],
  ["a field HardKAS does not write (top)", (json) => forged(json, (tx) => (tx.memo = "x"))],
  ["a field HardKAS does not write (output)", (json) => forged(json, (tx) => (tx.outputs[0].note = "x"))],
  ["a field HardKAS does not write (input)", (json) => forged(json, (tx) => (tx.inputs[0].witness = ""))],
  ["a field HardKAS does not write (UTXO)", (json) => forged(json, (tx) => (tx.inputs[0].utxo.label = "mine"))],
  ["a missing field", (json) => forged(json, (tx) => delete tx.storageMass)],
  ["an input of another key", (json, p) => forged(json, (tx) => (tx.inputs[1].utxo.scriptPublicKey = scriptPublicKeyOfAddress(p.thief)))],
  ["an input naming another address", (json, p) => forged(json, (tx) => (tx.inputs[1].utxo.address = p.thief))],
  ["an input already signed", (json) => forged(json, (tx) => (tx.inputs[0].signatureScript = SIG_SCRIPT))],
  ["an outpoint spent twice", (json) => forged(json, (tx) => ((tx.inputs[1].transactionId = tx.inputs[0].transactionId), (tx.inputs[1].index = tx.inputs[0].index)))],
  ["another id than the request's", (json) => forged(json, (tx) => (tx.id = "ee".repeat(32)))],
  ["outputs above the inputs", (json) => forged(json, (tx) => (tx.outputs[0].value = "1100000000"))],
  ["a non-standard output script", (json) => forged(json, (tx) => (tx.outputs[0].scriptPublicKey = "000051"))],
  ["an output script of another version", (json) => forged(json, (tx) => (tx.outputs[0].scriptPublicKey = `0001${tx.outputs[0].scriptPublicKey.slice(4)}`))],
  ["upper-case hex", (json) => forged(json, (tx) => (tx.inputs[0].transactionId = tx.inputs[0].transactionId.toUpperCase().replace(/1/g, "A")))],
  ["another subnetwork", (json) => forged(json, (tx) => (tx.subnetworkId = "01".padEnd(40, "0")))],
  ["gas", (json) => forged(json, (tx) => (tx.gas = "1"))],
  ["not JSON", () => "{"],
  ["empty", () => ""]
];

describe("R1-5 · a forged payment never reaches the wallet (mainnet and testnet; the wallet counts its calls)", () => {
  for (const network of ["mainnet", "testnet-10"]) {
    // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
    it.runIf(MAINNET_TRANSACTIONS_ENABLED || network !== "mainnet")(`${network} · the honest request is signed (the wallet asked once, with exactly the text that was checked)`, async () => {
      const p = payment(network);
      const { session, asked } = await sessionFor(p);
      const request = requestOf(p);
      await session.signTransaction(request, { expect: { payments: [{ address: p.to, amountSompi: 700_000_000n }], maxFeeSompi: "10000" } });
      expect(asked).toHaveLength(1);
      expect(asked[0].txJsonString).toBe(p.json);
    });

    it.runIf(MAINNET_TRANSACTIONS_ENABLED || network !== "mainnet")(`${network} · ${PAYMENT_FORGERIES.length} edits of what is paid, the summary left as it was: WALLET_SUMMARY_MISMATCH (or refused as unreadable), never asked`, async () => {
      for (const [what, change] of PAYMENT_FORGERIES) {
        const p = payment(network);
        const { session, asked } = await sessionFor(p);
        const code = await settle(session.signTransaction(forgedRequest(p, (tx) => change(tx, p), false)));
        expect(["WALLET_SUMMARY_MISMATCH", "WALLET_SIGN_REQUEST_INVALID"], `${what}: ${code}`).toContain(code);
        expect(asked, what).toHaveLength(0);
      }
    });

    it.runIf(MAINNET_TRANSACTIONS_ENABLED || network !== "mainnet")(`${network} · the same edits with a summary forged to match: refused against what the person asked for, never asked`, async () => {
      for (const [what, change] of PAYMENT_FORGERIES) {
        const p = payment(network);
        const { session, asked } = await sessionFor(p);
        const intent = { expect: { payments: [{ address: p.to, amountSompi: "700000000" }], maxFeeSompi: 10_000n } };
        const code = await settle(session.signTransaction(forgedRequest(p, (tx) => change(tx, p), true), intent));
        expect(["WALLET_SUMMARY_MISMATCH", "WALLET_SIGN_REQUEST_INVALID"], `${what}: ${code}`).toContain(code);
        expect(asked, what).toHaveLength(0);
      }
    });

    it.runIf(MAINNET_TRANSACTIONS_ENABLED || network !== "mainnet")(`${network} · ${STRUCTURAL_FORGERIES.length} edits of the text or its structure: WALLET_SIGN_REQUEST_INVALID, never asked`, async () => {
      for (const [what, edit] of STRUCTURAL_FORGERIES) {
        const p = payment(network);
        const edited = edit(p.json, p);
        expect(edited, `${what}: the edit changed nothing`).not.toBe(p.json);
        const { session, asked } = await sessionFor(p);
        const code = await settle(session.signTransaction({ ...requestOf(p), txJsonString: edited }));
        expect(code, what).toBe("WALLET_SIGN_REQUEST_INVALID");
        expect(asked, what).toHaveLength(0);
      }
    });

    it.runIf(MAINNET_TRANSACTIONS_ENABLED || network !== "mainnet")(`${network} · a summary that says something else than the transaction (each field, each output): WALLET_SUMMARY_MISMATCH, never asked`, async () => {
      const p = payment(network);
      const honest = requestOf(p);
      const s = honest.summary!;
      const lies: Array<[string, any]> = [
        ["to", { ...s, to: p.thief }],
        ["amountSompi", { ...s, amountSompi: "700000001" }],
        ["changeAddress", { ...s, changeAddress: p.thief }],
        ["changeSompi", { ...s, changeSompi: "1" }],
        ["feeSompi", { ...s, feeSompi: "9999" }],
        ["inputCount", { ...s, inputCount: 1 }],
        ["an output's address", { ...s, outputs: [{ ...s.outputs![0], address: p.thief }, s.outputs![1]] }],
        ["an output's role", { ...s, outputs: [s.outputs![0], { ...s.outputs![1], role: "payment" }] }],
        ["an output left out", { ...s, outputs: [s.outputs![0]] }],
        ["an output added", { ...s, outputs: [...s.outputs!, { address: p.thief, amountSompi: "1", role: "payment" }] }]
      ];
      for (const [what, summary] of lies) {
        const { session, asked } = await sessionFor(p);
        expect(await settle(session.signTransaction({ ...honest, summary })), what).toBe("WALLET_SUMMARY_MISMATCH");
        expect(asked, what).toHaveLength(0);
      }
    });
  }

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("mainnet · only a payment of every input, finalized by the wallet, with its key and its FULL summary: anything else refused, never asked", async () => {
    const p = payment("mainnet");
    const honest = requestOf(p);
    const s = honest.summary!;
    const { outputs: _outputs, ...withoutOutputs } = s;
    const { changeAddress: _ca, ...withoutChangeAddress } = s;
    const { feeSompi: _fee, ...withoutFee } = s;
    const refused: Array<[string, any, string]> = [
      ["a contract request", { ...honest, purpose: "contract", autoFinalized: false }, "WALLET_SIGN_REQUEST_INVALID"],
      ["some inputs only", { ...honest, signInputs: [{ index: 0, sighashType: 1 }] }, "WALLET_SIGN_REQUEST_INVALID"],
      ["the inputs out of order", { ...honest, signInputs: [{ index: 1, sighashType: 1 }, { index: 0, sighashType: 1 }] }, "WALLET_SIGN_REQUEST_INVALID"],
      ["an input asked twice", { ...honest, signInputs: [{ index: 0, sighashType: 1 }, { index: 0, sighashType: 1 }] }, "WALLET_SIGN_REQUEST_INVALID"],
      ["an input that does not exist", { ...honest, signInputs: [...honest.signInputs, { index: 2, sighashType: 1 }] }, "WALLET_SIGN_REQUEST_INVALID"],
      ["not finalized by the wallet", { ...honest, autoFinalized: false }, "WALLET_SIGN_REQUEST_INVALID"],
      ["another public key", { ...honest, publicKey: xOnlyOf(KEY_THIEF) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["no summary", { ...honest, summary: undefined }, "MAINNET_SUMMARY_REQUIRED"],
      ["a summary without its outputs", { ...honest, summary: withoutOutputs }, "WALLET_SUMMARY_MISMATCH"],
      ["a summary without the change address", { ...honest, summary: withoutChangeAddress }, "WALLET_SUMMARY_MISMATCH"],
      ["a summary without the fee", { ...honest, summary: withoutFee }, "WALLET_SUMMARY_MISMATCH"],
      ["version 1", { ...honest, txJsonString: forged(p.json, (tx) => (tx.version = 1)) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["a lock time", { ...honest, txJsonString: forged(p.json, (tx) => (tx.lockTime = "1")) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["a payload", { ...honest, txJsonString: forged(p.json, (tx) => (tx.payload = "00")) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["a relative lock", { ...honest, txJsonString: forged(p.json, (tx) => (tx.inputs[0].sequence = "1")) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["two signature operations", { ...honest, txJsonString: forged(p.json, (tx) => (tx.inputs[0].sigOpCount = 2)) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["a compute budget", { ...honest, txJsonString: forged(p.json, (tx) => (tx.inputs[0].computeBudget = 1)) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["a covenant binding", { ...honest, txJsonString: forged(p.json, (tx) => (tx.outputs[0].covenant = { authorizingInput: 0, covenantId: "cc".repeat(32) })) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["a UTXO without an address", { ...honest, txJsonString: forged(p.json, (tx) => (tx.inputs[0].utxo.address = null)) }, "WALLET_SIGN_REQUEST_INVALID"],
      ["an input address of another network", { ...honest, txJsonString: forged(p.json, (tx) => (tx.inputs[0].utxo.address = addressOf(KEY_PAYER, "testnet-10"))) }, "WALLET_SIGN_REQUEST_INVALID"]
    ];
    for (const [what, request, code] of refused) {
      const { session, asked } = await sessionFor(p);
      expect(await settle(session.signTransaction(request)), what).toBe(code);
      expect(asked, what).toHaveLength(0);
    }
  });

  it("the payer's address is read too: a wallet whose account is no canonical P2PK address of the network is never asked to sign a payment", async () => {
    const p = payment("testnet-10");
    const bad = p.payer.slice(0, -1) + (p.payer.endsWith("q") ? "p" : "q");
    const wallet = countingKasware(bad, "kaspa_testnet_10");
    const session = await connectBrowserWallet("kasware", { networkId: "testnet-10", window: wallet.window });
    expect(await settle(session.signTransaction({ ...requestOf(p), address: bad, summary: undefined }))).toBe("WALLET_SIGN_REQUEST_INVALID");
    expect(wallet.asked).toHaveLength(0);
  });

  it("what the person asked for: another recipient, another amount, one payment more or less, a fee above the limit — refused; unreadable expectations refused", async () => {
    const p = payment("testnet-10");
    const cases: Array<[string, any]> = [
      ["another recipient", { payments: [{ address: p.thief, amountSompi: "700000000" }] }],
      ["another amount", { payments: [{ address: p.to, amountSompi: "699999999" }] }],
      ["one payment more", { payments: [{ address: p.to, amountSompi: "700000000" }, { address: p.to, amountSompi: "1" }] }],
      ["no payment", { payments: [] }],
      ["a fee above the limit", { maxFeeSompi: "9999" }],
      ["an expectation that is no address", { payments: [{ address: "kaspatest:nope", amountSompi: "700000000" }] }],
      ["an amount that is no sompi", { payments: [{ address: p.to, amountSompi: 7 }] }],
      ["payments that are no list", { payments: "all" }]
    ];
    for (const [what, expectation] of cases) {
      const { session, asked } = await sessionFor(p);
      expect(await settle(session.signTransaction(requestOf(p), { expect: expectation })), what).toBe("WALLET_SUMMARY_MISMATCH");
      expect(asked, what).toHaveLength(0);
    }
    const { session, asked } = await sessionFor(p);
    await session.signTransaction(requestOf(p), { expect: { payments: [{ address: p.to.toUpperCase(), amountSompi: "700000000" }], maxFeeSompi: "10000" } });
    expect(asked).toHaveLength(1);
  });
});

describe("R1-5 · the wallet is handed exactly what was checked (read once: no getter, proxy or later edit changes it)", () => {
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("a txJsonString getter that answers the honest text first and a forgery after: read once, the wallet gets the honest text", async () => {
    const p = payment("mainnet");
    const honest = requestOf(p);
    const forgery = forged(p.json, (tx) => (tx.outputs[0].scriptPublicKey = scriptPublicKeyOfAddress(p.thief)));
    let reads = 0;
    const tricky: any = { ...honest };
    Object.defineProperty(tricky, "txJsonString", {
      enumerable: true,
      get() {
        reads++;
        return reads === 1 ? honest.txJsonString : forgery;
      }
    });
    const { session, asked } = await sessionFor(p);
    await session.signTransaction(tricky);
    expect(reads).toBe(1);
    expect(asked).toHaveLength(1);
    expect(asked[0].txJsonString).toBe(honest.txJsonString);
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("getters on the summary, its outputs and the inputs to sign: each read once", async () => {
    const p = payment("mainnet");
    const honest = requestOf(p);
    const counts: Record<string, number> = {};
    const counted = (o: any, label: string) =>
      new Proxy(o, {
        get(target, key, receiver) {
          counts[`${label}.${String(key)}`] = (counts[`${label}.${String(key)}`] ?? 0) + 1;
          return Reflect.get(target, key, receiver);
        }
      });
    const tricky = counted(
      {
        ...honest,
        signInputs: counted(honest.signInputs.map((i, n) => counted({ ...i }, `input${n}`)), "signInputs"),
        summary: counted({ ...honest.summary!, outputs: counted(honest.summary!.outputs!.map((o, n) => counted({ ...o }, `output${n}`)), "outputs") }, "summary")
      },
      "request"
    );
    const { session, asked } = await sessionFor(p);
    await session.signTransaction(tricky);
    expect(asked).toHaveLength(1);
    const repeated = Object.entries(counts).filter(([key, n]) => n > 1 && !key.endsWith(".length") && !/Symbol/.test(key));
    expect(repeated, JSON.stringify(counts)).toEqual([]);
    expect(counts["request.txJsonString"]).toBe(1);
  });

  it("the request edited after the call started (while the wallet's account is re-read): the wallet gets what was checked", async () => {
    const p = payment("testnet-10");
    const request: any = { ...requestOf(p), signInputs: requestOf(p).signInputs.map((i) => ({ ...i })) };
    const { session, asked } = await sessionFor(p);
    const pending = session.signTransaction(request);
    request.txJsonString = forged(p.json, (tx) => (tx.outputs[0].scriptPublicKey = scriptPublicKeyOfAddress(p.thief)));
    request.signInputs[0].index = 5;
    request.summary = undefined;
    await pending;
    expect(asked).toHaveLength(1);
    expect(asked[0].txJsonString).toBe(p.json);
    expect(asked[0].options.signInputs).toEqual([
      { index: 0, sighashType: 1 },
      { index: 1, sighashType: 1 }
    ]);
  });

  it("a request that throws when read, or is no object: WALLET_SIGN_REQUEST_INVALID, never asked", async () => {
    const p = payment("testnet-10");
    const throwing = new Proxy(requestOf(p), {
      get(target, key) {
        if (key === "summary") throw new Error("boom");
        return Reflect.get(target, key);
      }
    });
    for (const bad of [throwing, null, "request", 42]) {
      const { session, asked } = await sessionFor(p);
      expect(await settle(session.signTransaction(bad as any))).toBe("WALLET_SIGN_REQUEST_INVALID");
      expect(asked).toHaveLength(0);
    }
  });
});

// ------------------------------------------------------------------------------------------ the Node side: the plan
describe("R1-5 · HardKAS (Node) holds the transaction it hands a wallet to the plan: inputs, every output, the change, the fee", () => {
  const planOf = (p: Payment): any => ({
    inputs: [
      { outpoint: { transactionId: "1".repeat(64), index: 0 }, address: p.payer, amountSompi: "600000000" },
      { outpoint: { transactionId: "2".repeat(64), index: 1 }, address: p.payer, amountSompi: "500000000" }
    ],
    outputs: [{ address: p.to, amountSompi: "700000000" }],
    change: { address: p.payer, amountSompi: "399990000" },
    estimatedFeeSompi: "10000"
  });
  const readingOf = (p: Payment) => {
    const r = readWalletPaymentTransaction({ txJsonString: p.json, networkId: p.network, payer: p.payer, txId: p.txId });
    if (!r.ok) throw new Error(r.why);
    return r.reading;
  };

  it("the plan's own transaction agrees; a consolidation (no outputs, the change back) and a sweep (the change elsewhere) agree too", () => {
    const p = payment("mainnet");
    expect(walletPaymentPlanIssue(readingOf(p), planOf(p))).toBeUndefined();
    const sweep = payment("mainnet", { outputs: [[addressOf(KEY_TO, "mainnet"), 1_099_990_000n]] });
    expect(walletPaymentPlanIssue(readingOf(sweep), { ...planOf(sweep), outputs: [], change: { address: sweep.to, amountSompi: "1099990000" } })).toBeUndefined();
    const consolidation = payment("mainnet", { outputs: [[addressOf(KEY_PAYER, "mainnet"), 1_099_990_000n]] });
    expect(walletPaymentPlanIssue(readingOf(consolidation), { ...planOf(consolidation), outputs: [], change: { address: consolidation.payer, amountSompi: "1099990000" } })).toBeUndefined();
  });

  it("anything the plan does not say: another recipient, amount, an extra or a missing output, another change, fee or input — an issue", () => {
    const p = payment("mainnet");
    const plan = planOf(p);
    const reading = readingOf(p);
    const differs: Array<[string, any]> = [
      ["another recipient", { ...plan, outputs: [{ address: p.thief, amountSompi: "700000000" }] }],
      ["another amount", { ...plan, outputs: [{ address: p.to, amountSompi: "700000001" }] }],
      ["one output more in the plan", { ...plan, outputs: [...plan.outputs, { address: p.thief, amountSompi: "1" }] }],
      ["no change in the plan", { ...plan, change: undefined }],
      ["another change address", { ...plan, change: { address: p.thief, amountSompi: "399990000" } }],
      ["another change amount", { ...plan, change: { address: p.payer, amountSompi: "399990001" } }],
      ["another fee", { ...plan, estimatedFeeSompi: "9999" }],
      ["an unreadable fee", { ...plan, estimatedFeeSompi: "ten" }],
      ["another input amount", { ...plan, inputs: [{ ...plan.inputs[0], amountSompi: "600000001" }, plan.inputs[1]] }],
      ["the inputs in another order", { ...plan, inputs: [plan.inputs[1], plan.inputs[0]] }],
      ["one input fewer", { ...plan, inputs: [plan.inputs[0]] }],
      ["an output address that is no address", { ...plan, outputs: [{ address: "kaspa:nope", amountSompi: "700000000" }] }]
    ];
    for (const [what, other] of differs) expect(walletPaymentPlanIssue(reading, other), what).toBeDefined();
  });
});
