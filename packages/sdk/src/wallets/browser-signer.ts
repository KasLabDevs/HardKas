import { parseJsonKeepingNumbers } from "./canonical-json.js";
import { walletRefusal } from "./errors.js";
import { MAINNET_WALLET_SIGNING_ENABLED, addressNetworkFamily, isMainnetName, isMainnetRunReadOnlyHere, networkFamilyOf, walletNetworkIdOf } from "./networks.js";
import { checkWalletSignedTransaction, type WalletSignatureCheck } from "./signed-transaction-check.js";
import { normalizeWalletMessageSignature, type WalletMessageSignature } from "./message-signature.js";
import { readWalletPaymentTransaction, type WalletPaymentReading, type WalletSummaryOutput } from "./wallet-transaction.js";
import { decodeWalletAddress } from "./kaspa-address.js";

/*
 * R3-C · the browser wallet signer: HardKAS never holds the user's key. HardKAS (Node: wallet-payments.ts,
 * covenants.ts) builds the transaction and says which inputs the wallet signs; this module, which a page loads, asks the
 * wallet to sign exactly those (SIGHASH_ALL) and checks what comes back; HardKAS then verifies every signature against
 * the key it expects over its own signature hash, assembles the final unlock of contract inputs, sends and records.
 * BROWSER-SAFE: no Node import, no Node global; it touches only the `window.<wallet>` object the extension injects.
 *
 * What each wallet is asked, and what was verified against the REAL extensions on Testnet-10 on 21-nov-2026 with the probe
 * page (dev server, /wallet-probe): KasWare 0.11.6, Kaspire and Kastle.
 *  - KasWare and Kaspire: `signPskt` takes ONE object — KasWare `{ txJsonString, options: { signInputs: [{ index,
 *    sighashType: 1 }] } }`, Kaspire the same plus `sender`; the two-argument form crashes inside KasWare. VERIFIED for a
 *    payment on both: the signatures checked here and by HardKAS (every one against the address's key), KasWare's sent and
 *    accepted. Contract inputs ask for `options.autoFinalized: false` (the wallet returns the bare `41 <64-byte signature>
 *    01`; HardKAS assembles the unlock); a contract spend was not part of the 21-nov run.
 *  - Kastle has no signPskt (VERIFIED: its methods live on the prototype of a class instance). HardKAS calls its own
 *    `signTx(networkId, txJson, scripts)` — forbole/kastle 2.63.2 (commit 2aba91b6, api/browser.ts) — with the session's
 *    network, the same JSON and one `{ inputIndex, signType: "All" }` per input HardKAS chose; Kastle answers the signed
 *    transaction's safe JSON (a string), checked like the others. STILL UNVERIFIED against the extension until the probe
 *    is run again with Kastle. Per its source: signTx refuses any transaction that is not version 0 unless it decodes as a
 *    KCC-20 transfer of its own pieces (api/background/handlers/kaspa/signTx.ts), so a version-1 payment and every contract
 *    request are refused here before Kastle is asked; when HardKAS's options leave inputs unsigned, Kastle signs every
 *    other input its key owns too (lib/wallet/sign-script.ts), which the check below refuses as a change; a Ledger account
 *    refuses sign-only requests.
 *  - `txJsonString` is the SDK's safe JSON of the unsigned transaction HardKAS built, never hand-rolled.
 *  - before every signature request the wallet's active address and network are read again and must be the session's;
 *    `accountsChanged` (payload an array or `{ address }`) or `networkChanged` to anything else drops the session.
 *  - the network: each wallet's own `getNetwork()` when it offers one — KasWare "kaspa_testnet_10" (and "" before it is
 *    connected, so it is read after the accounts), Kaspire and Kastle "testnet-10" (VERIFIED). A wallet that offers it is
 *    held to it: an answer HardKAS cannot read as Kaspa L1 is refused, another network is refused, mainnet always while
 *    MAINNET_WALLET_SIGNING_ENABLED is off (as in this release). Without it, Kaspire is read by its address prefix (which
 *    cannot tell one testnet from another) and Kastle by the id it was connected with (Kastle 2.63.2's connect() takes
 *    no network: only getNetwork() says it). KasWare must offer it.
 *  - Kaspire rejects at once when locked; the extension is looked up when asked (on a click), not only at page load.
 *  - signMessage (one argument) VERIFIED on all three: KasWare and Kastle answer 128 hex characters, Kaspire `{ address,
 *    publicKey, signedMessage, signature }`.
 *  - A wallet never broadcasts for HardKAS: no send / push / broadcast method of a wallet is ever called (Kastle's
 *    signAndBroadcastTx and sendKaspa included).
 *  - R1-5 (2026-12-07, ordered by the owner): before a wallet is asked, the request is read once into plain frozen data
 *    (a getter or a proxy cannot show one value to the checks and another to the wallet), a payment's transaction is
 *    read strictly from the very text the wallet is handed (wallet-transaction.ts) and the summary a person reviews is
 *    derived from it — every output, the change, the fee — and must match what the request states. On mainnet only a
 *    version-0 payment of every input, finalized by the wallet, with its full summary, is handed to a wallet. What the
 *    page cannot see: a page whose own code is compromised can hand the wallet whatever it likes; HardKAS (Node)
 *    rebuilds and re-checks the transaction before it signs or sends anything (wallet-payments.ts).
 */

export type BrowserWalletKind = "kasware" | "kastle" | "kaspire";
export const BROWSER_WALLET_KINDS: readonly BrowserWalletKind[] = ["kasware", "kastle", "kaspire"];

/** The schema of a request HardKAS hands a page for a wallet to sign. */
export const WALLET_SIGN_REQUEST_SCHEMA = "hardkas.walletSignRequest.v1";

/**
 * MA-11 · Human-readable transaction summary attached to a wallet sign request and verified before mainnet signing.
 * R1-5: for a payment it is derived from the transaction itself (`deriveWalletSignSummary`): `to` / `amountSompi` are its
 * first payment output, `changeAddress` / `changeSompi` its change (the last output, back to the payer, when it is not the
 * only one), `feeSompi` what the inputs hold above the outputs, `outputs` every output in order.
 */
export interface WalletSignSummary {
  readonly networkId: string;
  readonly from: string;
  readonly to?: string | undefined;
  readonly amountSompi?: string | undefined;
  readonly changeAddress?: string | undefined;
  readonly changeSompi?: string | undefined;
  readonly feeSompi?: string | undefined;
  readonly inputCount: number;
  readonly txId: string;
  /** R1-5 · every output of the transaction in order: required on mainnet, compared wherever it is stated. */
  readonly outputs?: ReadonlyArray<WalletSummaryOutput> | undefined;
}

const U64_TEXT = /^(?:0|[1-9]\d*)$/;

/** Formats a `WalletSignSummary` into clear multi-line text for human review prior to signing. */
export function formatWalletSignSummary(summary: WalletSignSummary): string {
  const lines = [
    `Network: ${summary.networkId}`,
    `From:    ${summary.from}`,
    ...(summary.to ? [`To:      ${summary.to}`] : []),
    ...(summary.amountSompi !== undefined ? [`Amount:  ${summary.amountSompi} sompi`] : []),
    ...(summary.feeSompi !== undefined ? [`Fee:     ${summary.feeSompi} sompi`] : []),
    ...(summary.changeSompi !== undefined ? [`Change:  ${summary.changeSompi} sompi${summary.changeAddress ? ` -> ${summary.changeAddress}` : ""}`] : []),
    `Inputs:  ${summary.inputCount}`,
    // R1-5: every output, read from the transaction itself
    ...(Array.isArray(summary.outputs) && summary.outputs.length > 0
      ? [`Outputs: ${summary.outputs.length}`, ...summary.outputs.map((o, i) => `  ${i + 1}. ${o.role === "change" ? "change " : "payment"} ${o.amountSompi} sompi -> ${o.address}`)]
      : []),
    `TxId:    ${summary.txId}`
  ];
  return lines.join("\n");
}

/**
 * R1-5 · the summary of a payment request derived from its transaction — the strict reading of the very text a wallet is
 * handed (wallet-transaction.ts) — never from what the request states of itself: the payer, every output in order (its
 * address, its amount, payment or change), the first payment as `to` / `amountSompi`, the change as `changeAddress` /
 * `changeSompi`, the fee, the number of inputs. `issue` says why the transaction cannot be read so.
 */
export function deriveWalletSignSummary(
  request: Pick<WalletSignRequest, "networkId" | "address" | "txJsonString" | "txId">
): { readonly summary: WalletSignSummary; readonly reading: WalletPaymentReading } | { readonly issue: string } {
  const read = readWalletPaymentTransaction({ txJsonString: request.txJsonString, networkId: request.networkId, payer: request.address, txId: request.txId });
  if (!read.ok) return { issue: read.why };
  const { reading } = read;
  const payment = reading.outputs.find((o) => o.role === "payment");
  const change = reading.outputs.find((o) => o.role === "change");
  const summary: WalletSignSummary = {
    networkId: request.networkId,
    from: reading.payer,
    ...(payment ? { to: payment.address, amountSompi: payment.amountSompi } : {}),
    ...(change ? { changeAddress: change.address, changeSompi: change.amountSompi } : {}),
    feeSompi: reading.feeSompi,
    inputCount: reading.inputs.length,
    txId: reading.txId,
    outputs: reading.outputs.map((o) => ({ address: o.address, amountSompi: o.amountSompi, role: o.role }))
  };
  return { summary, reading };
}

const shown = (v: unknown): string => (v === undefined ? "nothing" : JSON.stringify(v));

/**
 * R1-5 · a payment summary against the one derived from the transaction: on mainnet every field and every output must be
 * stated and equal; elsewhere every field stated must be equal (an older summary may leave some out).
 */
function paymentSummaryIssue(request: WalletSignRequest, s: WalletSignSummary): string | undefined {
  const derived = deriveWalletSignSummary(request);
  if ("issue" in derived) return `the transaction cannot be checked before signing: ${derived.issue}`;
  const d = derived.summary;
  const mainnet = isMainnetName(request.networkId);
  if (s.inputCount !== d.inputCount) return `summary.inputCount (${s.inputCount}) is not the transaction's ${d.inputCount} input(s)`;
  for (const field of ["to", "amountSompi", "changeAddress", "changeSompi", "feeSompi"] as const) {
    const stated = s[field];
    if (stated === undefined && !mainnet) continue;
    if (stated !== d[field]) return `summary.${field} (${shown(stated)}) is not what the transaction does (${shown(d[field])})`;
  }
  const outputs = s.outputs;
  if (outputs === undefined) return mainnet ? "summary.outputs is missing: on mainnet every output is shown before a wallet signs" : undefined;
  if (!Array.isArray(outputs) || outputs.length !== d.outputs!.length) {
    return `summary.outputs lists ${Array.isArray(outputs) ? outputs.length : "no"} output(s); the transaction has ${d.outputs!.length}`;
  }
  for (const [j, o] of d.outputs!.entries()) {
    const t = outputs[j];
    if (!t || typeof t !== "object" || t.address !== o.address || t.amountSompi !== o.amountSompi || t.role !== o.role) {
      return `summary.outputs[${j}] is not the transaction's output ${j} (${o.role} ${o.amountSompi} sompi -> ${o.address})`;
    }
  }
  return undefined;
}

/**
 * Validates that `request.summary` is well-formed and matches `request` (`txId`, `networkId`, `address`, inputs and
 * outputs). R1-5: a payment's summary is compared with the one derived from its transaction (`deriveWalletSignSummary`):
 * every recipient, amount, the change, its address and the fee; on mainnet all of them and every output must be stated.
 * Returns `undefined` when valid or a concise mismatch reason string.
 */
export function validateWalletSignSummary(request: WalletSignRequest): string | undefined {
  const s = request.summary;
  if (!s || typeof s !== "object" || Array.isArray(s)) return "summary must be an object";
  if (typeof s.networkId !== "string" || walletNetworkIdOf(s.networkId) !== walletNetworkIdOf(request.networkId)) {
    return "summary.networkId does not match request.networkId";
  }
  if (s.from !== request.address) return "summary.from does not match request.address";
  if (s.txId !== request.txId) return "summary.txId does not match request.txId";
  if (!Number.isInteger(s.inputCount) || s.inputCount <= 0) return "summary.inputCount must be a positive integer";
  const decimal = (v: unknown) => typeof v === "string" && U64_TEXT.test(v);
  if (s.amountSompi !== undefined && !decimal(s.amountSompi)) return "summary.amountSompi must be canonical decimal sompi";
  if (s.changeSompi !== undefined && !decimal(s.changeSompi)) return "summary.changeSompi must be canonical decimal sompi";
  if (s.feeSompi !== undefined && !decimal(s.feeSompi)) return "summary.feeSompi must be canonical decimal sompi";
  if (request.purpose === "payment") return paymentSummaryIssue(request, s);
  try {
    const parsed = parseJsonKeepingNumbers(request.txJsonString) as any;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.inputs) || !Array.isArray(parsed.outputs)) {
      return "request.txJsonString cannot be inspected as a Kaspa transaction";
    }
    if (parsed.inputs.length !== s.inputCount) {
      return `summary.inputCount (${s.inputCount}) does not match tx.inputs.length (${parsed.inputs.length})`;
    }
  } catch {
    return "request.txJsonString is not valid JSON";
  }
  return undefined;
}

/** What HardKAS asks a wallet to sign (made by `prepareWalletPayment` or `sdk.covenants.walletDraftRequest`). */
export interface WalletSignRequest {
  readonly schema: typeof WALLET_SIGN_REQUEST_SCHEMA;
  /** A P2PK payment (every input the wallet's), or contract inputs of a v1 engine draft (the wallet signs its slots). */
  readonly purpose: "payment" | "contract";
  /** The HardKAS network id of the transaction ("simnet", "testnet-10", "devnet", or "mainnet" in Phase 2). */
  readonly networkId: string;
  /** The wallet address whose key signs. */
  readonly address: string;
  /** That address's x-only public key (hex): the key each signature is verified against. */
  readonly publicKey: string;
  /** The SDK's safe JSON of the unsigned transaction HardKAS built. */
  readonly txJsonString: string;
  readonly txId: string;
  /** Exactly the inputs the wallet signs, SIGHASH_ALL. */
  readonly signInputs: ReadonlyArray<{ readonly index: number; readonly sighashType: 1 }>;
  /** false for contract inputs: the wallet returns the bare signature push, HardKAS assembles the unlock. */
  readonly autoFinalized: boolean;
  /** The plan the transaction is built from (its contentHash). */
  readonly planArtifactId: string;
  /** Contract requests: the draft whose slots the signatures fill (its contentHash). */
  readonly draftContentHash?: string | undefined;
  /** MA-11 · Human-readable transaction summary verified before signing on mainnet. */
  readonly summary?: WalletSignSummary | undefined;
}

/**
 * R1-5 · what the person asked for, as the page knows it (what they typed), independent of the request: a request whose
 * transaction and summary were both changed agree with each other, never with this. Each payment (an output that does
 * not return to the payer as the change) must be one of `payments`, in order, the same address and amount, and nothing
 * more; the fee must not exceed `maxFeeSompi`. Payments only.
 */
export interface WalletSignExpectation {
  readonly payments?: ReadonlyArray<{ readonly address: string; readonly amountSompi: string | bigint }> | undefined;
  readonly maxFeeSompi?: string | bigint | undefined;
}

export interface WalletSignOptions {
  readonly expect?: WalletSignExpectation | undefined;
}

/** What a session hands back from a signature: the wallet's raw return and the structural check's result. */
export interface WalletSignedTransaction {
  readonly kind: BrowserWalletKind;
  readonly address: string;
  /** The wallet's return, as it came (hand it to HardKAS: completeWalletPayment / sdk.covenants.fillDraftFromWallet). */
  readonly returned: unknown;
  readonly check: WalletSignatureCheck;
}

/** What a session hands back from `signMessage`: the wallet's raw answer and its normalized signature (not yet verified). */
export interface WalletSignedMessage {
  readonly kind: BrowserWalletKind;
  readonly address: string;
  readonly message: string;
  readonly returned: unknown;
  readonly signature: WalletMessageSignature;
}

export interface BrowserWalletSession {
  readonly kind: BrowserWalletKind;
  readonly address: string;
  /** The HardKAS network id the session is for. */
  readonly networkId: string;
  /** How the wallet's network was established: its own answer, the id it was connected with, or its address prefix only. */
  readonly networkEvidence: "wallet" | "connect" | "address-prefix";
  /** The public key the wallet states, if it states one (informational: HardKAS verifies against the address's key). */
  readonly statedPublicKey?: string | undefined;
  /** false once the session was dropped (account or network changed, closed). */
  readonly active: boolean;
  readonly droppedReason?: string | undefined;
  /** Reads the wallet's active address and network again; refuses (and drops the session) when they are not the session's. */
  refresh(): Promise<void>;
  /**
   * Asks the wallet to sign exactly the request's inputs, then checks what came back (see the header). R1-5: when the
   * page knows what the person asked for, `options.expect` holds the transaction to it before the wallet is asked.
   */
  signTransaction(request: WalletSignRequest, options?: WalletSignOptions): Promise<WalletSignedTransaction>;
  /**
   * Asks the wallet to sign a text message (`signMessage(message)`, one argument) and normalizes its answer (one of the
   * three shapes of message-signature.ts). The signature is NOT verified here: verify it with
   * `verifyWalletMessageSignature` (a page's own kaspa-wasm) or, on the Node side, `verifyWalletMessage`.
   */
  signMessage(message: string): Promise<WalletSignedMessage>;
  /** Drops the session and its event listeners. */
  close(): void;
}

export interface ConnectBrowserWalletOptions {
  /**
   * The HardKAS network id the session must be on (the plan's network). Mainnet is refused before the wallet is touched
   * while MAINNET_WALLET_SIGNING_ENABLED is off (as in this release).
   */
  readonly networkId: string;
  /** Where the extension is injected (default: globalThis, read when connect is called). */
  readonly window?: unknown;
  /** Called once when the session is dropped by the wallet (account or network changed). */
  readonly onDropped?: ((reason: string) => void) | undefined;
}

type Provider = Record<string, any>;

const mainnetRefusal = (where: string) =>
  walletRefusal(
    "MAINNET_SIGNING_DISABLED",
    `${where}: mainnet signing is disabled in this HardKAS release (every path refuses it, a browser wallet's included). Nothing was asked of the wallet.`
  );

/**
 * forbole/kastle 2.63.2 (api/background/background-service.ts): a request handler that rejects with anything but an
 * Error reaches the page as "Unknown error". Its sign popup rejects with strings ("User denied" on Cancel, "Failed to
 * sign transaction: …") and its timeout with an object, so Kastle's answer cannot say which one happened (TN10, 21-nov).
 */
const KASTLE_OPAQUE_ERROR = "Unknown error";

const rejected = (kind: BrowserWalletKind, what: string, e: unknown) => {
  const said = String((e as any)?.message ?? e).slice(0, 300);
  const why =
    kind === "kastle" && said === KASTLE_OPAQUE_ERROR
      ? "Kastle answers this same text when its popup is declined, when its popup fails to sign and when its request expires: it does not say which"
      : "a locked wallet or a declined popup refuses at once";
  return walletRefusal("WALLET_REQUEST_REJECTED", `${kind} refused ${what}: ${said} (${why}). Nothing was signed.`, { kind });
};

function providerOf(kind: BrowserWalletKind, win: unknown): Provider | undefined {
  const w = (win ?? globalThis) as Record<string, unknown>;
  const p = w?.[kind];
  return p && (typeof p === "object" || typeof p === "function") ? (p as Provider) : undefined;
}

/** The wallets whose extension is injected now (call it on a click: an extension may inject after the page loaded). */
export function detectBrowserWallets(win?: unknown): BrowserWalletKind[] {
  return BROWSER_WALLET_KINDS.filter((k) => providerOf(k, win) !== undefined);
}

/** The method names an injected object offers, its prototype chain's included (Kastle's are all on its class's prototype). */
function methodNamesOf(p: Provider): string[] {
  const names = new Set<string>();
  for (let o: any = p; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const n of Object.getOwnPropertyNames(o)) {
      if (n === "constructor") continue;
      try {
        if (typeof (p as any)[n] === "function") names.add(n);
      } catch {
        /* a property that throws when read is no method */
      }
    }
  }
  return [...names].sort();
}

/** The method names a wallet's injected object offers (what the probe page shows). */
export function describeBrowserWallet(kind: BrowserWalletKind, win?: unknown): string[] | undefined {
  const p = providerOf(kind, win);
  return p ? methodNamesOf(p) : undefined;
}

/** How HardKAS asks a wallet to sign a request: the method and its arguments, exactly as the session passes them. */
export interface WalletSignCall {
  readonly method: "signPskt" | "signTx";
  readonly args: readonly unknown[];
}

/**
 * The call a session makes to have `request` signed by `kind` at `address` (see the header): KasWare and Kaspire
 * `signPskt` with ONE object (Kaspire's with `sender`), Kastle `signTx(networkId, txJson, scripts)`. Nothing is checked
 * here (the session checks before it calls); the probe page shows it.
 */
export function walletSignCallOf(kind: BrowserWalletKind, request: WalletSignRequest, address: string): WalletSignCall {
  const indexes = request.signInputs.map((i) => i.index);
  if (kind === "kastle") {
    return { method: "signTx", args: [walletNetworkIdOf(request.networkId) ?? request.networkId, request.txJsonString, indexes.map((inputIndex) => ({ inputIndex, signType: "All" }))] };
  }
  const arg: Record<string, unknown> = {
    txJsonString: request.txJsonString,
    options: { signInputs: indexes.map((index) => ({ index, sighashType: 1 })), ...(request.autoFinalized === false ? { autoFinalized: false } : {}) }
  };
  if (kind === "kaspire") arg.sender = address;
  // ONE argument, always: the two-argument form crashes inside KasWare
  return { method: "signPskt", args: [arg] };
}

/** Kastle's own test (api/background/handlers/kaspa/utils.ts isCovenantTxJson): only a parseable version-0 transaction is not a covenant one. */
function isVersionZeroTxJson(txJson: string): boolean {
  try {
    return JSON.parse(txJson)?.version === 0;
  } catch {
    return false;
  }
}

/**
 * R1-5 · a request read once into plain frozen data: every field read exactly one time, the lists and the summary copied.
 * The checks and the wallet's call then use this copy only, so a getter or a proxy cannot answer one thing to a check and
 * another to the wallet. `networkId` is read first and kept even when a later field cannot be read, so that the mainnet
 * rules still decide first.
 */
interface WalletSignRequestSnapshot {
  readonly networkId: unknown;
  readonly request?: WalletSignRequest | undefined;
  readonly why?: string | undefined;
}

const MAX_SIGN_INPUTS = 100_000;

/** A summary copied field by field (each read once); a value that is no object is kept as it is, for the check to refuse. */
function copyOfSummary(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const s = raw as Record<string, unknown>;
  const fields = {
    networkId: s.networkId,
    from: s.from,
    to: s.to,
    amountSompi: s.amountSompi,
    changeAddress: s.changeAddress,
    changeSompi: s.changeSompi,
    feeSompi: s.feeSompi,
    inputCount: s.inputCount,
    txId: s.txId
  };
  const outputsRaw = s.outputs;
  let outputs: unknown = outputsRaw;
  if (Array.isArray(outputsRaw)) {
    const count = outputsRaw.length;
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_SIGN_INPUTS) throw new RangeError("summary.outputs has no readable length");
    const list: unknown[] = [];
    for (let i = 0; i < count; i++) {
      const o: unknown = outputsRaw[i];
      if (o !== null && typeof o === "object") {
        const e = o as Record<string, unknown>;
        list.push(Object.freeze({ address: e.address, amountSompi: e.amountSompi, role: e.role }));
      } else {
        list.push(o);
      }
    }
    outputs = Object.freeze(list);
  } else if (outputsRaw !== undefined && outputsRaw !== null && typeof outputsRaw === "object") {
    outputs = Object.freeze({}); // not a list: refused by the check, never read again
  }
  return Object.freeze({ ...fields, ...(outputs !== undefined ? { outputs } : {}) });
}

function snapshotOfRequest(request: unknown): WalletSignRequestSnapshot {
  let networkId: unknown;
  try {
    if (request === null || typeof request !== "object") return { networkId: undefined, why: "it is not an object" };
    const r = request as Record<string, unknown>;
    networkId = r.networkId;
    const schema = r.schema;
    const purpose = r.purpose;
    const address = r.address;
    const publicKey = r.publicKey;
    const txJsonString = r.txJsonString;
    const txId = r.txId;
    const signInputsRaw = r.signInputs;
    const autoFinalized = r.autoFinalized;
    const planArtifactId = r.planArtifactId;
    const draftContentHash = r.draftContentHash;
    const summaryRaw = r.summary;
    if (!Array.isArray(signInputsRaw)) return { networkId, why: "its signInputs is not a list" };
    const count = signInputsRaw.length;
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_SIGN_INPUTS) return { networkId, why: "its signInputs has no readable length" };
    const signInputs: unknown[] = [];
    for (let i = 0; i < count; i++) {
      const entry: unknown = signInputsRaw[i];
      if (entry !== null && typeof entry === "object") {
        const e = entry as Record<string, unknown>;
        signInputs.push(Object.freeze({ index: e.index, sighashType: e.sighashType }));
      } else {
        signInputs.push(entry);
      }
    }
    const summary = summaryRaw === undefined ? undefined : copyOfSummary(summaryRaw);
    const copy = {
      schema,
      purpose,
      networkId,
      address,
      publicKey,
      txJsonString,
      txId,
      signInputs: Object.freeze(signInputs),
      autoFinalized,
      planArtifactId,
      ...(draftContentHash !== undefined ? { draftContentHash } : {}),
      ...(summary !== undefined ? { summary } : {})
    };
    return { networkId, request: Object.freeze(copy) as unknown as WalletSignRequest };
  } catch {
    return { networkId, why: "reading it threw" };
  }
}

/** R1-5 · `options.expect` read once into plain data (`why` when it cannot be read). */
interface ExpectationSnapshot {
  readonly payments?: ReadonlyArray<{ readonly address: unknown; readonly amountSompi: unknown }> | undefined;
  readonly maxFeeSompi?: unknown;
  readonly why?: string | undefined;
}

function snapshotOfExpectation(options: unknown): ExpectationSnapshot | undefined {
  if (options === undefined) return undefined;
  try {
    if (options === null || typeof options !== "object") return { why: "the options are not an object" };
    const expect: unknown = (options as Record<string, unknown>).expect;
    if (expect === undefined) return undefined;
    if (expect === null || typeof expect !== "object") return { why: "options.expect is not an object" };
    const e = expect as Record<string, unknown>;
    const paymentsRaw = e.payments;
    const maxFeeSompi = e.maxFeeSompi;
    let payments: Array<{ readonly address: unknown; readonly amountSompi: unknown }> | undefined;
    if (paymentsRaw !== undefined) {
      if (!Array.isArray(paymentsRaw)) return { why: "options.expect.payments is not a list" };
      const count = paymentsRaw.length;
      if (!Number.isSafeInteger(count) || count < 0 || count > MAX_SIGN_INPUTS) return { why: "options.expect.payments has no readable length" };
      payments = [];
      for (let i = 0; i < count; i++) {
        const entry: unknown = paymentsRaw[i];
        const o = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : undefined;
        payments.push(Object.freeze({ address: o?.address, amountSompi: o?.amountSompi }));
      }
    }
    return Object.freeze({ ...(payments ? { payments: Object.freeze(payments) } : {}), ...(maxFeeSompi !== undefined ? { maxFeeSompi } : {}) });
  } catch {
    return { why: "reading the options threw" };
  }
}

/** An amount in sompi as its canonical decimal text (a bigint or that text), or undefined. */
function sompiTextOf(v: unknown): string | undefined {
  if (typeof v === "bigint") return v >= 0n && v <= 0xffffffffffffffffn ? v.toString() : undefined;
  if (typeof v === "string" && /^(?:0|[1-9]\d{0,19})$/.test(v) && BigInt(v) <= 0xffffffffffffffffn) return v;
  return undefined;
}

/** R1-5 · the transaction against what the person asked for (see WalletSignExpectation); undefined when it agrees. */
function expectationIssue(request: WalletSignRequest, e: ExpectationSnapshot): string | undefined {
  if (e.why !== undefined) return e.why;
  if (request.purpose !== "payment") return "an expectation applies to a payment only";
  const derived = deriveWalletSignSummary(request);
  if ("issue" in derived) return derived.issue;
  const payments = derived.reading.outputs.filter((o) => o.role === "payment");
  if (e.payments !== undefined) {
    if (e.payments.length !== payments.length) return `the transaction makes ${payments.length} payment(s) and ${e.payments.length} were asked for`;
    for (const [j, o] of payments.entries()) {
      const want = e.payments[j]!;
      const address = typeof want.address === "string" ? want.address.trim().toLowerCase() : undefined;
      const amount = sompiTextOf(want.amountSompi);
      if (address === undefined || decodeWalletAddress(address) === undefined) return `the recipient asked for in payment ${j} is not a Kaspa address`;
      if (amount === undefined) return `the amount asked for in payment ${j} is not an amount in sompi`;
      if (o.address !== address || o.amountSompi !== amount) return `payment ${j} sends ${o.amountSompi} sompi to ${o.address}, and ${amount} sompi to ${address} was asked for`;
    }
  }
  if (e.maxFeeSompi !== undefined) {
    const max = sompiTextOf(e.maxFeeSompi);
    if (max === undefined) return "the maximum fee asked for is not an amount in sompi";
    if (BigInt(derived.reading.feeSompi) > BigInt(max)) return `the fee is ${derived.reading.feeSompi} sompi, above the ${max} sompi allowed`;
  }
  return undefined;
}

const invalidRequest = (kind: BrowserWalletKind, why: string) =>
  walletRefusal("WALLET_SIGN_REQUEST_INVALID", `${kind}.signTransaction: ${why}. Nothing was asked of the wallet.`, { kind });

/**
 * R1-5 · the transaction a wallet would be handed, checked before it is asked (`request` is the session's frozen copy,
 * its network and address already the session's):
 *  - a payment's transaction is read strictly (wallet-transaction.ts): every input the payer's, every output a standard
 *    address of the network, the fee not negative, and on mainnet nothing but a version-0 payment as HardKAS builds it;
 *  - the inputs to sign exist in the transaction, each asked once;
 *  - on mainnet: a payment only, every input signed (0 to n-1, in order), finalized by the wallet, the key the payer's.
 * The summary is compared afterwards, with the one derived from the same text (validateWalletSignSummary).
 */
function checkTransactionBeforeSigning(request: WalletSignRequest, expected: string, kind: BrowserWalletKind): void {
  const mainnet = isMainnetName(expected);
  const indexes = request.signInputs.map((i) => i.index);
  if (new Set(indexes).size !== indexes.length) throw invalidRequest(kind, "the request asks for an input more than once");
  if (request.purpose === "payment") {
    const read = readWalletPaymentTransaction({ txJsonString: request.txJsonString, networkId: expected, payer: request.address, txId: request.txId });
    if (!read.ok) throw invalidRequest(kind, `the payment's transaction cannot be checked before a wallet signs it: ${read.why}`);
    const count = read.reading.inputs.length;
    if (indexes.some((i) => i >= count)) throw invalidRequest(kind, `the request asks for an input the transaction does not have (it has ${count})`);
    if (mainnet) {
      if (indexes.length !== count || indexes.some((i, n) => i !== n)) throw invalidRequest(kind, "on mainnet every input of a payment is signed, in order (0 to n-1)");
      if (request.autoFinalized !== true) throw invalidRequest(kind, "on mainnet a payment is finalized by the wallet (autoFinalized true)");
      if (request.publicKey !== read.reading.payerKey) throw invalidRequest(kind, "the request's publicKey is not the key of its address");
    }
    return;
  }
  if (mainnet) throw invalidRequest(kind, "on mainnet a wallet is handed HardKAS payments only, and this is a contract request");
  if (request.purpose !== "contract") throw invalidRequest(kind, `the request's purpose ${JSON.stringify(String(request.purpose))} is neither payment nor contract`);
  let inputCount = -1;
  try {
    const parsed = parseJsonKeepingNumbers(request.txJsonString) as { inputs?: unknown };
    if (Array.isArray(parsed?.inputs)) inputCount = parsed.inputs.length;
  } catch {
    inputCount = -1;
  }
  if (inputCount < 0) throw invalidRequest(kind, "its transaction is not one HardKAS can read");
  if (indexes.some((i) => i >= inputCount)) throw invalidRequest(kind, `the request asks for an input the transaction does not have (it has ${inputCount})`);
}

/** The first address of an accounts answer or event payload (an array, `{ address }`, or a string). */
function addressIn(payload: unknown): string | undefined {
  const v = Array.isArray(payload) ? payload[0] : payload && typeof payload === "object" ? (payload as any).address : payload;
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

async function call<T>(kind: BrowserWalletKind, what: string, f: () => Promise<T> | T): Promise<T> {
  try {
    return await f();
  } catch (e) {
    throw rejected(kind, what, e);
  }
}

/** What a read of the wallet gives: its active address and, when it offers getNetwork(), its own network answer. */
interface WalletState {
  readonly address: string | undefined;
  readonly network: unknown;
  /** The wallet offers getNetwork() and was asked: it is then held to its answer. */
  readonly saysNetwork: boolean;
}

/**
 * The wallet's active address and, where it says one (getNetwork), its network, read without a popup where the wallet
 * allows. KasWare must offer getNetwork; Kaspire and Kastle are asked when they offer it (both did on 21-nov-2026).
 */
async function readState(kind: BrowserWalletKind, p: Provider, connected: boolean): Promise<WalletState> {
  let address: string | undefined;
  if (kind === "kastle") {
    if (typeof p.getAccount !== "function") throw unavailable(kind, "getAccount", p);
    address = addressIn(await call(kind, "to give its account", () => p.getAccount()));
  } else {
    const accountsMethod = connected ? "getAccounts" : "requestAccounts";
    if (typeof p[accountsMethod] !== "function") throw unavailable(kind, accountsMethod, p);
    address = addressIn(await call(kind, connected ? "to give its active account" : "the connection", () => p[accountsMethod]()));
  }
  // read after the accounts: KasWare answers "" before it is connected
  if (typeof p.getNetwork !== "function") {
    if (kind === "kasware") throw unavailable(kind, "getNetwork", p);
    return { address, network: undefined, saysNetwork: false };
  }
  const network = await call(kind, "to give its network", () => p.getNetwork());
  return { address, network, saysNetwork: true };
}

const unavailable = (kind: BrowserWalletKind, method: string, p: Provider) =>
  walletRefusal(
    "WALLET_METHOD_UNAVAILABLE",
    `${kind} offers no ${method}() (its object has: ${methodNamesOf(p).join(", ") || "no method"}). HardKAS cannot ask it this way. Nothing was signed.`,
    { kind, method }
  );

/**
 * The session's network from the wallet's state, refused when it is mainnet (while MAINNET_WALLET_SIGNING_ENABLED is
 * off, as in this release), unknown, or not the one expected.
 */
function settleNetwork(kind: BrowserWalletKind, address: string, state: WalletState, expected: string): BrowserWalletSession["networkEvidence"] {
  const { network } = state;
  const family = addressNetworkFamily(address);
  if (!MAINNET_WALLET_SIGNING_ENABLED && (family === "mainnet" || isMainnetName(network))) {
    throw mainnetRefusal(`${kind} is on mainnet (${String(network ?? address)})`);
  }
  if (family === undefined) {
    throw walletRefusal("WALLET_NETWORK_UNKNOWN", `${kind}'s active address ${address} is not a Kaspa L1 address HardKAS can read. Nothing was signed.`, { kind, address });
  }
  const expectedFamily = networkFamilyOf(expected);
  if (family !== expectedFamily) {
    throw walletRefusal("WALLET_NETWORK_MISMATCH", `${kind}'s active address ${address} is a ${family} address; the transaction is for ${expected}. Nothing was signed.`, { kind, address, expected });
  }
  // a wallet that says its network is held to it (KasWare always; Kaspire and Kastle when they offer getNetwork)
  if (state.saysNetwork) {
    const id = walletNetworkIdOf(network);
    if (id === undefined) {
      throw walletRefusal(
        "WALLET_NETWORK_UNKNOWN",
        `${kind} says it is on '${String(network)}', which HardKAS cannot read as a Kaspa L1 network (a wallet on an L2 keeps a Kaspa-looking address). Nothing was signed.`,
        { kind, network: String(network) }
      );
    }
    if (id !== walletNetworkIdOf(expected)) {
      throw walletRefusal("WALLET_NETWORK_MISMATCH", `${kind} is on ${id}; the transaction is for ${expected}. Switch the wallet's network. Nothing was signed.`, { kind, network: id, expected });
    }
    return "wallet";
  }
  // no getNetwork: Kastle by the id it was connected with, Kaspire by its address prefix only
  return kind === "kastle" ? "connect" : "address-prefix";
}

/**
 * Connects to a browser wallet for transactions on `options.networkId`: mainnet refused before the wallet is touched
 * while MAINNET_WALLET_SIGNING_ENABLED is off (as in this release); the extension looked up now; the connection asked (a
 * popup); the active address and network read and checked; the session dropped on `accountsChanged` / `networkChanged`.
 */
export async function connectBrowserWallet(kind: BrowserWalletKind, options: ConnectBrowserWalletOptions): Promise<BrowserWalletSession> {
  if (!MAINNET_WALLET_SIGNING_ENABLED && isMainnetName(options.networkId)) {
    throw mainnetRefusal(`connectBrowserWallet(${kind}, ${options.networkId})`);
  }
  const expected = walletNetworkIdOf(options.networkId);
  if (expected === undefined) {
    throw walletRefusal("WALLET_NETWORK_UNKNOWN", `'${options.networkId}' is not a Kaspa L1 network id HardKAS can sign for with a browser wallet. Nothing was asked of the wallet.`);
  }
  if (!BROWSER_WALLET_KINDS.includes(kind)) throw walletRefusal("WALLET_NOT_FOUND", `'${String(kind)}' is not a wallet HardKAS supports (${BROWSER_WALLET_KINDS.join(", ")}).`);
  const p = providerOf(kind, options.window);
  if (!p) throw walletRefusal("WALLET_NOT_FOUND", `no ${kind} extension is injected in this page (window.${kind} is undefined): install or unlock it, then try again.`, { kind });

  if (kind === "kastle") {
    if (typeof p.connect !== "function") throw unavailable(kind, "connect", p);
    await call(kind, "the connection", () => p.connect(expected));
  }
  const first = await readState(kind, p, false);
  if (!first.address) throw walletRefusal("WALLET_REQUEST_REJECTED", `${kind} gave no active account (locked, or the connection was declined). Nothing was signed.`, { kind });
  const address = first.address;
  const networkEvidence = settleNetwork(kind, address, first, expected);
  let statedPublicKey: string | undefined;
  if (kind === "kastle") {
    try {
      const a: any = await p.getAccount();
      if (typeof a?.publicKey === "string") statedPublicKey = a.publicKey;
    } catch {
      /* informational only */
    }
  } else if (typeof p.getPublicKey === "function") {
    try {
      const k = await p.getPublicKey();
      if (typeof k === "string") statedPublicKey = k;
    } catch {
      /* informational only */
    }
  }

  let active = true;
  let droppedReason: string | undefined;
  const listeners: Array<[string, (payload: unknown) => void]> = [];
  const off = () => {
    for (const [event, h] of listeners.splice(0)) {
      try {
        if (typeof p.removeListener === "function") p.removeListener(event, h);
        else if (typeof p.off === "function") p.off(event, h);
      } catch {
        /* a wallet that cannot remove a listener: the session is inactive anyway */
      }
    }
  };
  const drop = (reason: string) => {
    if (!active) return;
    active = false;
    droppedReason = reason;
    off();
    try {
      options.onDropped?.(reason);
    } catch {
      /* the page's callback never breaks the session's state */
    }
  };
  const listen = (event: string, h: (payload: unknown) => void) => {
    if (typeof p.on !== "function") return;
    try {
      p.on(event, h);
      listeners.push([event, h]);
    } catch {
      /* a wallet without events: the re-read before every request still holds */
    }
  };
  listen("accountsChanged", (payload) => {
    const now = addressIn(payload);
    if (now !== address) drop(`the wallet's account changed${now ? ` to ${now}` : " (locked or disconnected)"}`);
  });
  listen("networkChanged", (payload) => {
    const now = walletNetworkIdOf(typeof payload === "string" ? payload : (payload as any)?.network);
    if (now !== expected) drop(`the wallet's network changed to ${String((payload as any)?.network ?? payload)}`);
  });

  const accountChanged = (detail: string) =>
    walletRefusal("WALLET_ACCOUNT_CHANGED", `${kind}: ${detail}. The session was dropped: connect again. Nothing was signed.`, { kind, address });

  const refresh = async (): Promise<void> => {
    if (!active) throw accountChanged(droppedReason ?? "the session is closed");
    const now = await readState(kind, p, true);
    if (now.address !== address) {
      drop(`the wallet's active account is ${now.address ?? "none"}, the session's ${address}`);
      throw accountChanged(`the active account is ${now.address ?? "none (locked?)"}, not the session's ${address}`);
    }
    try {
      settleNetwork(kind, now.address, now, expected);
    } catch (e) {
      drop(`the wallet's network is no longer ${expected}`);
      throw e;
    }
  };

  const session: BrowserWalletSession = {
    kind,
    address,
    networkId: expected,
    networkEvidence,
    ...(statedPublicKey !== undefined ? { statedPublicKey } : {}),
    get active() {
      return active;
    },
    get droppedReason() {
      return droppedReason;
    },
    refresh,
    close: () => drop("closed"),
    async signTransaction(original: WalletSignRequest, options?: WalletSignOptions): Promise<WalletSignedTransaction> {
      // R1-5: the request (and what the person asked for) read ONCE into plain frozen data; every check below and the
      // wallet's call use those copies only
      const snapshot = snapshotOfRequest(original);
      const expectation = snapshotOfExpectation(options);
      // decided before the wallet is touched: mainnet policy, the request's network and address, inputs and sighash, the
      // transaction itself (R1-5), the summary
      if (!MAINNET_WALLET_SIGNING_ENABLED && isMainnetName(snapshot.networkId)) {
        throw mainnetRefusal(`${kind}.signTransaction`);
      }
      // P3b (confirmed by the owner, 2026-12-07): in a process under the read-only rule of `hardkas run` / `hardkas task`, no
      // wallet is asked to sign a mainnet transaction, whatever the request says its network is (a page is never under it)
      if ((isMainnetName(snapshot.networkId) || isMainnetName(expected)) && isMainnetRunReadOnlyHere()) {
        throw walletRefusal(
          "MAINNET_RUN_READ_ONLY",
          `${kind}.signTransaction: this process runs code \`hardkas run\` or \`hardkas task\` started, which reads mainnet only. A mainnet ` +
            "transaction is signed in the person's wallet outside it and sent with `hardkas tx send <signed.json>`. Nothing was asked of the wallet.",
          { kind }
        );
      }
      const request = snapshot.request;
      if (request === undefined || request.schema !== WALLET_SIGN_REQUEST_SCHEMA || typeof request.txJsonString !== "string" || request.signInputs.length === 0) {
        throw walletRefusal(
          "WALLET_SIGN_REQUEST_INVALID",
          `the request is not a HardKAS wallet sign request with at least one input to sign${snapshot.why ? ` (${snapshot.why})` : ""}. Nothing was asked of the wallet.`
        );
      }
      if (walletNetworkIdOf(request.networkId) !== expected) {
        throw walletRefusal("WALLET_NETWORK_MISMATCH", `the request is for ${String(request.networkId)}; this ${kind} session is for ${expected}. Nothing was asked of the wallet.`, { kind });
      }
      if (request.address !== address) throw accountChanged(`the request is for ${String(request.address)}, the session's account is ${address}`);
      if (request.signInputs.some((i) => !Number.isInteger(i?.index) || i.index < 0 || i.sighashType !== 1)) {
        throw walletRefusal("WALLET_SIGN_REQUEST_INVALID", "every input to sign is a non-negative index with sighashType 1 (SIGHASH_ALL). Nothing was asked of the wallet.");
      }
      checkTransactionBeforeSigning(request, expected, kind);
      if (isMainnetName(expected)) {
        if (!request.summary) {
          throw walletRefusal(
            "MAINNET_SUMMARY_REQUIRED",
            "A mainnet browser wallet signing request must include a verified human-readable transaction summary (`request.summary`). Nothing was asked of the wallet.",
            { kind }
          );
        }
        const summaryIssue = validateWalletSignSummary(request);
        if (summaryIssue) {
          throw walletRefusal(
            "WALLET_SUMMARY_MISMATCH",
            `Mainnet transaction summary mismatch (${summaryIssue}). Nothing was asked of the wallet.`,
            { kind }
          );
        }
      } else if (request.summary !== undefined) {
        const summaryIssue = validateWalletSignSummary(request);
        if (summaryIssue) {
          throw walletRefusal(
            "WALLET_SUMMARY_MISMATCH",
            `Transaction summary mismatch (${summaryIssue}). Nothing was asked of the wallet.`,
            { kind }
          );
        }
      }
      if (expectation !== undefined) {
        const expectationProblem = expectationIssue(request, expectation);
        if (expectationProblem !== undefined) {
          throw walletRefusal("WALLET_SUMMARY_MISMATCH", `The transaction is not what was asked for (${expectationProblem}). Nothing was asked of the wallet.`, { kind });
        }
      }
      if (kind === "kastle" && (request.purpose === "contract" || !isVersionZeroTxJson(request.txJsonString))) {
        // forbole/kastle api/background/handlers/kaspa/signTx.ts: a transaction that is not version 0 is a covenant one to
        // Kastle, refused unless it decodes as a KCC-20 transfer of the wallet's own pieces (a HardKAS draft never does)
        throw walletRefusal(
          "WALLET_COVENANT_SIGNING_UNSUPPORTED",
          `Kastle's signTx refuses ${request.purpose === "contract" ? "contract and covenant inputs" : "a transaction that is not version 0"} unless it is a KCC-20 transfer of its own pieces: HardKAS does not ask it. Plan a version-0 payment (the default), or use KasWare. Nothing was asked of the wallet.`,
          { kind }
        );
      }
      const signCall = walletSignCallOf(kind, { ...request, networkId: expected }, address);
      if (typeof p[signCall.method] !== "function") throw unavailable(kind, signCall.method, p);
      await refresh();
      const signInputs = request.signInputs.map((i) => ({ index: i.index, sighashType: 1 as const }));
      // called on the wallet's object (Kastle's methods use `this`); only signPskt or signTx, never a broadcast method
      const returned = await call(kind, "to sign", () => p[signCall.method](...signCall.args));
      // the account may have changed while the popup was open: nothing it returned is used then
      if (!active) throw accountChanged(droppedReason ?? "the session was dropped while the wallet was signing");
      await refresh();
      let check: WalletSignatureCheck;
      try {
        check = checkWalletSignedTransaction(request.txJsonString, returned, signInputs.map((i) => i.index));
      } catch (e) {
        // what the wallet returned stays readable on the refusal (non-enumerable: never logged by accident), for a probe
        if (e && typeof e === "object") Object.defineProperty(e, "walletReturned", { value: returned, enumerable: false });
        throw e;
      }
      return { kind, address, returned, check };
    },
    async signMessage(message: string): Promise<WalletSignedMessage> {
      if (typeof message !== "string" || message.length === 0) {
        throw walletRefusal("WALLET_SIGN_REQUEST_INVALID", "the message to sign is empty. Nothing was asked of the wallet.");
      }
      if (typeof p.signMessage !== "function") throw unavailable(kind, "signMessage", p);
      await refresh();
      const returned = await call(kind, "to sign the message", () => p.signMessage(message));
      if (!active) throw accountChanged(droppedReason ?? "the session was dropped while the wallet was signing");
      await refresh();
      let signature: WalletMessageSignature;
      try {
        signature = normalizeWalletMessageSignature(returned);
      } catch (e) {
        if (e && typeof e === "object") Object.defineProperty(e, "walletReturned", { value: returned, enumerable: false });
        throw e;
      }
      return { kind, address, message, returned, signature };
    }
  };
  return session;
}
