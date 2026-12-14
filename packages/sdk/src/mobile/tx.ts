import {
  HardkasError,
  SIGHASH_ALL,
  addressToScriptPublicKey,
  assertMainnetTransactionsDisabled,
  assertNoHardkasKeyOnMainnet,
  buildP2pkSignatureScriptHex,
  computeKaspaTransactionIdV0,
  covenantIdOfUtxo,
  decodeKaspaAddress,
  ecdsaCompressedPublicKey,
  isValidSecp256k1PrivateKeyHex,
  kaspaNetworkIdForPrefix,
  parseMaxFeeSompi,
  partitionCovenantUtxoEntries,
  schnorrXOnlyPublicKey,
  sha256Hex,
  signKaspaInputEcdsa,
  signKaspaInputSchnorr,
  verifyKaspaInputSignature,
  verifyKaspaInputSignatureEcdsa,
  bytesToHex,
  type KaspaSighashTransaction,
  type KaspaSighashUtxo
} from "@hardkas/core/portable";
import type { MobileSignatureScheme } from "./wallet.js";

const NATIVE_SUBNETWORK_ID = "00".repeat(20);
const MIN_CHANGE_SOMPI = 600n;

function estimateConservativeMobileFeeSompi(inputCount: number, outputCount: number): bigint {
  // Approximate KIP-9 compute+storage margin (1-in 2-out compute mass is ~2036 => 203,600 sompi min fee on rusty-kaspad).
  const approxMass = BigInt(400 + inputCount * 1200 + outputCount * 450);
  return approxMass * 120n;
}

/**
 * FORENSIC 2026-11-27 · TX-09: HardKAS's default total-fee limit, 10,000,000 sompi (0.1 KAS), the value of
 * DEFAULT_MAX_FEE_SOMPI in @hardkas/tx-builder (the minimum relay fee of a transaction at the wallet's maximum standard
 * mass). This Node-free entry point cannot import that package; a test keeps the two equal. A higher fee needs an
 * explicit `maxFeeSompi`.
 */
export const MOBILE_DEFAULT_MAX_FEE_SOMPI = 10_000_000n;

interface MobileFeeLimit {
  readonly maxFeeSompi: bigint;
  /** The caller's `maxFeeSompi`, the plan's own (which can only lower the limit), or HardKAS's default. */
  readonly source: "caller" | "plan" | "default";
}

function mobileFeeLimit(callerMax: unknown, planMax: unknown): MobileFeeLimit {
  const caller = callerMax === undefined || callerMax === null ? undefined : parseMaxFeeSompi(callerMax, "maxFeeSompi");
  const base: MobileFeeLimit =
    caller !== undefined ? { maxFeeSompi: caller, source: "caller" } : { maxFeeSompi: MOBILE_DEFAULT_MAX_FEE_SOMPI, source: "default" };
  // a plan is data anyone can edit: its own limit may lower the one in force, never raise it
  const plan = planMax === undefined || planMax === null ? undefined : parseMaxFeeSompi(planMax, "the plan's maxFeeSompi");
  return plan !== undefined && plan < base.maxFeeSompi ? { maxFeeSompi: plan, source: "plan" } : base;
}

/** FEE_EXCEEDS_MAX, as the main path words it, when `feeSompi` is above the limit in force. */
function assertMobileFeeWithinLimit(feeSompi: bigint, limit: MobileFeeLimit, stage: "plan" | "sign"): void {
  if (feeSompi <= limit.maxFeeSompi) return;
  const where =
    limit.source === "caller"
      ? "the maxFeeSompi given"
      : limit.source === "plan"
        ? "the plan's maxFeeSompi"
        : `HardKAS's default limit (${MOBILE_DEFAULT_MAX_FEE_SOMPI} sompi); pass maxFeeSompi to allow more`;
  throw new HardkasError(
    "FEE_EXCEEDS_MAX",
    `Refusing to ${stage}: the transaction pays a fee of ${feeSompi} sompi, above the limit of ${limit.maxFeeSompi} sompi (${where}). ` +
      `Nothing was ${stage === "plan" ? "planned" : "signed"}.`,
    { metadata: { stage, feeSompi: feeSompi.toString(), maxFeeSompi: limit.maxFeeSompi.toString(), source: limit.source } }
  );
}

/** A plain decimal amount of sompi (a non-negative bigint or safe integer, or a string of digits); anything else is refused. */
function planSompiOf(value: unknown, field: string): bigint {
  if (typeof value === "bigint" && value >= 0n) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  throw new HardkasError(
    "TX_PLAN_AMOUNT_INVALID",
    `Refusing to sign: ${field} is ${JSON.stringify(String(value))}, not a plain decimal amount of sompi. Nothing was signed.`,
    { metadata: { field } }
  );
}

export interface MobileUtxoInputLike {
  readonly outpoint?: { readonly transactionId: string; readonly index: number };
  readonly previousOutpoint?: { readonly transactionId: string; readonly index: number };
  readonly amountSompi?: bigint | number | string;
  readonly amount?: bigint | number | string;
  readonly covenantId?: string | null;
  readonly blockDaaScore?: bigint | number | string;
  readonly isCoinbase?: boolean;
  readonly scriptPublicKey?: { readonly version?: number; readonly script?: string } | string;
  readonly utxoEntry?: {
    readonly amount?: bigint | number | string;
    readonly covenantId?: string | null;
    readonly blockDaaScore?: bigint | number | string;
    readonly isCoinbase?: boolean;
    readonly scriptPublicKey?: { readonly version?: number; readonly script?: string } | string;
  };
}

export interface MobilePaymentPlanInput {
  readonly networkId: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly changeAddress?: string;
  readonly amountSompi: bigint | number | string;
  readonly feeSompi?: bigint | number | string;
  /** The most the payment may pay in fees, in sompi (default MOBILE_DEFAULT_MAX_FEE_SOMPI, 0.1 KAS). */
  readonly maxFeeSompi?: bigint | number | string;
  readonly utxos: readonly MobileUtxoInputLike[];
  readonly lockTime?: bigint | number | string;
  readonly payload?: string;
}

export interface MobilePaymentPlan {
  readonly kind: "hardkas-mobile-payment-plan";
  readonly planId: string;
  readonly networkId: string;
  readonly txVersion: 0;
  readonly from: { readonly address: string };
  readonly to: { readonly address: string };
  readonly amountSompi: string;
  readonly feeSompi: string;
  readonly estimatedFeeSompi: string;
  /** The caller's fee limit when it gave one; the signer lets it lower its own limit, never raise it. */
  readonly maxFeeSompi?: string;
  readonly inputs: ReadonlyArray<{
    readonly outpoint: { readonly transactionId: string; readonly index: number };
    readonly amountSompi: string;
    readonly address: string;
    readonly scriptPublicKey: { readonly version: number; readonly script: string };
    readonly blockDaaScore: string;
    readonly isCoinbase: boolean;
    readonly sequence: string;
    readonly sigOpCount: number;
  }>;
  readonly outputs: ReadonlyArray<{
    readonly address: string;
    readonly amountSompi: string;
    readonly scriptPublicKey: { readonly version: number; readonly script: string };
  }>;
  readonly change?: {
    readonly address: string;
    readonly amountSompi: string;
    readonly scriptPublicKey: { readonly version: number; readonly script: string };
  };
  readonly lockTime: string;
  readonly payload: string;
}

export interface SignedMobileTransactionResult {
  readonly transaction: {
    readonly version: 0;
    readonly inputs: ReadonlyArray<{
      readonly previousOutpoint: { readonly transactionId: string; readonly index: number };
      readonly signatureScript: string;
      readonly sequence: string;
      readonly sigOpCount: number;
    }>;
    readonly outputs: ReadonlyArray<{
      readonly value: string;
      readonly scriptPublicKey: { readonly version: number; readonly script: string };
    }>;
    readonly lockTime: string;
    readonly subnetworkId: string;
    readonly gas: string;
    readonly payload: string;
  };
  readonly transactionId: string;
  readonly networkId: string;
  readonly scheme: MobileSignatureScheme;
}

function normalizeNet(net: string): string {
  const s = String(net ?? "").trim().toLowerCase();
  if (s === "testnet") return "testnet-10";
  return s;
}

function assertAddressMatchesNetwork(address: string, expectedNetworkId: string, role: string): void {
  const decoded = decodeKaspaAddress(address);
  const addrNet = normalizeNet(kaspaNetworkIdForPrefix(decoded.prefix));
  const expNet = normalizeNet(expectedNetworkId);
  const compatible =
    addrNet === expNet ||
    (decoded.prefix === "kaspatest" && expNet.startsWith("testnet"));
  if (!compatible) {
    throw new HardkasError(
      "MOBILE_ADDRESS_NETWORK_MISMATCH",
      `${role} address prefix '${decoded.prefix}' does not match network '${expectedNetworkId}'`
    );
  }
}

/** A UTXO entry's script, as `{ version, script }` or the node's "<2-byte version hex><script hex>"; undefined if unreadable. */
function parseScriptPublicKey(rawSpk: unknown): { readonly version: number; readonly script: string } | undefined {
  if (rawSpk && typeof rawSpk === "object") {
    const obj = rawSpk as { version?: unknown; script?: unknown; scriptPublicKey?: unknown };
    const hex = String(obj.script ?? obj.scriptPublicKey ?? "").toLowerCase();
    if (/^[0-9a-f]{4,}$/.test(hex)) {
      return { version: Number(obj.version ?? 0), script: hex };
    }
  }
  if (typeof rawSpk === "string" && /^[0-9a-f]{8,}$/i.test(rawSpk)) {
    return { version: parseInt(rawSpk.slice(0, 4), 16), script: rawSpk.slice(4).toLowerCase() };
  }
  return undefined;
}

function normalizeScriptPublicKey(
  rawSpk: unknown,
  fallbackAddress: string
): { readonly version: number; readonly script: string } {
  return parseScriptPublicKey(rawSpk) ?? addressToScriptPublicKey(fallbackAddress);
}

/**
 * Plan a pure-JS v0 standard UTXO payment on mobile without WASM. Explicitly partitions out any
 * covenant UTXOs before coin selection so ordinary payments never touch locked covenant funds.
 */
export function planSimpleMobilePayment(input: MobilePaymentPlanInput): MobilePaymentPlan {
  assertMainnetTransactionsDisabled("sign", [input.networkId], "mobile.planSimpleMobilePayment");
  assertAddressMatchesNetwork(input.fromAddress, input.networkId, "fromAddress");
  assertAddressMatchesNetwork(input.toAddress, input.networkId, "toAddress");
  const changeAddr = input.changeAddress ?? input.fromAddress;
  assertAddressMatchesNetwork(changeAddr, input.networkId, "changeAddress");

  const amount = BigInt(String(input.amountSompi));
  if (amount <= 0n) {
    throw new HardkasError("INVALID_PAYMENT_AMOUNT", "amountSompi must be strictly positive");
  }
  const explicitFee = input.feeSompi !== undefined ? BigInt(String(input.feeSompi)) : undefined;
  if (explicitFee !== undefined && explicitFee < 0n) {
    throw new HardkasError("INVALID_PAYMENT_FEE", "feeSompi cannot be negative");
  }
  // FORENSIC 2026-11-27 · TX-09: the fee is within the limit in force (the caller's maxFeeSompi, else HardKAS's default)
  const feeLimit = mobileFeeLimit(input.maxFeeSompi, undefined);
  if (explicitFee !== undefined) assertMobileFeeWithinLimit(explicitFee, feeLimit, "plan");

  const { spendable, covenant } = partitionCovenantUtxoEntries(input.utxos);
  const candidates = spendable
    .map((entry) => {
      const outpoint = entry.outpoint ?? entry.previousOutpoint;
      if (!outpoint || !/^[0-9a-f]{64}$/i.test(outpoint.transactionId)) {
        throw new HardkasError("MOBILE_UTXO_INVALID", "UTXO entry is missing a valid 32-byte outpoint transactionId");
      }
      const rawAmount = entry.amountSompi ?? entry.amount ?? entry.utxoEntry?.amount;
      if (rawAmount === undefined || rawAmount === null) {
        throw new HardkasError("MOBILE_UTXO_INVALID", "UTXO entry is missing amountSompi");
      }
      const amt = BigInt(String(rawAmount));
      return {
        outpoint: { transactionId: outpoint.transactionId.toLowerCase(), index: Number(outpoint.index) },
        amountSompi: amt,
        scriptPublicKey: normalizeScriptPublicKey(
          entry.scriptPublicKey ?? entry.utxoEntry?.scriptPublicKey,
          input.fromAddress
        ),
        blockDaaScore: String(entry.blockDaaScore ?? entry.utxoEntry?.blockDaaScore ?? 0),
        isCoinbase: Boolean(entry.isCoinbase ?? entry.utxoEntry?.isCoinbase ?? false)
      };
    })
    .filter((u) => u.amountSompi > 0n)
    .sort((a, b) => {
      if (a.amountSompi !== b.amountSompi) return a.amountSompi > b.amountSompi ? -1 : 1;
      if (a.outpoint.transactionId !== b.outpoint.transactionId) {
        return a.outpoint.transactionId < b.outpoint.transactionId ? -1 : 1;
      }
      return a.outpoint.index - b.outpoint.index;
    });

  const selected: typeof candidates = [];
  let totalIn = 0n;
  let baseFee = explicitFee ?? estimateConservativeMobileFeeSompi(1, 2);
  for (const cand of candidates) {
    selected.push(cand);
    totalIn += cand.amountSompi;
    baseFee = explicitFee ?? estimateConservativeMobileFeeSompi(selected.length, 2);
    if (totalIn >= amount + baseFee) break;
  }

  const required = amount + baseFee;

  if (totalIn < required) {
    const skippedInfo = covenant.length > 0 ? ` (${covenant.length} covenant UTXO(s) excluded)` : "";
    throw new HardkasError(
      "INSUFFICIENT_FUNDS",
      `Insufficient spendable non-covenant funds: need ${required} sompi, have ${totalIn} sompi${skippedInfo}`
    );
  }

  let change = totalIn - required;
  let effectiveFee = baseFee;
  if (change > 0n && change < MIN_CHANGE_SOMPI) {
    effectiveFee += change;
    change = 0n;
  }
  assertMobileFeeWithinLimit(effectiveFee, feeLimit, "plan");

  const toSpk = addressToScriptPublicKey(input.toAddress);
  const changeSpk = addressToScriptPublicKey(changeAddr);
  const lockTime = String(BigInt(String(input.lockTime ?? 0)));
  const payload = String(input.payload ?? "").toLowerCase();
  const planIdSeed = JSON.stringify({
    networkId: input.networkId,
    from: input.fromAddress,
    to: input.toAddress,
    amount: amount.toString(),
    fee: effectiveFee.toString(),
    inputs: selected.map((s) => s.outpoint)
  });

  return {
    kind: "hardkas-mobile-payment-plan",
    planId: `mobile-${sha256Hex(planIdSeed).slice(0, 16)}`,
    networkId: input.networkId,
    txVersion: 0,
    from: { address: input.fromAddress },
    to: { address: input.toAddress },
    amountSompi: amount.toString(),
    feeSompi: effectiveFee.toString(),
    estimatedFeeSompi: effectiveFee.toString(),
    ...(feeLimit.source === "caller" ? { maxFeeSompi: feeLimit.maxFeeSompi.toString() } : {}),
    inputs: selected.map((s) => ({
      outpoint: s.outpoint,
      amountSompi: s.amountSompi.toString(),
      address: input.fromAddress,
      scriptPublicKey: s.scriptPublicKey,
      blockDaaScore: s.blockDaaScore,
      isCoinbase: s.isCoinbase,
      sequence: "0",
      sigOpCount: 1
    })),
    outputs: [
      {
        address: input.toAddress,
        amountSompi: amount.toString(),
        scriptPublicKey: toSpk
      }
    ],
    ...(change > 0n
      ? {
          change: {
            address: changeAddr,
            amountSompi: change.toString(),
            scriptPublicKey: changeSpk
          }
        }
      : {}),
    lockTime,
    payload
  };
}

interface SignableMobilePlan {
  /** Each input's amount, in the plan's order. */
  readonly inputAmounts: readonly bigint[];
  /** The payment, then the change when there is one: what is signed. */
  readonly outputs: ReadonlyArray<{ readonly value: bigint; readonly scriptPublicKey: { readonly version: number; readonly script: string } }>;
}

/** The script an entry of the plan pays: the one of its address; a stated script that pays something else is refused. */
function planEntryScript(
  entry: { readonly address?: unknown; readonly scriptPublicKey?: unknown } | undefined,
  networkId: string,
  role: string
): { readonly version: number; readonly script: string } {
  const address = typeof entry?.address === "string" ? entry.address : "";
  if (address === "") {
    throw new HardkasError(
      "TX_PLAN_HEADER_MISMATCH",
      `Refusing to sign: the plan's ${role} names no address. What a plan shows must be what it signs. Nothing was signed.`
    );
  }
  assertAddressMatchesNetwork(address, networkId, role);
  const own = addressToScriptPublicKey(address);
  const ownScript = { version: Number(own.version), script: String(own.script).toLowerCase() };
  const raw = entry?.scriptPublicKey as { version?: unknown; script?: unknown } | undefined;
  if (raw && typeof raw === "object") {
    const stated = { version: Number(raw.version ?? 0), script: String(raw.script ?? "").toLowerCase() };
    if (stated.version !== ownScript.version || stated.script !== ownScript.script) {
      throw new HardkasError(
        "MOBILE_OUTPUT_SCRIPT_MISMATCH",
        `Refusing to sign: the plan's ${role} shows ${address}, but its script does not pay that address. What a plan shows ` +
          `must be what it signs; this one was edited or built by a tool that does not keep them together. Nothing was signed.`,
        { metadata: { role, address } }
      );
    }
  }
  return ownScript;
}

/**
 * FORENSIC 2026-11-27 · TX-09: what the mobile signer checks before it signs anything, the guards of the main path
 * (`sdk.tx.sign`) that apply to a simple payment. A plan is data anyone can edit, so only what the plan shows is
 * signed: one payment, the recipient and amount of its header (TX_PLAN_HEADER_MISMATCH); a change, if any, back to the
 * key that signs or to the address the caller says it expects (TX_CHANGE_NOT_PAYER); every script the one its address
 * pays (MOBILE_OUTPUT_SCRIPT_MISMATCH); every amount plain decimal sompi (TX_PLAN_AMOUNT_INVALID); inputs that pay
 * exactly the outputs plus the fee the plan states (TX_VALUE_NOT_CONSERVED); a fee within the limit (FEE_EXCEEDS_MAX).
 */
function assertMobilePlanSignable(
  plan: MobilePaymentPlan,
  signerScript: string,
  opts: { readonly maxFeeSompi?: unknown; readonly expectedChangeAddress?: string | undefined }
): SignableMobilePlan {
  if (!plan || typeof plan !== "object") {
    throw new HardkasError("MOBILE_PLAN_INVALID", "Refusing to sign: no plan was given. Nothing was signed.");
  }
  if (plan.txVersion !== undefined && Number(plan.txVersion) !== 0) {
    throw new HardkasError(
      "MOBILE_PLAN_INVALID",
      `Refusing to sign: the mobile signer builds version 0 transactions only, and this plan is version ${String(plan.txVersion)}. Nothing was signed.`
    );
  }
  const networkId = String(plan.networkId ?? "");
  const inputs = Array.isArray(plan.inputs) ? plan.inputs : [];
  const outputs = Array.isArray(plan.outputs) ? plan.outputs : [];
  if (inputs.length === 0) {
    throw new HardkasError("MOBILE_PLAN_INVALID", "Refusing to sign: the plan spends no input. Nothing was signed.");
  }
  if (outputs.length !== 1) {
    throw new HardkasError(
      "MOBILE_PLAN_OUTPUTS_UNSUPPORTED",
      `Refusing to sign: a mobile payment pays one recipient (and its change back), and this plan has ${outputs.length} ` +
        `payment outputs. Nothing was signed.`,
      { metadata: { outputs: outputs.length } }
    );
  }
  const inputAmounts = inputs.map((inp, i) => planSompiOf(inp?.amountSompi, `input ${i}'s amount`));

  // the header (what an app shows) is the payment that is signed
  const payment = outputs[0]!;
  const paid = planSompiOf(payment.amountSompi, "the payment's amount");
  const declared = planSompiOf(plan.amountSompi, "the plan's amount");
  if (paid === 0n) {
    throw new HardkasError("MOBILE_PLAN_INVALID", "Refusing to sign: the plan's payment is 0 sompi. Nothing was signed.");
  }
  const problems: string[] = [];
  if (paid !== declared) problems.push(`it declares ${declared} sompi and its output pays ${paid}`);
  if (payment.address !== plan.to?.address) {
    problems.push(`it declares the recipient ${String(plan.to?.address)} and its output pays ${String(payment.address)}`);
  }
  if (problems.length > 0) {
    throw new HardkasError(
      "TX_PLAN_HEADER_MISMATCH",
      `Refusing to sign: this plan's header and outputs disagree (${problems.join("; ")}). What a plan shows must be what ` +
        `it signs; this one was edited or built by a tool that does not keep them together. Plan it again. Nothing was signed.`
    );
  }
  const signed: Array<{ value: bigint; scriptPublicKey: { version: number; script: string } }> = [
    { value: paid, scriptPublicKey: { ...planEntryScript(payment, networkId, "payment output") } }
  ];

  // the change goes back to the key that signs, or to the address the caller says it expects
  let change = 0n;
  if (plan.change) {
    change = planSompiOf(plan.change.amountSompi, "the change amount");
    if (change > 0n) {
      const changeScript = planEntryScript(plan.change, networkId, "change output");
      const expected =
        opts.expectedChangeAddress !== undefined ? addressToScriptPublicKey(opts.expectedChangeAddress) : undefined;
      const toSigner = changeScript.version === 0 && changeScript.script === signerScript;
      const toExpected =
        expected !== undefined &&
        Number(expected.version) === changeScript.version &&
        String(expected.script).toLowerCase() === changeScript.script;
      if (!toSigner && !toExpected) {
        throw new HardkasError(
          "TX_CHANGE_NOT_PAYER",
          `Refusing to sign: this plan sends its change (${change} sompi) to ${String(plan.change.address)}, which is not the ` +
            `address of the key that signs. Pass expectedChangeAddress for a change address you derive yourself. Nothing was signed.`,
          { metadata: { changeAddress: String(plan.change.address), changeSompi: change.toString() } }
        );
      }
      signed.push({ value: change, scriptPublicKey: { ...changeScript } });
    }
  }

  // what the inputs hold beyond the outputs is the fee the plan states, nothing more
  const totalIn = inputAmounts.reduce((a, b) => a + b, 0n);
  const fee = planSompiOf(plan.feeSompi, "the plan's fee");
  if (totalIn - paid - change !== fee) {
    throw new HardkasError(
      "TX_VALUE_NOT_CONSERVED",
      `Refusing to sign: the inputs hold ${totalIn} sompi and the outputs pay ${paid + change}, so the transaction would pay ` +
        `${totalIn - paid - change} sompi in fees, but the plan states a fee of ${fee}. The difference would go to the miner. ` +
        `Nothing was signed.`,
      { metadata: { inputSompi: totalIn.toString(), outputSompi: (paid + change).toString(), feeSompi: fee.toString() } }
    );
  }
  assertMobileFeeWithinLimit(fee, mobileFeeLimit(opts.maxFeeSompi, plan.maxFeeSompi), "sign");
  return { inputAmounts, outputs: signed };
}

/*
 * MAINNET-PATH-AUDIT MA-01 (2026-12-02) · the A1 contract of the PSKT signer (audit 2026-11-13), on the mobile signer. A
 * Kaspa signature does not commit to a network, and a key is the same key on every network (an HD phrase derives the same
 * keys on all of them, coin type 111111): a plan is data anyone can edit, and one labelled "testnet-10" whose input is a
 * mainnet UTXO of the signer's key passed every check, and the signature it produced was valid on mainnet. So, before
 * anything is signed:
 *  - the caller states ITS OWN network, never read from the plan (MOBILE_SIGNER_NETWORK_REQUIRED), and it must be the
 *    plan's (MOBILE_NETWORK_MISMATCH); neither is mainnet;
 *  - the caller passes what its node for that network lists at the signing address (`nodeUtxos`, e.g. the answer of
 *    `MobileKaspaRpcClient.getUtxosByAddress`), and every input must be there with the plan's amount and script
 *    (MOBILE_INPUT_NOT_ON_NETWORK), not as a covenant's UTXO (COVENANT_UTXO_NOT_PAYMENT_INPUT); no list leaves the inputs
 *    unverified and nothing is signed (MOBILE_INPUTS_UNVERIFIED, fail closed).
 */

/** The caller's own network: required, the plan's, never mainnet. Pure: reads no key. */
function assertMobileSignerNetwork(planNetworkId: unknown, callerNetworkId: unknown): string {
  assertNoHardkasKeyOnMainnet([callerNetworkId], "mobile.signMobileTransaction (the caller's network)");
  if (typeof callerNetworkId !== "string" || callerNetworkId.trim() === "") {
    throw new HardkasError(
      "MOBILE_SIGNER_NETWORK_REQUIRED",
      "Refusing to sign: pass networkId, the network you sign for (your node's), never read from the plan. A signature " +
        "does not commit to a network, and a plan is data anyone can edit. Nothing was signed."
    );
  }
  const caller = callerNetworkId.trim();
  if (typeof planNetworkId !== "string" || normalizeNet(planNetworkId) !== normalizeNet(caller)) {
    throw new HardkasError(
      "MOBILE_NETWORK_MISMATCH",
      `Refusing to sign: this plan declares network '${String(planNetworkId)}', but the signer's network is '${caller}'. ` +
        `Nothing was signed.`,
      { metadata: { planNetworkId: String(planNetworkId), signerNetworkId: caller } }
    );
  }
  return caller;
}

/** Every input of the plan, as the caller's node lists it at the signing address: unspent, same amount and script, no covenant. */
function assertMobileInputsOnSignerNetwork(
  plan: MobilePaymentPlan,
  inputAmounts: readonly bigint[],
  networkId: string,
  nodeUtxos: unknown
): void {
  if (!Array.isArray(nodeUtxos)) {
    throw new HardkasError(
      "MOBILE_INPUTS_UNVERIFIED",
      `Refusing to sign: pass nodeUtxos, what your node of ${networkId} lists at the signing address (getUtxosByAddress). ` +
        `A payment is signed only when the signer's own node lists every input it spends: a signature does not commit to ` +
        `a network, so an input of another network, mainnet included, would be signed for that network. Nothing was signed.`,
      { metadata: { networkId } }
    );
  }
  const listed = new Map<string, any>();
  for (const entry of nodeUtxos as ReadonlyArray<any>) {
    const outpoint = entry?.outpoint ?? entry?.previousOutpoint;
    const index = Number(outpoint?.index);
    if (typeof outpoint?.transactionId === "string" && Number.isSafeInteger(index)) {
      listed.set(`${outpoint.transactionId.toLowerCase()}:${index}`, entry);
    }
  }
  const missing: string[] = [];
  const differs: string[] = [];
  const covenant: string[] = [];
  plan.inputs.forEach((inp, i) => {
    const key = `${String(inp?.outpoint?.transactionId).toLowerCase()}:${Number(inp?.outpoint?.index)}`;
    const label = `input ${i} (${key})`;
    const found = listed.get(key);
    if (found === undefined) {
      missing.push(label);
      return;
    }
    if (covenantIdOfUtxo(found) !== undefined) {
      covenant.push(label);
      return;
    }
    const rawAmount = found.amountSompi ?? found.amount ?? found.utxoEntry?.amount;
    const nodeAmount = typeof rawAmount === "bigint" || /^\d+$/.test(String(rawAmount ?? "")) ? BigInt(String(rawAmount)) : undefined;
    if (nodeAmount !== inputAmounts[i]) {
      differs.push(`${label}: the node lists ${nodeAmount ?? "no amount"} sompi, the plan ${inputAmounts[i]}`);
      return;
    }
    const nodeScript = parseScriptPublicKey(found.scriptPublicKey ?? found.utxoEntry?.scriptPublicKey);
    const planScript = parseScriptPublicKey(inp?.scriptPublicKey);
    if (nodeScript !== undefined && (planScript === undefined || nodeScript.version !== planScript.version || nodeScript.script !== planScript.script)) {
      differs.push(`${label}: the node lists another script`);
    }
  });
  if (covenant.length > 0) {
    throw new HardkasError(
      "COVENANT_UTXO_NOT_PAYMENT_INPUT",
      `Refusing to sign: the node of ${networkId} lists ${covenant.join(", ")} as a covenant's UTXO; the mobile signer ` +
        `signs payments only. Nothing was signed.`,
      { metadata: { networkId, inputs: covenant } }
    );
  }
  if (missing.length > 0 || differs.length > 0) {
    const parts = [
      ...(missing.length > 0 ? [`it does not list ${missing.join(", ")} as unspent`] : []),
      ...differs
    ];
    throw new HardkasError(
      "MOBILE_INPUT_NOT_ON_NETWORK",
      `Refusing to sign: the node of ${networkId} does not back this plan's inputs (${parts.join("; ")}). An input may be ` +
        `spent, not accepted yet, or an output of another network (mainnet included); a signature would be valid wherever ` +
        `it exists. Nothing was signed.`,
      { metadata: { networkId, missing, differs } }
    );
  }
}

/**
 * Pure-JS v0 transaction signer (Schnorr or ECDSA) producing the signed transaction and its exact `tx.id`.
 * Never requires WASM and blocks mainnet with `MAINNET_SIGNING_DISABLED`.
 *
 * FORENSIC 2026-11-27 · TX-09: the plan is checked first (`assertMobilePlanSignable`), and the signature is SIGHASH_ALL
 * only: NONE, SINGLE and ANYONECANPAY let someone else change the outputs or add inputs after the signature, so any
 * other `hashType` is refused (MOBILE_SIGHASH_TYPE_UNSUPPORTED).
 *
 * MAINNET-PATH-AUDIT MA-01 (2026-12-02), a breaking change: `networkId` (the caller's own network, the plan's) and
 * `nodeUtxos` (what the caller's node of that network lists at the signing address) are required, and every input must
 * be listed there; see the contract above `assertMobileSignerNetwork`.
 */
export function signMobileTransaction(input: {
  readonly plan: MobilePaymentPlan;
  /** The network you sign for, your node's; never read from the plan, and it must be the plan's. Required. */
  readonly networkId?: string;
  /** What your node of `networkId` lists at the signing address (`getUtxosByAddress`). Every input must be there. Required. */
  readonly nodeUtxos?: ReadonlyArray<unknown>;
  readonly privateKeyHex?: string;
  readonly privateKeyBytes?: Uint8Array;
  readonly scheme?: MobileSignatureScheme;
  /** SIGHASH_ALL, the default, only: any other value is refused. */
  readonly hashType?: number;
  /** The most the transaction may pay in fees, in sompi (default MOBILE_DEFAULT_MAX_FEE_SOMPI, 0.1 KAS). */
  readonly maxFeeSompi?: bigint | number | string;
  /** A change address the caller derives itself; by default the change must go back to the key that signs. */
  readonly expectedChangeAddress?: string;
}): SignedMobileTransactionResult {
  const { plan } = input;
  assertNoHardkasKeyOnMainnet([plan?.networkId], "mobile.signMobileTransaction");
  if (input.hashType !== undefined && input.hashType !== SIGHASH_ALL) {
    throw new HardkasError(
      "MOBILE_SIGHASH_TYPE_UNSUPPORTED",
      `Refusing to sign with sighash type ${String(input.hashType)}: the mobile signer signs with SIGHASH_ALL (${SIGHASH_ALL}) ` +
        `only. NONE, SINGLE and ANYONECANPAY let someone else change the outputs or add inputs after you sign. Nothing was signed.`,
      { metadata: { hashType: String(input.hashType) } }
    );
  }
  const hashType = SIGHASH_ALL;
  // MA-01: the caller's own network, before the key is read
  const signerNetwork = assertMobileSignerNetwork(plan?.networkId, input.networkId);

  const scheme: MobileSignatureScheme = input.scheme ?? "schnorr";
  const privHex =
    input.privateKeyBytes !== undefined
      ? bytesToHex(input.privateKeyBytes)
      : String(input.privateKeyHex ?? "").trim().toLowerCase();

  if (!isValidSecp256k1PrivateKeyHex(privHex)) {
    throw new HardkasError("MOBILE_KEY_INVALID", "Private key must be a valid 32-byte secp256k1 scalar");
  }

  const expectedScript =
    scheme === "ecdsa"
      ? `21${ecdsaCompressedPublicKey(privHex)}ab`
      : `20${schnorrXOnlyPublicKey(privHex)}ac`;
  const verifyPubKey =
    scheme === "ecdsa" ? ecdsaCompressedPublicKey(privHex) : schnorrXOnlyPublicKey(privHex);

  const checked = assertMobilePlanSignable(plan, expectedScript, {
    maxFeeSompi: input.maxFeeSompi,
    expectedChangeAddress: input.expectedChangeAddress
  });
  // MA-01: every input as the caller's node lists it, before anything is signed
  assertMobileInputsOnSignerNetwork(plan, checked.inputAmounts, signerNetwork, input.nodeUtxos);
  const outputs = checked.outputs.map((o) => ({ value: o.value, scriptPublicKey: { ...o.scriptPublicKey } }));

  const sighashTx: KaspaSighashTransaction = {
    version: 0,
    inputs: plan.inputs.map((inp) => ({
      transactionId: inp.outpoint.transactionId.toLowerCase(),
      index: Number(inp.outpoint.index),
      sequence: BigInt(inp.sequence ?? "0"),
      sigOpCount: Number(inp.sigOpCount ?? 1)
    })),
    outputs,
    lockTime: BigInt(plan.lockTime ?? "0"),
    subnetworkId: NATIVE_SUBNETWORK_ID,
    gas: 0n,
    payload: plan.payload ?? ""
  };

  const utxos: KaspaSighashUtxo[] = plan.inputs.map((inp, i) => ({
    amount: checked.inputAmounts[i]!,
    scriptPublicKey: {
      version: Number(inp.scriptPublicKey.version ?? 0),
      script: String(inp.scriptPublicKey.script).toLowerCase()
    }
  }));

  const signatureScripts: string[] = [];
  for (let i = 0; i < plan.inputs.length; i++) {
    const utxo = utxos[i]!;
    if (utxo.scriptPublicKey.version !== 0 || utxo.scriptPublicKey.script !== expectedScript) {
      throw new HardkasError(
        "PRIVATE_KEY_DOES_NOT_CONTROL_INPUT",
        `Private key (${scheme}) does not control input ${i} scriptPublicKey`
      );
    }

    const rawSig =
      scheme === "ecdsa"
        ? signKaspaInputEcdsa({ tx: sighashTx, inputIndex: i, utxo, privateKey: privHex, hashType })
        : signKaspaInputSchnorr({ tx: sighashTx, inputIndex: i, utxo, privateKey: privHex, hashType });

    const verified =
      scheme === "ecdsa"
        ? verifyKaspaInputSignatureEcdsa({
            tx: sighashTx,
            inputIndex: i,
            utxo,
            publicKey: verifyPubKey,
            signature: rawSig
          })
        : verifyKaspaInputSignature({
            tx: sighashTx,
            inputIndex: i,
            utxo,
            publicKey: verifyPubKey,
            signature: rawSig
          });

    if (!verified) {
      throw new HardkasError("MOBILE_SELF_VERIFY_FAILED", `Signature self-verification failed on input ${i}`);
    }

    signatureScripts.push(buildP2pkSignatureScriptHex(rawSig, hashType));
  }

  const transactionId = computeKaspaTransactionIdV0({
    ...sighashTx,
    signatureScripts
  });

  return {
    transaction: {
      version: 0,
      inputs: plan.inputs.map((inp, idx) => ({
        previousOutpoint: {
          transactionId: inp.outpoint.transactionId.toLowerCase(),
          index: Number(inp.outpoint.index)
        },
        signatureScript: signatureScripts[idx]!,
        sequence: String(inp.sequence ?? "0"),
        sigOpCount: Number(inp.sigOpCount ?? 1)
      })),
      outputs: outputs.map((o) => ({
        value: o.value.toString(),
        scriptPublicKey: o.scriptPublicKey
      })),
      lockTime: sighashTx.lockTime.toString(),
      subnetworkId: NATIVE_SUBNETWORK_ID,
      gas: "0",
      payload: sighashTx.payload
    },
    transactionId,
    networkId: plan.networkId,
    scheme
  };
}
