import { HardkasError, MAINNET_WALLET_SIGNING_ENABLED, assertMainnetTransactionsDisabled, canonicalSompiOf, declaredNetworkIdOf, isMainnetNetworkId, kaspaSighashInputsFromWasm, loadManagedKaspaWasmSync, verifyKaspaInputSignature } from "@hardkas/core";
import { CURRENT_HASH_VERSION, calculateContentHash, decodeKaspaAddress, type SignedTxArtifact, type TxPlanArtifact } from "@hardkas/artifacts";
import { StaticSignatureScriptAuthorizer, signTxPlanArtifact, type TxInputAuthorizer } from "@hardkas/accounts";
import type { Hardkas } from "../index.js";
import { isAuthoredPlan } from "../plan-authorship.js";
import { WALLET_SIGN_REQUEST_SCHEMA, deriveWalletSignSummary, validateWalletSignSummary, type WalletSignRequest, type WalletSignSummary } from "./browser-signer.js";
import { WalletSignerError } from "./errors.js";
import { decodeWalletAddress } from "./kaspa-address.js";
import { addressNetworkFamily, networkFamilyOf } from "./networks.js";
import { checkWalletSignedTransaction, type WalletSignatureCheck } from "./signed-transaction-check.js";
import { verifyWalletMessageSignature, type WalletMessageSignature } from "./message-signature.js";
import type { WalletPaymentReading } from "./wallet-transaction.js";

/*
 * R3-C · the HardKAS side of a browser wallet's signature (Node). HardKAS never holds the wallet's key:
 *  1. `prepareWalletPayment` plans a P2PK payment from the wallet's address with the payment planner (`sdk.tx.plan`) and
 *     hands back the request a page gives the wallet: the SDK's safe JSON of the unsigned transaction, built by the very
 *     signer that will assemble it (`signTxPlanArtifact`, whose authorizers receive the transaction they sign), and the
 *     inputs to sign (every input: all are the wallet's).
 *  2. the page asks the wallet (`connectBrowserWallet(...).signTransaction(request)`, wallets/browser-signer.ts).
 *  3. `completeWalletPayment` rebuilds the transaction from the plan (the request must be that one: WALLET_REQUEST_MISMATCH),
 *     checks what the wallet returned (wallets/signed-transaction-check.ts) and every signature against the address's key
 *     over HardKAS's own signature hash (WALLET_SIGNATURE_INVALID), then signs the plan through `sdk.tx.sign` with the
 *     wallet's signature scripts as the inputs' authorizations (every check of a payment signature, the signed artifact
 *     stored) and requires the signed transaction to be the one the wallet signed. Send it with `sdk.tx.send` (or the dev
 *     server's POST /api/tx/send): one submission per txId, node identity, synced node, the records.
 * While MAINNET_WALLET_SIGNING_ENABLED is off, mainnet is refused first, before anything is planned, read or asked
 * (MAINNET_SIGNING_DISABLED), as in this release. With it on, completing a mainnet payment needs the request's summary,
 * which must validate (MAINNET_SUMMARY_REQUIRED when it is missing).
 */

const refuse = (code: string, message: string, metadata?: Record<string, unknown>) => new HardkasError(code, message, metadata ? { metadata } : undefined);

/** A browser-side refusal (WalletSignerError) re-thrown as HardkasError with the same code. */
function asHardkasError(e: unknown): unknown {
  return e instanceof WalletSignerError ? new HardkasError(e.code, e.message, e.metadata ? { metadata: e.metadata } : undefined) : e;
}

/** The x-only public key (hex) of a Schnorr P2PK address: the key a wallet at that address signs with. */
export function walletPublicKeyOf(address: string): string {
  const d = typeof address === "string" ? decodeKaspaAddress(address) : undefined;
  if (!d || d.version !== 0 || d.payload.length !== 32) {
    throw refuse(
      "WALLET_ADDRESS_UNSUPPORTED",
      `${String(address)} is not a Schnorr P2PK address: a browser wallet signs HardKAS transactions for its own P2PK address only. Nothing was planned or signed.`,
      { address }
    );
  }
  return Buffer.from(d.payload).toString("hex");
}

/** The HardKAS network id this instance declares (a workspace may name its network anything). */
function networkIdOf(sdk: Hardkas): string {
  return declaredNetworkIdOf(sdk.config.config, sdk.network) ?? String(sdk.network);
}

/**
 * Mainnet (any network involved, the address's prefix included) refused before anything else while
 * MAINNET_WALLET_SIGNING_ENABLED is off (as in this release); the address on the instance's network.
 */
function assertWalletNetwork(sdk: Hardkas, address: string, where: string, more: readonly unknown[] = []): string {
  const networkId = networkIdOf(sdk);
  assertMainnetTransactionsDisabled("sign", [sdk.network, networkId, ...(addressNetworkFamily(address) === "mainnet" ? ["mainnet"] : []), ...more], where);
  const family = addressNetworkFamily(address);
  if (family === undefined || family !== networkFamilyOf(networkId)) {
    throw refuse("WALLET_NETWORK_MISMATCH", `${where}: the wallet address ${address} is not an address of ${networkId}, this instance's network. Nothing was planned or signed.`, { address, networkId });
  }
  return networkId;
}

/** The unsigned transaction of a payment plan, as the payment signer builds it, and what its signature hash reads. */
export interface UnsignedWalletTransaction {
  readonly txJsonString: string;
  readonly txId: string;
  readonly sighash: ReturnType<typeof kaspaSighashInputsFromWasm>;
}

/**
 * The unsigned transaction of a payment plan exactly as the payment signer (`signTxPlanArtifact`) builds it to sign: its
 * authorizers receive that transaction. A placeholder authorization lets the signer finish; what it returns is discarded
 * (nothing is stored, nothing has a valid signature).
 */
async function unsignedPaymentTransaction(sdk: Hardkas, plan: TxPlanArtifact): Promise<UnsignedWalletTransaction & { readonly object: unknown }> {
  let captured: { json: string; id: string; object: any } | undefined;
  const capture: TxInputAuthorizer = {
    authorize(ctx) {
      if (captured === undefined) {
        const tx: any = ctx.wasmTransaction;
        captured = { json: String(tx.serializeToSafeJSON()), id: String(tx.id), object: tx.serializeToObject() };
      }
      // the shape of a real P2PK unlock (one 65-byte push), all zeros: never a signature
      return { kind: "signature-script", signatureScript: `41${"00".repeat(65)}` };
    }
  };
  const inputs: unknown[] = Array.isArray((plan as any).inputs) ? (plan as any).inputs : [];
  if (inputs.length === 0) throw refuse("WALLET_SIGN_REQUEST_INVALID", "the plan has no inputs to sign. Nothing was signed.");
  const { resolveExecutionTarget } = await import("@hardkas/config");
  const target = (plan as any).execution || resolveExecutionTarget({ config: sdk.config.config, network: (plan as any).networkId as string }).target;
  let builtTxId: string | undefined;
  try {
    const built = await signTxPlanArtifact({
      target,
      planArtifact: plan,
      authorizers: Object.fromEntries(inputs.map((_, i) => [i, capture])),
      config: sdk.config.config,
      allowMainnet: MAINNET_WALLET_SIGNING_ENABLED
    });
    builtTxId = String((built as any).txId);
  } catch (e) {
    // a refusal before the transaction was built (mainnet while MAINNET_WALLET_SIGNING_ENABLED is off, a v1 plan, a
    // covenant input…) is the signer's to say
    if (captured === undefined) throw e;
  }
  if (captured === undefined || (builtTxId !== undefined && builtTxId !== captured.id)) {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", "the payment signer did not build one transaction for every input. Nothing was signed.");
  }
  return { txJsonString: captured.json, txId: captured.id, sighash: kaspaSighashInputsFromWasm(captured.object), object: captured.object };
}

/** A plan's address as the one canonical (lower-case) text the transaction's reading gives; undefined when it is no address. */
function canonicalAddressOf(address: unknown): string | undefined {
  if (typeof address !== "string") return undefined;
  const lower = address.trim().toLowerCase();
  return decodeWalletAddress(lower) !== undefined ? lower : undefined;
}

/**
 * R1-5 · the transaction a wallet is handed, read as a page reads it (`deriveWalletSignSummary`), against the plan it is
 * built from: the plan's inputs one for one (outpoint and amount), the plan's outputs in order and then its change when
 * it is above zero (each the same address and amount: nothing added, removed, substituted or altered), and the plan's fee.
 * Undefined when they agree; else what differs.
 */
export function walletPaymentPlanIssue(reading: WalletPaymentReading, plan: TxPlanArtifact): string | undefined {
  const p: any = plan;
  const planInputs: any[] = Array.isArray(p?.inputs) ? p.inputs : Array.isArray(p?.selectedUtxos) ? p.selectedUtxos : [];
  if (planInputs.length !== reading.inputs.length) return `the transaction spends ${reading.inputs.length} input(s) and the plan ${planInputs.length}`;
  for (const [i, input] of reading.inputs.entries()) {
    const planned = planInputs[i];
    const txid = typeof planned?.outpoint?.transactionId === "string" ? planned.outpoint.transactionId.toLowerCase() : undefined;
    const index = planned?.outpoint?.index;
    if (txid !== input.transactionId || Number(index) !== input.index) {
      return `input ${i} spends ${input.transactionId}:${input.index}, not the plan's input ${i} (${String(txid)}:${String(index)})`;
    }
    if (canonicalSompiOf(planned?.amountSompi) !== BigInt(input.amountSompi)) {
      return `input ${i} holds ${input.amountSompi} sompi and the plan says ${String(planned?.amountSompi)}`;
    }
  }
  const expected: Array<{ readonly address: string | undefined; readonly amountSompi: bigint | undefined }> = (Array.isArray(p?.outputs) ? p.outputs : []).map(
    (o: any) => ({ address: canonicalAddressOf(o?.address), amountSompi: canonicalSompiOf(o?.amountSompi) })
  );
  if (p?.change !== undefined && p?.change !== null) {
    const change = canonicalSompiOf(p.change.amountSompi);
    if (change === undefined) return `the plan's change amount ${String(p.change.amountSompi)} cannot be read`;
    if (change > 0n) expected.push({ address: canonicalAddressOf(p.change.address), amountSompi: change });
  }
  if (expected.length !== reading.outputs.length) {
    return `the transaction has ${reading.outputs.length} output(s) and the plan ${expected.length} (its payments, then its change)`;
  }
  for (const [j, o] of reading.outputs.entries()) {
    const want = expected[j]!;
    if (want.address === undefined || want.amountSompi === undefined || o.address !== want.address || BigInt(o.amountSompi) !== want.amountSompi) {
      return `output ${j} pays ${o.amountSompi} sompi to ${o.address}; the plan's output ${j} is ${String(want.amountSompi)} sompi to ${String(want.address)}`;
    }
  }
  if (p?.estimatedFeeSompi !== undefined && p?.estimatedFeeSompi !== null) {
    const fee = canonicalSompiOf(p.estimatedFeeSompi);
    if (fee === undefined || fee !== BigInt(reading.feeSompi)) return `the transaction's fee is ${reading.feeSompi} sompi and the plan's ${String(p.estimatedFeeSompi)}`;
  }
  return undefined;
}

/** Every input of a payment the wallet signs is the wallet's: its UTXO script is the P2PK script of the wallet's key. */
function assertInputsOwned(unsigned: UnsignedWalletTransaction, publicKey: string, address: string): void {
  const p2pk = `20${publicKey}ac`;
  unsigned.sighash.utxos.forEach((u, i) => {
    if (!u || u.scriptPublicKey.version !== 0 || u.scriptPublicKey.script.toLowerCase() !== p2pk) {
      throw refuse("WALLET_INPUT_NOT_OWNED", `input ${i} is not an output of ${address} (its script is not the P2PK script of that address's key): the wallet is not asked to sign it. Nothing was signed.`, { input: i, address });
    }
  });
}

/**
 * The full check of a wallet's signed transaction: what the page checks (the same transaction, every asked input with a
 * well-formed SIGHASH_ALL signature, nothing else changed) and, per asked input, a valid BIP340 signature by the request's
 * key over HardKAS's own signature hash of the transaction it built (WALLET_SIGNATURE_INVALID).
 */
export function verifyWalletSignedTransaction(input: {
  readonly request: WalletSignRequest;
  readonly returned: unknown;
  readonly sighash: UnsignedWalletTransaction["sighash"];
}): WalletSignatureCheck {
  let check: WalletSignatureCheck;
  try {
    check = checkWalletSignedTransaction(input.request.txJsonString, input.returned, input.request.signInputs.map((i) => i.index));
  } catch (e) {
    throw asHardkasError(e);
  }
  for (const { index } of input.request.signInputs) {
    const utxo = input.sighash.utxos[index];
    const valid =
      utxo !== undefined &&
      verifyKaspaInputSignature({ tx: input.sighash.tx, inputIndex: index, utxo, publicKey: input.request.publicKey, signature: check.signatures[index]! });
    if (!valid) {
      throw refuse(
        "WALLET_SIGNATURE_INVALID",
        `input ${index}'s signature is well formed but is not a valid SIGHASH_ALL signature by ${input.request.address} (key ${input.request.publicKey}) over the transaction HardKAS built: ` +
          "the wallet signed another transaction, or with another key. Nothing was signed or sent.",
        { input: index, address: input.request.address }
      );
    }
  }
  return check;
}

/**
 * A browser wallet's `signMessage` answer (any of the three shapes) verified with the managed kaspa-wasm's
 * `verifyMessage` against `address` (see wallets/message-signature.ts); refusals are HardkasError with the same codes.
 */
export function verifyWalletMessage(input: { readonly address: string; readonly message: string; readonly returned: unknown }): WalletMessageSignature & { readonly publicKey: string } {
  try {
    return verifyWalletMessageSignature({ kaspa: loadManagedKaspaWasmSync() as any, ...input });
  } catch (e) {
    throw asHardkasError(e);
  }
}

export interface WalletPaymentOptions {
  /** The wallet's P2PK address (the session's): it pays, and gets the change. */
  readonly address: string;
  readonly to: string;
  /** A string is KAS, a bigint is sompi (as `sdk.tx.plan`). */
  readonly amount: string | bigint;
  readonly feeRate?: bigint | undefined;
  readonly maxFeeSompi?: bigint | number | string | undefined;
}

/** Whether this instance runs on mainnet (the network it declares, in any spelling). */
function instanceOnMainnet(sdk: Hardkas): boolean {
  return isMainnetNetworkId(networkIdOf(sdk)) || isMainnetNetworkId(String(sdk.network));
}

/**
 * Plans a P2PK payment from a browser wallet's address (`sdk.tx.plan`) and the request the page hands the wallet.
 * Elsewhere the plan is stored once signed. On mainnet (MAINNET-ONE-DOOR-1, R-14) it is written to this workspace's store
 * now, as `hardkas tx plan` keeps its copy, and the request is built from the copy `tx.checkMainnetWalletPlan` reads back
 * and checks as a mainnet send checks it (a HardKAS-managed key, the fee limit, the header, the change, authorship…):
 * HardKAS asks a wallet to sign nothing that check refuses. A plan it refuses stays in the store, and the sign and the send
 * refuse it too. Nothing is signed; no key is read (HardKAS holds none for the wallet).
 */
export async function prepareWalletPayment(sdk: Hardkas, options: WalletPaymentOptions): Promise<{ plan: TxPlanArtifact; request: WalletSignRequest }> {
  assertWalletNetwork(sdk, options.address, "prepareWalletPayment");
  walletPublicKeyOf(options.address);
  const plan = await sdk.tx.plan({
    from: options.address,
    to: options.to,
    amount: options.amount,
    ...(options.feeRate !== undefined ? { feeRate: options.feeRate } : {}),
    ...(options.maxFeeSompi !== undefined ? { maxFeeSompi: options.maxFeeSompi } : {})
  });
  if (instanceOnMainnet(sdk)) {
    await sdk.artifacts.write(plan as any);
    const { request } = await checkedMainnetWalletRequest(sdk, plan, "prepareWalletPayment");
    return { plan, request };
  }
  const { request } = await walletPaymentRequestFor(sdk, plan, options.address, "prepareWalletPayment");
  return { plan, request };
}

/**
 * MAINNET-ONE-DOOR-1 (R-14) · the request a wallet signs for a payment plan of its own address that exists already: the
 * unsigned transaction exactly as the payment signer builds it, every input the wallet's (WALLET_INPUT_NOT_OWNED
 * otherwise), the summary of its header. `unsignedTransaction` is that transaction as kaspa-wasm's `serializeToObject()`
 * gives it (amounts exact): what `reviewMainnetWalletPlan` reads. The payer is the plan's `from.address`.
 *
 * On mainnet the plan passed in is not what is used: the request is built from this workspace's stored copy under that
 * plan's contentHash, checked by `tx.checkMainnetWalletPlan` (MAINNET_WALLET_PLAN_UNRESOLVED when it is not stored,
 * MAINNET_FOREIGN_PLAN_REFUSED when this user did not plan it on this computer, and the rest of that check).
 * `hardkas pskt sign --external-signed` rebuilds the request this way, then completes the payment with
 * `completeWalletPayment` (through `sdk.tx.sign`). A plan that declares mainnet is refused on any other network
 * (WALLET_NETWORK_MISMATCH). Nothing is signed; no key is read (HardKAS holds none for the wallet).
 *
 * Off mainnet (A18-1) the plan must be one this user made on this computer that still hashes to its contentHash
 * (TX_PLAN_NOT_AUTHORED otherwise): a plan's network label is its own word, and a signature does not commit to a network.
 * With `allowForeignPlan` another plan is taken when this instance's node lists every input as unspent
 * (WALLET_INPUT_NOT_ON_NETWORK otherwise).
 */
export async function walletPaymentRequestOf(
  sdk: Hardkas,
  plan: TxPlanArtifact,
  options: {
    /**
     * A18-1 · off mainnet: the plan was not made by this user here (another machine or person, or changed after it was
     * planned). With it, this instance's node must list every input as unspent. On mainnet nothing lifts authorship.
     */
    readonly allowForeignPlan?: boolean | undefined;
  } = {}
): Promise<{ request: WalletSignRequest; unsignedTransaction: unknown }> {
  if (instanceOnMainnet(sdk)) return checkedMainnetWalletRequest(sdk, plan, "walletPaymentRequestOf");
  const declared = [(plan as any)?.networkId, (plan as any)?.execution?.network, (plan as any)?.execution?.networkId];
  if (declared.some((n) => typeof n === "string" && isMainnetNetworkId(n))) {
    throw refuse(
      "WALLET_NETWORK_MISMATCH",
      `walletPaymentRequestOf: the plan declares mainnet and this instance runs on ${networkIdOf(sdk)}: a mainnet plan is handed to a wallet only by an instance on mainnet, from its own store. Nothing was signed.`,
      { networkId: networkIdOf(sdk) }
    );
  }
  const address = (plan as any)?.from?.address;
  if (typeof address !== "string" || address.trim() === "") {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", "the plan names no payer address (from.address) for a wallet to sign as. Nothing was signed.");
  }
  await assertOwnPlanOrInputsOnNode(sdk, plan, options.allowForeignPlan, "walletPaymentRequestOf");
  return walletPaymentRequestFor(sdk, plan, address, "walletPaymentRequestOf");
}

/**
 * A18-1 (audit of 2026-12-12) · off mainnet, before a wallet is handed a plan that exists already. A signature does not
 * commit to a network, and a plan's network label and address prefixes are the plan's own word: a plan that names a test
 * network can spend outputs of another one, mainnet included, and a wallet's signature of it is valid wherever those
 * outputs exist. So the plan must be one this user made here (PLAN-AUTHORSHIP-1: an authenticated record of its
 * contentHash, and the plan still hashes to it; HardKAS's planner chose its inputs from this network's node), or the
 * caller says it is not (`allowForeignPlan`, as `sdk.tx.sign` asks) and this instance's node lists every input as unspent.
 */
async function assertOwnPlanOrInputsOnNode(sdk: Hardkas, plan: TxPlanArtifact, allowForeignPlan: boolean | undefined, where: string): Promise<void> {
  // a simulator plan is refused right after, with its own code (walletPaymentRequestFor): no wallet is handed one
  if ((plan as any)?.mode === "simulator") return;
  // the record is of a contentHash: it counts only for a plan that still hashes to it, under the current hash version
  // (an older one left material fields outside the hash)
  let intact = false;
  try {
    const p = plan as any;
    intact = p?.hashVersion === CURRENT_HASH_VERSION && typeof p?.contentHash === "string" && calculateContentHash(p, CURRENT_HASH_VERSION) === p.contentHash;
  } catch {
    intact = false;
  }
  if (intact && isAuthoredPlan(plan)) return;
  const networkId = networkIdOf(sdk);
  if (allowForeignPlan !== true) {
    throw refuse(
      "TX_PLAN_NOT_AUTHORED",
      `${where}: this plan was not made by this user here (no record of its contentHash ${String((plan as any)?.contentHash ?? "(none)")}, or it no longer hashes to it): ` +
        "it was planned on another machine or by someone else, or changed after it was planned. A signature does not commit to a network: a plan that " +
        "names a test network can spend outputs of another one, mainnet included, and a wallet's signature of it is valid wherever those outputs exist. " +
        `If it is a plan you mean to use, pass { allowForeignPlan: true }: every input must then be listed as unspent by this instance's node of ${networkId}. Nothing was signed.`,
      { contentHash: (plan as any)?.contentHash ?? null }
    );
  }
  const inputs: any[] = Array.isArray((plan as any)?.inputs) ? (plan as any).inputs : [];
  if (inputs.length === 0) throw refuse("WALLET_SIGN_REQUEST_INVALID", `${where}: the plan spends no input. Nothing was signed.`);
  const wanted = new Map<string, string[]>();
  for (const [i, input] of inputs.entries()) {
    const address = typeof input?.address === "string" ? input.address : "";
    const txId = String(input?.outpoint?.transactionId ?? "").toLowerCase();
    const index = Number(input?.outpoint?.index);
    if (address === "" || !/^[0-9a-f]{64}$/.test(txId) || !Number.isSafeInteger(index) || index < 0) {
      throw refuse("WALLET_INPUT_NOT_ON_NETWORK", `${where}: input ${i} of this foreign plan names no address and outpoint that the node of ${networkId} could be asked about. Nothing was signed.`);
    }
    wanted.set(address, [...(wanted.get(address) ?? []), `${txId}:${index}`]);
  }
  const missing: string[] = [];
  for (const [address, outpoints] of wanted) {
    let listed: ReadonlyArray<any>;
    try {
      listed = ((await (sdk.rpc as any).getUtxosByAddress(address)) ?? []) as ReadonlyArray<any>;
    } catch (e) {
      throw refuse(
        "WALLET_INPUT_NOT_ON_NETWORK",
        `${where}: the node of ${networkId} could not be asked what ${address} holds (${e instanceof Error ? e.message : String(e)}), so the inputs of this foreign plan are unverified. Nothing was signed.`,
        { networkId, address }
      );
    }
    const unspent = new Set(listed.map((u: any) => `${String(u?.outpoint?.transactionId).toLowerCase()}:${Number(u?.outpoint?.index)}`));
    for (const outpoint of outpoints) if (!unspent.has(outpoint)) missing.push(outpoint);
  }
  if (missing.length > 0) {
    throw refuse(
      "WALLET_INPUT_NOT_ON_NETWORK",
      `${where}: the node of ${networkId} does not list ${missing.length} input(s) of this foreign plan as unspent: ${missing.join(", ")}. ` +
        "It may be spent, not accepted yet, or an output of another network (mainnet included); a wallet's signature would be valid wherever it exists. Nothing was signed.",
      { networkId, inputs: missing }
    );
  }
}

/**
 * The request on mainnet: built from the stored copy `tx.checkMainnetWalletPlan` checked under the given plan's
 * contentHash (deep-frozen; a plain copy of it is what the signer reads), never from the object passed in. The
 * read-only rule of `hardkas run` / `hardkas task` (P3b) is decided first, before the store is read or the plan checked:
 * there no wallet request is built for mainnet (MAINNET_RUN_READ_ONLY), whatever the plan.
 */
async function checkedMainnetWalletRequest(
  sdk: Hardkas,
  plan: TxPlanArtifact,
  where: string
): Promise<{ request: WalletSignRequest; unsignedTransaction: unknown }> {
  assertMainnetTransactionsDisabled("sign", ["mainnet", sdk.network, networkIdOf(sdk)], where);
  const contentHash = (plan as any)?.contentHash;
  const checked: any = await sdk.tx.checkMainnetWalletPlan(typeof contentHash === "string" ? contentHash : "");
  const address = checked?.from?.address;
  if (typeof address !== "string" || address.trim() === "") {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", "the plan names no payer address (from.address) for a wallet to sign as. Nothing was signed.");
  }
  return walletPaymentRequestFor(sdk, structuredClone(checked) as TxPlanArtifact, address, where);
}

async function walletPaymentRequestFor(
  sdk: Hardkas,
  plan: TxPlanArtifact,
  address: string,
  where: string
): Promise<{ request: WalletSignRequest; unsignedTransaction: unknown }> {
  const networkId = assertWalletNetwork(sdk, address, where);
  const publicKey = walletPublicKeyOf(address);
  if ((plan as any).mode === "simulator") {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", "the simulator's payments are not signed by a wallet: open the SDK on a node network (simnet, devnet, a testnet). Nothing was signed.");
  }
  const unsigned = await unsignedPaymentTransaction(sdk, plan);
  assertInputsOwned(unsigned, publicKey, address);
  const unsummarized: Omit<WalletSignRequest, "summary"> = {
    schema: WALLET_SIGN_REQUEST_SCHEMA,
    purpose: "payment",
    networkId,
    address,
    publicKey,
    txJsonString: unsigned.txJsonString,
    txId: unsigned.txId,
    signInputs: unsigned.sighash.utxos.map((_, index) => ({ index, sighashType: 1 as const })),
    autoFinalized: true,
    planArtifactId: String((plan as any).contentHash)
  };
  // R1-5: the summary is derived from the transaction itself (as the page derives it), never from the plan's header, and
  // that transaction must be the plan's: the same inputs, the plan's outputs and change, nothing more, the plan's fee
  const derived = deriveWalletSignSummary(unsummarized);
  if ("issue" in derived) {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", `${where}: the transaction the payment signer built cannot be checked as a wallet payment (${derived.issue}). Nothing was signed.`);
  }
  const planIssue = walletPaymentPlanIssue(derived.reading, plan);
  if (planIssue !== undefined) {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", `${where}: the transaction the payment signer built is not the plan's (${planIssue}). Nothing was signed.`, { txId: unsigned.txId });
  }
  const request: WalletSignRequest = { ...unsummarized, summary: derived.summary };
  return { request, unsignedTransaction: unsigned.object };
}

/**
 * Completes a wallet-signed payment: the request must be the plan's (rebuilt now), what the wallet returned is checked
 * in full, and the plan is signed through `sdk.tx.sign` with the wallet's signature scripts (the signed artifact stored).
 * Nothing is sent: send the result with `sdk.tx.send`.
 */
export async function completeWalletPayment(
  sdk: Hardkas,
  input: { readonly plan: TxPlanArtifact; readonly request: WalletSignRequest; readonly returned: unknown }
): Promise<{ signed: SignedTxArtifact; txId: string; check: WalletSignatureCheck; summary?: WalletSignSummary | undefined }> {
  const { plan, request } = input;
  assertMainnetTransactionsDisabled("sign", [(plan as any)?.networkId, (plan as any)?.execution?.network, request?.networkId], "completeWalletPayment");
  if (request?.schema !== WALLET_SIGN_REQUEST_SCHEMA || request.purpose !== "payment") {
    throw refuse("WALLET_SIGN_REQUEST_INVALID", "not a HardKAS wallet payment request. Nothing was signed.");
  }
  const networkId = assertWalletNetwork(sdk, request.address, "completeWalletPayment");
  if (networkFamilyOf(networkId) === "mainnet") {
    if (!request.summary) {
      throw refuse("MAINNET_SUMMARY_REQUIRED", "Mainnet wallet completion requires a verified request summary (`request.summary`). Nothing was signed.");
    }
    const summaryIssue = validateWalletSignSummary(request);
    if (summaryIssue !== undefined) {
      throw refuse("WALLET_REQUEST_MISMATCH", `the request summary is invalid (${summaryIssue}). Nothing was signed.`, { txId: request.txId });
    }
  }
  if (request.planArtifactId !== (plan as any)?.contentHash || request.publicKey !== walletPublicKeyOf(request.address)) {
    throw refuse("WALLET_REQUEST_MISMATCH", "the request was not made for this plan and this address. Nothing was signed.");
  }
  const unsigned = await unsignedPaymentTransaction(sdk, plan);
  const allInputs = unsigned.sighash.utxos.map((_, i) => i);
  if (
    unsigned.txJsonString !== request.txJsonString ||
    unsigned.txId !== request.txId ||
    JSON.stringify(request.signInputs.map((i) => [i.index, i.sighashType])) !== JSON.stringify(allInputs.map((i) => [i, 1]))
  ) {
    throw refuse("WALLET_REQUEST_MISMATCH", `the request's transaction or inputs are not the ones the plan builds (${unsigned.txId}). Nothing was signed.`, { txId: unsigned.txId });
  }
  // R1-5: the transaction (the plan's own, by the comparison above) read as a page reads it and held to the plan — inputs,
  // every output, the change, the fee — and the request's summary, when it states one, to what that transaction does
  const derived = deriveWalletSignSummary(request);
  const planIssue = "issue" in derived ? `it cannot be checked as a wallet payment: ${derived.issue}` : walletPaymentPlanIssue(derived.reading, plan);
  if (planIssue !== undefined) {
    throw refuse("WALLET_REQUEST_MISMATCH", `the request's transaction is not the payment plan's (${planIssue}). Nothing was signed.`, { txId: unsigned.txId });
  }
  if (request.summary !== undefined) {
    const summaryIssue = validateWalletSignSummary(request);
    if (summaryIssue !== undefined) {
      throw refuse("WALLET_REQUEST_MISMATCH", `the request summary does not match the payment plan (${summaryIssue}). Nothing was signed.`, { txId: unsigned.txId });
    }
  }
  assertInputsOwned(unsigned, request.publicKey, request.address);
  const check = verifyWalletSignedTransaction({ request, returned: input.returned, sighash: unsigned.sighash });
  const authorizers = Object.fromEntries(allInputs.map((i) => [i, new StaticSignatureScriptAuthorizer(check.signatureScripts[i]!)]));
  const signed = await sdk.tx.sign(plan, { authorizers });
  if (String((signed as any).txId) !== request.txId) {
    throw refuse("WALLET_SIGNED_TRANSACTION_CHANGED", `the signed transaction is ${String((signed as any).txId)}, not the ${request.txId} the wallet signed. Do not send it.`, { txId: String((signed as any).txId) });
  }
  return { signed, txId: request.txId, check, ...(request.summary ? { summary: request.summary } : {}) };
}
