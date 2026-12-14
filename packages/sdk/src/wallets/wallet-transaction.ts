import { walletNetworkIdOf } from "./networks.js";
import { addressOfScriptPublicKey, decodeWalletAddress, type WalletAddressPrefix } from "./kaspa-address.js";

/*
 * R1-5 (2026-12-07, ordered by the owner) · the transaction of a payment request, read in a page before any wallet is
 * asked to sign it. BROWSER-SAFE: imports only its sibling browser modules, no Node global.
 *
 * A wallet signs whatever transaction it is handed, and the signature leaves HardKAS with it: a transaction with a
 * substituted recipient, an extra output or an altered amount can be broadcast by whoever holds it, even when HardKAS
 * later refuses to send it. So what a person reviews is derived here from the transaction itself — from the very text
 * the wallet is handed — never from a header or a summary the request states, and a request this reading cannot settle is
 * refused before the wallet is asked.
 *
 * The text is read strictly, as HardKAS writes it (kaspa-wasm's serializeToSafeJSON):
 *  - compact JSON that reads back to the same text: one spelling only (no duplicate key, no whitespace, no number another
 *    parser would round);
 *  - exactly the fields of a Kaspa transaction, of its inputs, their UTXO entries and its outputs, each of its type: an
 *    unsigned 64-bit amount as its decimal text, an index or a count as a number;
 *  - every input the payer's own: its UTXO's script is the P2PK script of the payer's key, its address the payer's (none
 *    at all is accepted off mainnet only), its signature script empty, each outpoint spent once;
 *  - every output pays a standard script (Schnorr or ECDSA P2PK, P2SH), whose address is encoded here for the network;
 *  - the fee is what the inputs hold above the outputs, never negative;
 *  - on mainnet, only a version-0 payment as HardKAS builds one: the native subnetwork, no gas, no payload, no lock time,
 *    sequence 0, one signature operation and no compute budget per input, no covenant anywhere. On simnet, devnet and the
 *    testnets, version 1, a lock time, a payload, sequences and covenant bindings stay possible, as the SDK builds them.
 * The last output is the change when it returns to the payer's own address and is not the only output; every other
 * output is a payment.
 */

/** One output of a payment as a person reviews it: where it pays, how much, and whether it is the change. */
export interface WalletSummaryOutput {
  readonly address: string;
  readonly amountSompi: string;
  /** "change": the last output, back to the payer's own address, when it is not the only one. "payment": any other. */
  readonly role: "payment" | "change";
}

/** What the strict reading of a payment request's transaction settles. */
export interface WalletPaymentReading {
  /** The HardKAS network id the request names ("mainnet", "testnet-10", "simnet", "devnet"). */
  readonly networkId: string;
  readonly mainnet: boolean;
  /** The payer: the request's address, every input's owner. */
  readonly payer: string;
  /** The payer's x-only public key (hex): every input's UTXO is the P2PK script of this key. */
  readonly payerKey: string;
  readonly txId: string;
  readonly version: number;
  readonly inputs: ReadonlyArray<{ readonly transactionId: string; readonly index: number; readonly amountSompi: string }>;
  readonly outputs: ReadonlyArray<WalletSummaryOutput>;
  readonly inputsTotalSompi: string;
  readonly outputsTotalSompi: string;
  /** What the inputs hold above the outputs: it goes to the miners. */
  readonly feeSompi: string;
}

export type WalletPaymentReadingResult =
  | { readonly ok: true; readonly reading: WalletPaymentReading }
  | { readonly ok: false; readonly why: string };

const MAX_TX_TEXT = 5 * 1024 * 1024;
const U64_MAX = 0xffffffffffffffffn;
const U64_TEXT = /^(?:0|[1-9][0-9]{0,19})$/;
const HEX32 = /^[0-9a-f]{64}$/;
const HEX_BYTES = /^(?:[0-9a-f]{2})*$/;
const NATIVE_SUBNETWORK = "0".repeat(40);

const TX_KEYS = ["id", "version", "inputs", "outputs", "subnetworkId", "lockTime", "gas", "storageMass", "payload"] as const;
const INPUT_KEYS = ["transactionId", "index", "sequence", "sigOpCount", "computeBudget", "signatureScript", "utxo"] as const;
const UTXO_KEYS = ["address", "amount", "scriptPublicKey", "blockDaaScore", "isCoinbase", "covenantId"] as const;
const OUTPUT_KEYS = ["value", "scriptPublicKey", "covenant"] as const;
const COVENANT_KEYS = ["authorizingInput", "covenantId"] as const;

class Unreadable {
  constructor(readonly why: string) {}
}

function fail(why: string): never {
  throw new Unreadable(why);
}

/** A value as a short quoted text for a refusal (never throws). */
function printable(v: unknown): string {
  try {
    const s = typeof v === "string" ? v : v === null ? "null" : v === undefined ? "nothing" : typeof v === "object" ? "an object" : String(v);
    return JSON.stringify(s.length > 80 ? `${s.slice(0, 80)}...` : s);
  } catch {
    return "a value that cannot be shown";
  }
}

function prefixOfNetwork(networkId: string): WalletAddressPrefix {
  if (networkId === "mainnet") return "kaspa";
  if (networkId === "simnet") return "kaspasim";
  if (networkId === "devnet") return "kaspadev";
  return "kaspatest";
}

/** A JSON object with exactly `keys` as its own fields (none missing, none more). */
function exactObject(v: unknown, where: string, keys: readonly string[]): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) fail(`${where} is not an object`);
  const own = Object.keys(v as object);
  const extra = own.filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !own.includes(k));
  if (extra.length > 0) fail(`${where} carries field(s) a HardKAS transaction does not: ${extra.slice(0, 5).join(", ")}`);
  if (missing.length > 0) fail(`${where} lacks ${missing.join(", ")}`);
  return v as Record<string, unknown>;
}

/** An unsigned 64-bit value written as its decimal text (the SDK's safe JSON writes every amount so). */
function u64Text(v: unknown, where: string): bigint {
  if (typeof v !== "string" || !U64_TEXT.test(v)) fail(`${where} is not an unsigned 64-bit value written as its decimal text (${printable(v)})`);
  const n = BigInt(v);
  if (n > U64_MAX) fail(`${where} exceeds an unsigned 64-bit value`);
  return n;
}

/** A whole number from 0 to `max`, written as a JSON number. */
function wholeNumber(v: unknown, where: string, max: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) fail(`${where} is not a whole number from 0 to ${max} (${printable(v)})`);
  return v;
}

function read(args: { readonly txJsonString: unknown; readonly networkId: unknown; readonly payer: unknown; readonly txId: unknown }): WalletPaymentReading {
  const networkId = walletNetworkIdOf(args.networkId);
  if (networkId === undefined) fail(`its network ${printable(args.networkId)} is not a Kaspa L1 network HardKAS signs for`);
  const mainnet = networkId === "mainnet";
  const prefix = prefixOfNetwork(networkId);
  const decodedPayer = decodeWalletAddress(args.payer);
  if (decodedPayer === undefined || decodedPayer.version !== 0 || decodedPayer.prefix !== prefix) {
    fail(`the payer ${printable(args.payer)} is not a Schnorr P2PK address of ${networkId}, written as its encoding gives it`);
  }
  const payer = args.payer as string;
  const payerScript = `000020${decodedPayer.payloadHex}ac`;
  const onlyOffMainnet = (what: string) => `${what} (on mainnet a wallet is handed only a version-0 payment as HardKAS builds it)`;

  const text = args.txJsonString;
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_TX_TEXT) fail("its transaction text is missing, empty or larger than 5 MB");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("its transaction text is not JSON");
  }
  if (JSON.stringify(parsed) !== text) {
    fail("its transaction text is not written as HardKAS writes it: compact JSON that reads back to the same text (each key once, no other spelling of a value)");
  }
  const tx = exactObject(parsed, "the transaction", TX_KEYS);
  if (typeof tx.id !== "string" || !HEX32.test(tx.id)) fail("the transaction's id is not 64 lower-case hex characters");
  if (tx.id !== args.txId) fail(`the transaction's id ${tx.id} is not the request's txId ${printable(args.txId)}`);
  const version = wholeNumber(tx.version, "the transaction's version", 0xffff);
  if (version !== 0 && (mainnet || version !== 1)) fail(mainnet ? onlyOffMainnet(`it is a version ${version} transaction`) : `it is a version ${version} transaction (HardKAS builds versions 0 and 1)`);
  if (tx.subnetworkId !== NATIVE_SUBNETWORK) fail(`its subnetwork ${printable(tx.subnetworkId)} is not the native one, a payment's`);
  if (tx.gas !== "0") fail(`it states gas ${printable(tx.gas)}; a payment states none`);
  const lockTime = u64Text(tx.lockTime, "its lock time");
  if (mainnet && lockTime !== 0n) fail(onlyOffMainnet("it states a lock time"));
  u64Text(tx.storageMass, "its storage mass");
  if (typeof tx.payload !== "string" || !HEX_BYTES.test(tx.payload)) fail("its payload is not lower-case hex");
  if (mainnet && tx.payload !== "") fail(onlyOffMainnet("it carries a payload"));
  if (!Array.isArray(tx.inputs) || tx.inputs.length === 0) fail("it spends no input");
  if (!Array.isArray(tx.outputs) || tx.outputs.length === 0) fail("it has no output");

  const spent = new Set<string>();
  let inputsTotal = 0n;
  const inputs = (tx.inputs as unknown[]).map((raw, i) => {
    const where = `input ${i}`;
    const input = exactObject(raw, where, INPUT_KEYS);
    if (typeof input.transactionId !== "string" || !HEX32.test(input.transactionId)) fail(`${where} names no outpoint transaction (64 lower-case hex characters)`);
    const index = wholeNumber(input.index, `${where}'s outpoint index`, 0xffffffff);
    const outpoint = `${input.transactionId}:${index}`;
    if (spent.has(outpoint)) fail(`${where} spends ${outpoint} a second time`);
    spent.add(outpoint);
    const sequence = u64Text(input.sequence, `${where}'s sequence`);
    const sigOpCount = wholeNumber(input.sigOpCount, `${where}'s signature operation count`, 0xff);
    const computeBudget = wholeNumber(input.computeBudget, `${where}'s compute budget`, 0xffff);
    if (mainnet && sequence !== 0n) fail(onlyOffMainnet(`${where} states sequence ${sequence} (a relative lock)`));
    if (mainnet && (sigOpCount !== 1 || computeBudget !== 0)) fail(onlyOffMainnet(`${where} states ${sigOpCount} signature operation(s) and compute budget ${computeBudget}, not one P2PK signature`));
    if (input.signatureScript !== "") fail(`${where} already carries a signature script; a request is unsigned`);
    const utxo = exactObject(input.utxo, `${where}'s UTXO entry`, UTXO_KEYS);
    const amount = u64Text(utxo.amount, `${where}'s amount`);
    if (utxo.scriptPublicKey !== payerScript) {
      fail(`${where} is not an output of the payer ${payer} (its script is not the P2PK script of the payer's key): a wallet is asked to sign its own inputs only`);
    }
    if (utxo.address !== payer && !(utxo.address === null && !mainnet)) fail(`${where} names address ${printable(utxo.address)}, not the payer's ${payer}`);
    u64Text(utxo.blockDaaScore, `${where}'s DAA score`);
    if (typeof utxo.isCoinbase !== "boolean") fail(`${where}'s coinbase flag is not true or false`);
    if (utxo.covenantId !== null && (mainnet || typeof utxo.covenantId !== "string" || !HEX32.test(utxo.covenantId))) {
      fail(mainnet ? onlyOffMainnet(`${where}'s UTXO carries a covenant id`) : `${where}'s covenant id is not 64 lower-case hex characters`);
    }
    inputsTotal += amount;
    return { transactionId: input.transactionId, index, amountSompi: amount.toString() };
  });

  let outputsTotal = 0n;
  const paid = (tx.outputs as unknown[]).map((raw, j) => {
    const where = `output ${j}`;
    const output = exactObject(raw, where, OUTPUT_KEYS);
    const value = u64Text(output.value, `${where}'s amount`);
    const address = addressOfScriptPublicKey(output.scriptPublicKey, prefix);
    if (address === undefined) fail(`${where} pays a script that is not a standard address of ${networkId} (${printable(output.scriptPublicKey)})`);
    if (output.covenant !== null) {
      if (mainnet) fail(onlyOffMainnet(`${where} binds a covenant`));
      const binding = exactObject(output.covenant, `${where}'s covenant binding`, COVENANT_KEYS);
      wholeNumber(binding.authorizingInput, `${where}'s authorizing input`, inputs.length - 1);
      if (typeof binding.covenantId !== "string" || !HEX32.test(binding.covenantId)) fail(`${where}'s covenant id is not 64 lower-case hex characters`);
    }
    outputsTotal += value;
    return { address, amountSompi: value.toString() };
  });
  if (inputsTotal > U64_MAX || outputsTotal > U64_MAX) fail("its amounts add up to more than an unsigned 64-bit value");
  if (outputsTotal > inputsTotal) fail(`its outputs pay ${outputsTotal} sompi and its inputs hold ${inputsTotal}: the fee would be negative`);
  const last = paid.length - 1;
  const outputs = paid.map((o, j): WalletSummaryOutput => ({ ...o, role: j === last && last > 0 && o.address === payer ? "change" : "payment" }));
  return {
    networkId,
    mainnet,
    payer,
    payerKey: decodedPayer.payloadHex,
    txId: tx.id,
    version,
    inputs,
    outputs,
    inputsTotalSompi: inputsTotal.toString(),
    outputsTotalSompi: outputsTotal.toString(),
    feeSompi: (inputsTotal - outputsTotal).toString()
  };
}

/**
 * The strict reading of a payment request's transaction (see the header): `txJsonString` is the very text a wallet would
 * be handed, `networkId` and `payer` the request's network and address, `txId` the id the request states. Never throws:
 * a request it cannot settle comes back with the reason.
 */
export function readWalletPaymentTransaction(args: {
  readonly txJsonString: unknown;
  readonly networkId: unknown;
  readonly payer: unknown;
  readonly txId: unknown;
}): WalletPaymentReadingResult {
  try {
    return { ok: true, reading: read(args) };
  } catch (e) {
    return { ok: false, why: e instanceof Unreadable ? e.why : "its transaction could not be read" };
  }
}
