import {
  HardkasError,
  PortableSigningPayload,
  PsktInspection,
  SIGHASH_ALL,
  addressToPskbScriptPublicKeyHex,
  assertMainnetTransactionsDisabled,
  base64ToBytes,
  buildP2shSignatureScriptHex,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  computeKaspaTransactionId,
  getPortableKaspaWasm,
  hexToBytes,
  sha256Hex,
  utf8ToBytes,
  type KaspaSighashTransaction,
  type KaspaSighashUtxo
} from "@hardkas/core/portable";

const MAX_PSKT_PAYLOAD_BYTES = 5 * 1024 * 1024;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HEX_EVEN_RE = /^(?:[0-9a-fA-F]{2})*$/;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const HEX_128_RE = /^[0-9a-fA-F]{128}$/;
const ALL_ZERO_128_RE = /^0{128}$/;
const UNVERSIONED_STD_SCRIPT_RE = /^(?:20[0-9a-f]{64}ac|21[0-9a-f]{66}ab|aa20[0-9a-f]{64}87)$/i;

/** Parse JSON while preserving integer tokens outside IEEE-754 safe range as `bigint`. */
export function parseLosslessJson(text: string): any {
  let i = 0;
  const n = text.length;

  const skipWs = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  };

  const fail = (msg: string): never => {
    throw new Error(`${msg} at offset ${i}`);
  };

  const readString = (): string => {
    const start = i;
    if (text[i] !== '"') fail("Expected string");
    i++;
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i));
      }
      i++;
    }
    return fail("Unterminated string");
  };

  const readNumber = (): number | bigint => {
    const start = i;
    if (text[i] === "-") i++;
    if (i >= n || text[i]! < "0" || text[i]! > "9") fail("Invalid number");
    if (text[i] === "0") {
      i++;
    } else {
      while (i < n && text[i]! >= "0" && text[i]! <= "9") i++;
    }
    let isFloat = false;
    if (text[i] === ".") {
      isFloat = true;
      i++;
      if (i >= n || text[i]! < "0" || text[i]! > "9") fail("Invalid fraction");
      while (i < n && text[i]! >= "0" && text[i]! <= "9") i++;
    }
    if (text[i] === "e" || text[i] === "E") {
      isFloat = true;
      i++;
      if (text[i] === "+" || text[i] === "-") i++;
      if (i >= n || text[i]! < "0" || text[i]! > "9") fail("Invalid exponent");
      while (i < n && text[i]! >= "0" && text[i]! <= "9") i++;
    }
    const raw = text.slice(start, i);
    if (!isFloat) {
      const num = Number(raw);
      if (Number.isSafeInteger(num)) return num;
      return BigInt(raw);
    }
    const f = Number(raw);
    if (!Number.isFinite(f)) fail("Invalid finite number");
    return f;
  };

  const readValue = (): any => {
    skipWs();
    if (i >= n) fail("Unexpected end of JSON");
    const ch = text[i];
    if (ch === "{") {
      i++;
      skipWs();
      const obj: Record<string, any> = {};
      if (text[i] === "}") {
        i++;
        return obj;
      }
      while (true) {
        skipWs();
        const key = readString();
        skipWs();
        if (text[i] !== ":") fail("Expected ':'");
        i++;
        const val = readValue();
        if (key === "__proto__") {
          Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true });
        } else {
          obj[key] = val;
        }
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return obj;
        }
        fail("Expected ',' or '}'");
      }
    }
    if (ch === "[") {
      i++;
      skipWs();
      const arr: any[] = [];
      if (text[i] === "]") {
        i++;
        return arr;
      }
      while (true) {
        arr.push(readValue());
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return arr;
        }
        fail("Expected ',' or ']'");
      }
    }
    if (ch === '"') return readString();
    if (ch === "t" && text.startsWith("true", i)) {
      i += 4;
      return true;
    }
    if (ch === "f" && text.startsWith("false", i)) {
      i += 5;
      return false;
    }
    if (ch === "n" && text.startsWith("null", i)) {
      i += 4;
      return null;
    }
    if (ch === "-" || (ch! >= "0" && ch! <= "9")) return readNumber();
    return fail(`Unexpected token '${ch}'`);
  };

  const result = readValue();
  skipWs();
  if (i !== n) fail("Trailing characters");
  return result;
}

/** Serialize PSKB JSON while emitting `bigint` integers as bare JSON numbers without precision loss. */
export function stringifyLosslessJson(value: any): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined || typeof item === "function" || typeof item === "symbol" ? "null" : stringifyLosslessJson(item))).join(",")}]`;
  }
  if (typeof value === "object") {
    const parts: string[] = [];
    for (const key of Object.keys(value)) {
      const v = value[key];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
      parts.push(`${JSON.stringify(key)}:${stringifyLosslessJson(v)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return "null";
}

export function encodePskbPayload(bundle: any[]): PortableSigningPayload {
  const jsonText = stringifyLosslessJson(bundle);
  const pskbText = `PSKB${bytesToHex(utf8ToBytes(jsonText))}`;
  const rawBytes = utf8ToBytes(pskbText);
  if (rawBytes.length > MAX_PSKT_PAYLOAD_BYTES) {
    throw new HardkasError("PSKT_PAYLOAD_TOO_LARGE", `PSKT payload exceeds max size (${MAX_PSKT_PAYLOAD_BYTES} bytes)`);
  }
  const data = bytesToBase64(rawBytes);
  const encodedBytes = base64ToBytes(data);
  const payloadHash = sha256Hex(encodedBytes);
  return {
    format: "pskt-binary-base64",
    encoding: "base64",
    data,
    byteLength: encodedBytes.length,
    payloadHash
  };
}

export function decodePskbPayload(payload: PortableSigningPayload): any[] {
  if (!payload || payload.format !== "pskt-binary-base64") {
    throw new HardkasError(
      "PSKT_PAYLOAD_FORMAT_UNSUPPORTED",
      `PSKT adapter expects format 'pskt-binary-base64', got '${String((payload as any)?.format ?? "unknown")}'`
    );
  }
  if (typeof payload.data !== "string" || payload.data.length === 0 || payload.data.length > MAX_PSKT_PAYLOAD_BYTES * 2) {
    throw new HardkasError("PSKT_PAYLOAD_MALFORMED", "The PSKT payload data is missing or invalid.");
  }
  if (!BASE64_RE.test(payload.data)) {
    throw new HardkasError("PSKT_BASE64_ERROR", "The PSKT payload is not valid base64.");
  }
  const rawBytes = base64ToBytes(payload.data);
  if (rawBytes.length > MAX_PSKT_PAYLOAD_BYTES) {
    throw new HardkasError("PSKT_PAYLOAD_TOO_LARGE", `PSKT payload exceeds max size (${MAX_PSKT_PAYLOAD_BYTES} bytes)`);
  }
  const pskbStr = bytesToUtf8(rawBytes);
  if (!pskbStr.startsWith("PSKB")) {
    throw new HardkasError("PSKT_PAYLOAD_MALFORMED", "The PSKT payload is missing the 'PSKB' bundle prefix.");
  }
  const hexBody = pskbStr.slice(4);
  if (!HEX_EVEN_RE.test(hexBody)) {
    throw new HardkasError("PSKT_PAYLOAD_MALFORMED", "The PSKT bundle body is not even-length hex.");
  }
  let parsed: unknown;
  try {
    const jsonText = bytesToUtf8(hexToBytes(hexBody, "PSKB body"));
    parsed = parseLosslessJson(jsonText);
  } catch (e: any) {
    throw new HardkasError("PSKT_DESERIALIZATION_FAILED", `Invalid PSKB bundle JSON: ${e?.message ?? e}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new HardkasError("PSKT_PAYLOAD_MALFORMED", "The PSKB bundle must be a non-empty array of PSKTs.");
  }
  return parsed;
}

export function normalizeKaspaNetworkForPskt(networkId: string): string {
  assertMainnetTransactionsDisabled("sign", [networkId], "pskt");
  const normalized = String(networkId ?? "")
    .trim()
    .toLowerCase()
    .replace(/^kaspa-/, "");
  if (!/^(?:simnet|devnet|testnet(?:-\d+)?)$/.test(normalized)) {
    throw new HardkasError("PSKT_INVALID_NETWORK", `Invalid Kaspa network ID '${networkId}'`);
  }
  return normalized;
}

export function fromPskbScriptPublicKeyHex(spkHex: unknown): { version: number; script: string } {
  if (typeof spkHex !== "string" || !/^(?:[0-9a-fA-F]{2}){2,}$/.test(spkHex)) {
    throw new HardkasError("PSKT_PAYLOAD_MALFORMED", `Invalid PSKB ScriptPublicKey hex: '${String(spkHex)}'`);
  }
  const version = parseInt(spkHex.slice(0, 4), 16);
  const script = spkHex.slice(4).toLowerCase();
  return { version, script };
}

export function toPskbScriptPublicKeyHex(spk: unknown, address?: unknown): string {
  if (spk && typeof spk === "object" && typeof (spk as any).script === "string") {
    const version = Number((spk as any).version ?? 0);
    const script = String((spk as any).script).trim().toLowerCase();
    if (!HEX_EVEN_RE.test(script)) {
      throw new HardkasError("PSKT_PLAN_INVALID", `Invalid script hex in plan: '${script}'`);
    }
    return `${version.toString(16).padStart(4, "0")}${script}`;
  }
  if (typeof spk === "string" && spk.trim() !== "") {
    const clean = spk.trim().toLowerCase();
    if (!HEX_EVEN_RE.test(clean)) {
      throw new HardkasError("PSKT_PLAN_INVALID", `Invalid scriptPublicKey hex: '${clean}'`);
    }
    if (UNVERSIONED_STD_SCRIPT_RE.test(clean)) {
      return `0000${clean}`;
    }
    if (clean.length >= 4) {
      return clean;
    }
  }
  if (typeof address === "string" && address.trim() !== "") {
    return addressToPskbScriptPublicKeyHex(address.trim());
  }
  throw new HardkasError("PSKT_PLAN_INVALID", "Plan entry is missing both scriptPublicKey and address");
}

function toJsonInteger(v: bigint | number | string): number | bigint {
  const b = typeof v === "bigint" ? v : BigInt(String(v).trim());
  if (b >= BigInt(Number.MIN_SAFE_INTEGER) && b <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(b);
  }
  return b;
}

export function exportPlanToPskbBundle(plan: any): any[] {
  if (!plan || typeof plan !== "object") {
    throw new HardkasError("PSKT_PLAN_INVALID", "Cannot export empty or non-object plan");
  }
  if (typeof plan.networkId === "string" && plan.networkId.trim() !== "") {
    assertMainnetTransactionsDisabled("sign", [plan.networkId, (plan as any)?.execution?.network], "pskt.exportPlan");
  }
  const rawInputs = Array.isArray(plan.inputs)
    ? plan.inputs
    : Array.isArray(plan.selectedUtxos)
      ? plan.selectedUtxos
      : [];

  const inputs = rawInputs.map((inp: any, idx: number) => {
    const outpoint = inp?.outpoint ?? inp?.previousOutpoint;
    const txId = String(outpoint?.transactionId ?? "").trim().toLowerCase();
    const index = Number(outpoint?.index ?? 0);
    if (!HEX_64_RE.test(txId) || !Number.isInteger(index) || index < 0) {
      throw new HardkasError("PSKT_PLAN_INVALID", `Plan input ${idx} has an invalid previousOutpoint`);
    }
    const rawAmount = inp?.amountSompi ?? inp?.amount ?? inp?.utxoEntry?.amount;
    if (rawAmount === undefined || rawAmount === null) {
      throw new HardkasError("PSKT_PLAN_INVALID", `Plan input ${idx} is missing amountSompi`);
    }
    const spkHex = toPskbScriptPublicKeyHex(
      inp?.scriptPublicKey ?? inp?.utxoEntry?.scriptPublicKey,
      inp?.address ?? inp?.utxoEntry?.address ?? plan?.from?.address
    );
    const seq = inp?.sequence !== undefined && inp?.sequence !== null ? toJsonInteger(inp.sequence) : null;
    const bip32Derivations: Record<string, null> = {};
    if (inp?.bip32Derivations && typeof inp.bip32Derivations === "object") {
      for (const pk of Object.keys(inp.bip32Derivations)) {
        bip32Derivations[pk] = null;
      }
    }
    return {
      utxoEntry: {
        amount: toJsonInteger(rawAmount),
        scriptPublicKey: spkHex,
        blockDaaScore: toJsonInteger(inp?.blockDaaScore ?? inp?.utxoEntry?.blockDaaScore ?? 0),
        isCoinbase: Boolean(inp?.isCoinbase ?? inp?.utxoEntry?.isCoinbase ?? false),
        covenantId: inp?.covenantId ?? inp?.utxoEntry?.covenantId ?? null
      },
      previousOutpoint: {
        transactionId: txId,
        index
      },
      sequence: seq,
      minTime: inp?.minTime != null ? toJsonInteger(inp.minTime) : null,
      partialSigs: {},
      sighashType: Number(inp?.sighashType ?? 1),
      redeemScript: inp?.redeemScript ? String(inp.redeemScript).toLowerCase() : null,
      sigOpCount: inp?.sigOpCount != null ? Number(inp.sigOpCount) : 1,
      bip32Derivations,
      finalScriptSig: null,
      proprietaries: {}
    };
  });

  const rawOutputs = Array.isArray(plan.outputs) ? [...plan.outputs] : [];
  if (plan.change && plan.change.amountSompi != null && BigInt(String(plan.change.amountSompi)) > 0n) {
    rawOutputs.push(plan.change);
  }
  const outputs = rawOutputs.map((out: any, idx: number) => {
    const rawAmount = out?.amountSompi ?? out?.amount ?? out?.value;
    if (rawAmount === undefined || rawAmount === null) {
      throw new HardkasError("PSKT_PLAN_INVALID", `Plan output ${idx} is missing amountSompi`);
    }
    const spkHex = toPskbScriptPublicKeyHex(out?.scriptPublicKey, out?.address);
    const covenant =
      out?.covenant && typeof out.covenant === "object"
        ? {
            authorizingInput: Number(out.covenant.authorizingInput),
            covenantId: String(out.covenant.covenantId).toLowerCase()
          }
        : null;
    return {
      amount: toJsonInteger(rawAmount),
      scriptPublicKey: spkHex,
      redeemScript: out?.redeemScript ? String(out.redeemScript).toLowerCase() : null,
      bip32Derivations: {},
      covenant,
      proprietaries: {}
    };
  });

  const inner = {
    global: {
      version: 1,
      txVersion: Number(plan.txVersion ?? 0),
      fallbackLockTime: plan.lockTime != null ? toJsonInteger(plan.lockTime) : null,
      inputsModifiable: false,
      outputsModifiable: false,
      inputCount: inputs.length,
      outputCount: outputs.length,
      xpubs: {},
      id: null,
      proprietaries: {},
      payload: typeof plan.payload === "string" && plan.payload.length > 0 ? plan.payload.toLowerCase() : null
    },
    inputs,
    outputs
  };

  return [inner];
}

/** Matches rusty-kaspa `build_unsigned_tx` lockTime derivation (max input minTime else global.fallbackLockTime else 0). */
export function resolvePskbLockTime(inner: any): bigint {
  let maxMinTime: bigint | undefined;
  for (const inp of inner?.inputs ?? []) {
    if (inp?.minTime !== undefined && inp?.minTime !== null) {
      const mt = BigInt(inp.minTime);
      if (maxMinTime === undefined || mt > maxMinTime) maxMinTime = mt;
    }
  }
  if (maxMinTime !== undefined) return maxMinTime;
  const fallback = inner?.global?.fallbackLockTime;
  return fallback !== undefined && fallback !== null ? BigInt(fallback) : 0n;
}

export function innerToSighashModel(
  inner: any,
  opts: { requireUtxos?: boolean } = {}
): { readonly tx: KaspaSighashTransaction; readonly utxos: ReadonlyArray<KaspaSighashUtxo | undefined> } {
  const version = Number(inner?.global?.txVersion ?? 0);
  const rawInputs: any[] = Array.isArray(inner?.inputs) ? inner.inputs : [];
  const rawOutputs: any[] = Array.isArray(inner?.outputs) ? inner.outputs : [];

  const inputs = rawInputs.map((inp: any, idx: number) => {
    const txId = String(inp?.previousOutpoint?.transactionId ?? "").toLowerCase();
    const index = Number(inp?.previousOutpoint?.index ?? 0);
    if (!HEX_64_RE.test(txId)) {
      throw new HardkasError("PSKT_PAYLOAD_MALFORMED", `PSKT input ${idx} has invalid transactionId`);
    }
    return {
      transactionId: txId,
      index,
      sequence: inp?.sequence !== undefined && inp?.sequence !== null ? BigInt(inp.sequence) : 0xFFFF_FFFF_FFFF_FFFFn,
      sigOpCount: Number(inp?.sigOpCount ?? 1)
    };
  });

  const outputs = rawOutputs.map((out: any) => ({
    value: BigInt(out?.amount ?? 0),
    scriptPublicKey: fromPskbScriptPublicKeyHex(out?.scriptPublicKey),
    ...(out?.covenant && typeof out.covenant === "object"
      ? {
          covenant: {
            authorizingInput: Number(out.covenant.authorizingInput),
            covenantId: String(out.covenant.covenantId).toLowerCase()
          }
        }
      : {})
  }));

  const utxos = rawInputs.map((inp: any, idx: number) => {
    if (!inp?.utxoEntry) {
      if (opts.requireUtxos) {
        throw new HardkasError("PSKT_MISSING_UTXO", `PSKT input ${idx} is missing utxoEntry`);
      }
      return undefined;
    }
    return {
      amount: BigInt(inp.utxoEntry.amount),
      scriptPublicKey: fromPskbScriptPublicKeyHex(inp.utxoEntry.scriptPublicKey)
    };
  });

  return {
    tx: {
      version,
      inputs,
      outputs,
      lockTime: resolvePskbLockTime(inner),
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: typeof inner?.global?.payload === "string" ? inner.global.payload : ""
    },
    utxos
  };
}

export function buildWasmTransactionFromInner(
  k: any,
  inner: any,
  opts: { includeSignatureScripts?: boolean; includeUtxos?: boolean } = {}
) {
  const inputs = (inner?.inputs ?? []).map((inp: any, idx: number) => {
    const txId = String(inp?.previousOutpoint?.transactionId ?? "").toLowerCase();
    const index = Number(inp?.previousOutpoint?.index ?? 0);
    if (!HEX_64_RE.test(txId)) {
      throw new HardkasError("PSKT_PAYLOAD_MALFORMED", `PSKT input ${idx} has invalid transactionId`);
    }
    const sequence = inp?.sequence !== undefined && inp?.sequence !== null ? BigInt(inp.sequence) : 0xFFFF_FFFF_FFFF_FFFFn;
    const signatureScript = opts.includeSignatureScripts ? String(inp?.finalScriptSig ?? "") : "";
    const sigOpCount = Number(inp?.sigOpCount ?? 1);
    const entry: Record<string, any> = {
      previousOutpoint: { transactionId: txId, index },
      signatureScript,
      sequence,
      sigOpCount
    };
    if (opts.includeUtxos) {
      if (!inp?.utxoEntry) {
        throw new HardkasError("PSKT_MISSING_UTXO", `PSKT input ${idx} is missing utxoEntry`);
      }
      const spk = fromPskbScriptPublicKeyHex(inp.utxoEntry.scriptPublicKey);
      entry.utxo = {
        outpoint: { transactionId: txId, index },
        amount: BigInt(inp.utxoEntry.amount),
        scriptPublicKey: new k.ScriptPublicKey(spk.version, spk.script),
        blockDaaScore: BigInt(inp.utxoEntry.blockDaaScore ?? 0),
        isCoinbase: Boolean(inp.utxoEntry.isCoinbase ?? false)
      };
    }
    return entry;
  });

  const outputs = (inner?.outputs ?? []).map((out: any) => {
    const spk = fromPskbScriptPublicKeyHex(out?.scriptPublicKey);
    const base: Record<string, any> = {
      value: BigInt(out?.amount ?? 0),
      scriptPublicKey: new k.ScriptPublicKey(spk.version, spk.script)
    };
    if (out?.covenant && typeof out.covenant === "object") {
      base.covenant = {
        authorizingInput: Number(out.covenant.authorizingInput),
        covenantId: String(out.covenant.covenantId).toLowerCase()
      };
    }
    return base;
  });

  return new k.Transaction({
    version: Number(inner?.global?.txVersion ?? 0),
    inputs,
    outputs,
    lockTime: resolvePskbLockTime(inner),
    subnetworkId: "00".repeat(20),
    gas: 0n,
    payload: typeof inner?.global?.payload === "string" ? inner.global.payload : ""
  });
}

export function extractSignedInputsValidation(inputs: ReadonlyArray<{ signatureScript: string }>, payloadHash: string): void {
  const unsigned = inputs
    .map((input, index) => ({ index, script: input.signatureScript }))
    .filter(({ script }) => typeof script !== "string" || !/^(?:[0-9a-fA-F]{2})+$/.test(script))
    .map(({ index }) => index);
  if (unsigned.length > 0) {
    throw new HardkasError(
      "PSKT_EXTRACTED_INPUT_UNSIGNED",
      `The extracted transaction has an empty or malformed signature script on input(s) ${unsigned.join(", ")}: it is not signed there, and the node would refuse it. Nothing was extracted.`,
      { metadata: { inputs: unsigned, payloadHash } }
    );
  }
}

export function unsignedSkeletonOf(inner: any): string {
  return stringifyLosslessJson({
    global: {
      version: inner?.global?.version ?? 1,
      txVersion: inner?.global?.txVersion ?? 0,
      fallbackLockTime: inner?.global?.fallbackLockTime ?? null,
      inputsModifiable: inner?.global?.inputsModifiable ?? false,
      outputsModifiable: inner?.global?.outputsModifiable ?? false,
      payload: inner?.global?.payload ?? null
    },
    inputs: (inner?.inputs ?? []).map((inp: any) => ({
      utxoEntry: inp?.utxoEntry ?? null,
      previousOutpoint: inp?.previousOutpoint ?? null,
      sequence: inp?.sequence ?? null,
      minTime: inp?.minTime ?? null,
      sighashType: inp?.sighashType ?? 1,
      redeemScript: inp?.redeemScript ?? null,
      sigOpCount: inp?.sigOpCount ?? 1
    })),
    outputs: (inner?.outputs ?? []).map((out: any) => ({
      amount: out?.amount ?? 0,
      scriptPublicKey: out?.scriptPublicKey ?? "",
      redeemScript: out?.redeemScript ?? null,
      covenant: out?.covenant ?? null
    }))
  });
}

export function computePskbUnsignedTxId(inner: any, wasmModule?: any): string | undefined {
  const { tx } = innerToSighashModel(inner);
  const k = wasmModule ?? getPortableKaspaWasm();
  if (tx.version === 0 || k) {
    return computeKaspaTransactionId(tx, k);
  }
  return undefined;
}

export function inspectPskbPayload(payload: PortableSigningPayload, wasmModule?: any): PsktInspection {
  const bundle = decodePskbPayload(payload);
  const inner = bundle[0];
  const unsignedTransactionId = computePskbUnsignedTxId(inner, wasmModule);

  let fee: string | undefined;
  const inputs = inner?.inputs ?? [];
  const outputs = inner?.outputs ?? [];
  if (inputs.length > 0 && inputs.every((inp: any) => inp?.utxoEntry?.amount != null)) {
    const totalIn = inputs.reduce((acc: bigint, inp: any) => acc + BigInt(inp.utxoEntry.amount), 0n);
    const totalOut = outputs.reduce((acc: bigint, out: any) => acc + BigInt(out?.amount ?? 0), 0n);
    if (totalIn >= totalOut) {
      fee = (totalIn - totalOut).toString();
    }
  }

  let mass: string | undefined;
  const k = wasmModule ?? getPortableKaspaWasm();
  if (k) {
    try {
      const wasmTx = buildWasmTransactionFromInner(k, inner, {
        includeSignatureScripts: false,
        includeUtxos: false
      });
      mass = String(k.calculateTransactionMass("testnet-10", wasmTx));
    } catch {
      mass = undefined;
    }
  }

  return {
    ...(unsignedTransactionId !== undefined ? { unsignedTransactionId } : {}),
    ...(fee !== undefined ? { fee } : {}),
    ...(mass !== undefined ? { mass } : {})
  };
}

export function combinePskbPayloads(
  payloads: readonly PortableSigningPayload[],
  wasmModule?: any
): PortableSigningPayload {
  if (!Array.isArray(payloads) || payloads.length < 2) {
    throw new HardkasError("PSKT_COMBINE_INSUFFICIENT_PAYLOADS", "Need at least 2 payloads to combine");
  }
  const decoded = payloads.map((p) => decodePskbPayload(p));
  const baseBundle = decoded[0]!;
  const baseMeta = baseBundle.map((inner: any) => ({
    txId: computePskbUnsignedTxId(inner, wasmModule),
    skeleton: unsignedSkeletonOf(inner)
  }));

  for (let b = 1; b < decoded.length; b++) {
    const otherBundle = decoded[b]!;
    if (otherBundle.length !== baseBundle.length) {
      throw new HardkasError("PSKT_UNSIGNED_TX_MISMATCH", "Cannot combine PSKB bundles of different lengths");
    }
    for (let i = 0; i < baseBundle.length; i++) {
      const baseInner = baseBundle[i]!;
      const otherInner = otherBundle[i]!;
      const otherTxId = computePskbUnsignedTxId(otherInner, wasmModule);
      if (
        (baseMeta[i]!.txId !== undefined && otherTxId !== undefined && otherTxId !== baseMeta[i]!.txId) ||
        unsignedSkeletonOf(otherInner) !== baseMeta[i]!.skeleton
      ) {
        throw new HardkasError("PSKT_UNSIGNED_TX_MISMATCH", "Cannot combine PSKTs for different unsigned transactions");
      }
      for (let idx = 0; idx < (baseInner.inputs?.length ?? 0); idx++) {
        const baseInp = baseInner.inputs[idx];
        const otherInp = otherInner.inputs[idx];

        const baseSigs = baseInp.partialSigs ?? (baseInp.partialSigs = {});
        for (const [pub, sig] of Object.entries(otherInp.partialSigs ?? {})) {
          if (baseSigs[pub] !== undefined) {
            if (stringifyLosslessJson(baseSigs[pub]).toLowerCase() !== stringifyLosslessJson(sig).toLowerCase()) {
              throw new HardkasError(
                "PSKT_COMBINE_CONFLICT",
                `Conflicting partial signature on input ${idx} for public key ${pub}`
              );
            }
          } else {
            baseSigs[pub] = sig;
          }
        }

        const baseDeriv = baseInp.bip32Derivations ?? (baseInp.bip32Derivations = {});
        for (const [pub, val] of Object.entries(otherInp.bip32Derivations ?? {})) {
          if (baseDeriv[pub] !== undefined && val !== null && baseDeriv[pub] !== null) {
            if (stringifyLosslessJson(baseDeriv[pub]) !== stringifyLosslessJson(val)) {
              throw new HardkasError(
                "PSKT_COMBINE_CONFLICT",
                `Conflicting bip32Derivation on input ${idx} for public key ${pub}`
              );
            }
          } else if (baseDeriv[pub] === undefined) {
            baseDeriv[pub] = val;
          }
        }

        if (otherInp.finalScriptSig != null) {
          if (
            baseInp.finalScriptSig != null &&
            String(baseInp.finalScriptSig).toLowerCase() !== String(otherInp.finalScriptSig).toLowerCase()
          ) {
            throw new HardkasError("PSKT_COMBINE_CONFLICT", `Conflicting finalScriptSig on input ${idx}`);
          }
          baseInp.finalScriptSig = otherInp.finalScriptSig;
        }
      }
    }
  }

  return encodePskbPayload(baseBundle);
}

export function finalizePskbPayload(payload: PortableSigningPayload): PortableSigningPayload {
  const bundle = decodePskbPayload(payload);

  for (const inner of bundle) {
    for (let idx = 0; idx < (inner.inputs?.length ?? 0); idx++) {
      const inp = inner.inputs[idx];
      if (typeof inp.finalScriptSig === "string" && inp.finalScriptSig.length > 0 && /^(?:[0-9a-fA-F]{2})+$/.test(inp.finalScriptSig)) {
        if (inp.sequence === null || inp.sequence === undefined) {
          inp.sequence = 0xFFFF_FFFF_FFFF_FFFFn;
        }
        continue;
      }

      const partialEntries = Object.entries(inp.partialSigs ?? {}).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0
      );
      if (partialEntries.length === 0) {
        throw new HardkasError(
          "PSKT_FINALIZATION_FAILED",
          `PSKT input ${idx} has no partial signatures and no finalScriptSig`
        );
      }

      const sighashByte = Number(inp.sighashType ?? SIGHASH_ALL) & 0xff;
      const sigHexList: string[] = [];
      for (const [pub, sigVal] of partialEntries) {
        const sigObj = sigVal as any;
        const sigHex =
          typeof sigObj?.schnorr === "string"
            ? sigObj.schnorr
            : typeof sigObj?.ecdsa === "string"
              ? sigObj.ecdsa
              : undefined;
        if (!sigHex || !HEX_128_RE.test(sigHex) || ALL_ZERO_128_RE.test(sigHex)) {
          throw new HardkasError(
            "PSKT_FINALIZATION_FAILED",
            `PSKT input ${idx} has an invalid signature for public key ${pub}`
          );
        }
        sigHexList.push(sigHex.toLowerCase());
      }

      if (typeof inp.redeemScript === "string" && inp.redeemScript.length > 0 && !/^(?:[0-9a-fA-F]{2})+$/.test(inp.redeemScript)) {
        throw new HardkasError("PSKT_FINALIZATION_FAILED", `PSKT input ${idx} has malformed redeemScript`);
      }

      inp.finalScriptSig = buildP2shSignatureScriptHex(sigHexList, inp.redeemScript ?? null, sighashByte);
      if (inp.sequence === null || inp.sequence === undefined) {
        inp.sequence = 0xFFFF_FFFF_FFFF_FFFFn;
      }
    }
  }

  return encodePskbPayload(bundle);
}

export function extractPskbTransaction(
  payload: PortableSigningPayload,
  networkId: string,
  wasmModule?: any
): any {
  const normalizedNet = normalizeKaspaNetworkForPskt(networkId);
  const bundle = decodePskbPayload(payload);
  if (bundle.length !== 1) {
    throw new HardkasError(
      "PSKT_EXTRACTION_FAILED",
      `Cannot extract single transaction from PSKB bundle of length ${bundle.length}`
    );
  }

  const inner = bundle[0];
  const rawInputs = inner?.inputs ?? [];
  for (let idx = 0; idx < rawInputs.length; idx++) {
    if (rawInputs[idx]?.finalScriptSig === null || rawInputs[idx]?.finalScriptSig === undefined) {
      throw new HardkasError("PSKT_NOT_FINALIZED", `PSKT input ${idx} is not finalized for extraction`);
    }
  }

  const mappedInputs = rawInputs.map((inp: any) => ({
    previousOutpoint: {
      transactionId: String(inp.previousOutpoint.transactionId).toLowerCase(),
      index: Number(inp.previousOutpoint.index)
    },
    signatureScript: String(inp.finalScriptSig ?? ""),
    sequence: String(inp.sequence != null ? BigInt(inp.sequence) : 0xFFFF_FFFF_FFFF_FFFFn),
    sigOpCount: Number(inp.sigOpCount ?? 1)
  }));

  extractSignedInputsValidation(mappedInputs, payload.payloadHash);

  const { tx } = innerToSighashModel(inner);
  const k = wasmModule ?? getPortableKaspaWasm();
  const transactionId = computeKaspaTransactionId(
    {
      ...tx,
      signatureScripts: mappedInputs.map((i: any) => i.signatureScript)
    },
    k
  );

  let massStr = "0";
  if (k) {
    try {
      const wasmTx = buildWasmTransactionFromInner(k, inner, {
        includeSignatureScripts: true,
        includeUtxos: false
      });
      massStr = String(k.calculateTransactionMass(normalizedNet, wasmTx));
    } catch {
      massStr = "0";
    }
  }

  const mappedOutputs = (inner?.outputs ?? []).map((o: any) => {
    const spk = fromPskbScriptPublicKeyHex(o.scriptPublicKey);
    return {
      value: String(o.amount),
      scriptPublicKey: {
        version: spk.version,
        script: spk.script
      }
    };
  });

  return {
    transaction: {
      version: tx.version,
      mass: massStr,
      lockTime: String(tx.lockTime),
      inputs: mappedInputs,
      outputs: mappedOutputs,
      payload: tx.payload,
      subnetworkId: tx.subnetworkId
    },
    transactionId,
    transactionVersion: tx.version,
    networkId: normalizedNet,
    sourcePayloadHash: payload.payloadHash
  };
}
