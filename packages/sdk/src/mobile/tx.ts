import {
  HardkasError,
  SIGHASH_ALL,
  addressToScriptPublicKey,
  assertMainnetTransactionsDisabled,
  buildP2pkSignatureScriptHex,
  computeKaspaTransactionIdV0,
  decodeKaspaAddress,
  ecdsaCompressedPublicKey,
  isValidSecp256k1PrivateKeyHex,
  kaspaNetworkIdForPrefix,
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

function normalizeScriptPublicKey(
  rawSpk: unknown,
  fallbackAddress: string
): { readonly version: number; readonly script: string } {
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
  return addressToScriptPublicKey(fallbackAddress);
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

/**
 * Pure-JS v0 transaction signer (Schnorr or ECDSA) producing a consensus-valid transaction + exact `tx.id`.
 * Never requires WASM and blocks mainnet with `MAINNET_SIGNING_DISABLED`.
 */
export function signMobileTransaction(input: {
  readonly plan: MobilePaymentPlan;
  readonly privateKeyHex?: string;
  readonly privateKeyBytes?: Uint8Array;
  readonly scheme?: MobileSignatureScheme;
  readonly hashType?: number;
}): SignedMobileTransactionResult {
  const { plan } = input;
  assertMainnetTransactionsDisabled("sign", [plan?.networkId], "mobile.signMobileTransaction");

  const scheme: MobileSignatureScheme = input.scheme ?? "schnorr";
  const hashType = input.hashType ?? SIGHASH_ALL;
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

  const outputs = [
    ...plan.outputs,
    ...(plan.change && BigInt(plan.change.amountSompi) > 0n ? [plan.change] : [])
  ].map((o) => ({
    value: BigInt(o.amountSompi),
    scriptPublicKey: {
      version: Number(o.scriptPublicKey.version ?? 0),
      script: String(o.scriptPublicKey.script).toLowerCase()
    }
  }));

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

  const utxos: KaspaSighashUtxo[] = plan.inputs.map((inp) => ({
    amount: BigInt(inp.amountSompi),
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
