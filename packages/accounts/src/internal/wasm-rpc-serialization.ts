const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const U16_MAX = 0xffff;

function serializationError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

const shown = (value: unknown): string => (typeof value === "string" ? JSON.stringify(value) : String(value));

/**
 * An exact non-negative integer from a bigint, a safe-integer JS number or a decimal string. FINDINGS-CHECK 2026-12-02
 * (P0): a JS number past 2^53 is refused, never read (it was already rounded when it was made), and so is a fraction,
 * NaN, a negative value, a non-decimal string or any other type.
 */
function exactNonNegative(value: unknown, field: string): bigint {
  let n: bigint;
  if (typeof value === "bigint") n = value;
  else if (typeof value === "number") {
    if (!Number.isInteger(value)) throw serializationError("RPC_SERIALIZATION_INVALID_INTEGER", `${field} ${shown(value)} is not an integer`);
    if (!Number.isSafeInteger(value)) {
      throw serializationError("RPC_SERIALIZATION_UNSAFE_INTEGER", `${field} ${shown(value)} exceeds 2^53 as a JS number (its exact value is already lost)`);
    }
    n = BigInt(value);
  } else if (typeof value === "string" && /^\d+$/.test(value)) n = BigInt(value);
  else throw serializationError("RPC_SERIALIZATION_INVALID_INTEGER", `${field} ${shown(value)} is not a non-negative integer`);
  if (n < 0n) throw serializationError("RPC_SERIALIZATION_INVALID_INTEGER", `${field} ${n} is negative`);
  return n;
}

/**
 * Integer fields the RPC shape carries as JSON numbers. FINDINGS-CHECK 2026-12-02 (P0): every type is held to the same
 * rule, an exact integer from 0 to 2^53 − 1. Above it: RPC_SERIALIZATION_UNSAFE_INTEGER; anything else:
 * RPC_SERIALIZATION_INVALID_INTEGER. Nothing is rounded or read as 0. Only a bigint above 2^53 used to be refused: a
 * decimal string or a number above it was rounded (`Number("18446744073709551615")` is 18446744073709551616, a field of a
 * transaction other than the one signed) and a non-numeric string became NaN. A u64 field above 2^53 (a sequence with the
 * disable bit, u64::MAX) is refused here, not rounded; a caller that needs one sets the exact bigint on the RPC object
 * (the wire carries u64 fields as bigints).
 */
function toRpcNumber(value: unknown, field: string): number {
  const n = exactNonNegative(value, field);
  if (n > MAX_SAFE) throw serializationError("RPC_SERIALIZATION_UNSAFE_INTEGER", `${field} ${n} exceeds 2^53`);
  return Number(n);
}

/** An output amount, exact, as a decimal string (u64): FINDINGS-CHECK 2026-12-02 (P0), the rule of `toRpcNumber`. */
function toRpcAmount(value: unknown, field: string): string {
  const n = exactNonNegative(value, field);
  if (n > U64_MAX) throw serializationError("RPC_SERIALIZATION_UNSAFE_INTEGER", `${field} ${n} exceeds u64`);
  return n.toString();
}

/**
 * The compute budget a plan states for input `index` (undefined when it states none), as the internal signer reads it:
 * v1, the input's own budget or else the plan-level one; v0, the plan-level one. RPC_COMPUTE_BUDGET_INVALID when it is not
 * a u16.
 */
function plannedComputeBudget(plan: any, index: number): number | undefined {
  if (!plan) return undefined;
  const own = plan.txVersion === 1 ? plan.inputs?.[index]?.computeBudget : undefined;
  const stated = own ?? plan.computeBudget;
  if (stated === undefined || stated === null) return undefined;
  const n =
    typeof stated === "number"
      ? stated
      : typeof stated === "bigint"
        ? (stated <= BigInt(U16_MAX) && stated >= 0n ? Number(stated) : Number.NaN)
        : typeof stated === "string" && /^\d{1,5}$/.test(stated)
          ? Number(stated)
          : Number.NaN;
  if (!Number.isInteger(n) || n < 0 || n > U16_MAX) {
    throw serializationError("RPC_COMPUTE_BUDGET_INVALID", `the plan's compute budget for input ${index} (${shown(stated)}) is not a u16`);
  }
  return n;
}

function storageMassOf(txInner: any): number {
  const value = txInner.storageMass ?? txInner.mass;
  if (value === undefined || value === null) {
    throw new Error("RPC_STORAGE_MASS_MISSING: the serialized transaction carries no storageMass commitment");
  }
  return toRpcNumber(value, "storageMass");
}

/**
 * Maps a WASM transaction to the RPC shape. Accepts `tx.serializeToObject()`
 * (preferred: amounts stay exact bigints) or a JSON string.
 */
export function parseWasmTxToRpc(wasmTx: string | object, signedTx?: any, inputOverrides?: Record<number, { signatureScript: string }>, plan?: any): any {
  let parsed: any;
  if (typeof wasmTx === "string") {
    try {
      parsed = JSON.parse(wasmTx);
    } catch (e) {
      throw new Error("Failed to parse WASM transaction JSON: " + String(e));
    }
  } else {
    parsed = wasmTx;
  }

  // Handle both flattened `outputs` and wrapped `{ tx: { inner: ... } }` representations
  // Also handle another wrapping level sometimes seen in fixtures
  while (typeof parsed === "string") {
    parsed = JSON.parse(parsed);
  }

  const txInner = parsed.outputs ? parsed : (parsed.tx ? parsed.tx.inner : parsed.inner);
  if (!txInner) throw new Error("Could not find inner tx data");

  // (`??`, not `||`: a NaN or "" field is refused by toRpcNumber, never read as 0)
  const version = toRpcNumber(txInner.version ?? 0, "version");
  const numInputs = txInner.inputs ? txInner.inputs.length : 0;

  if (inputOverrides) {
    for (const idxStr of Object.keys(inputOverrides)) {
      const idx = parseInt(idxStr, 10);
      if (isNaN(idx) || idx < 0 || idx >= numInputs) {
        throw new Error(`INVALID_UNLOCKER_INPUT_INDEX: Unlocker provided for non-existent input index ${idxStr}`);
      }
    }
  }

  function toHex(arr: Uint8Array | number[]): string {
    if (!arr) return "";
    return Buffer.from(arr as any).toString("hex");
  }

  return {
    version: version,
    inputs: (txInner.inputs || []).map((i: any, idx: number) => {
      const isFlattened = !!i.previousOutpoint || !!i.transactionId;
      const prevOut = isFlattened ? (i.previousOutpoint || i) : i.inner.previousOutpoint.inner;
      const originalSigScript = isFlattened ? (i.signatureScript || "") : toHex(i.inner.signatureScript);
      const originalSigOpCount = isFlattened ? i.sigOpCount : i.inner.sigOpCount;
      const computeBudget = isFlattened ? i.computeBudget : i.inner.computeBudget;
      
      const override = inputOverrides ? inputOverrides[idx] : undefined;
      const finalSigScript = override ? override.signatureScript : originalSigScript;

      if (!finalSigScript || finalSigScript.length === 0 || !/^[0-9a-fA-F]+$/.test(finalSigScript)) {
        throw new Error(`INVALID_SIGNATURE_SCRIPT: Missing or invalid hex signature script at input ${idx}`);
      }

      const sigOpCount = version === 1 ? 0 : (originalSigOpCount !== undefined ? toRpcNumber(originalSigOpCount, "sigOpCount") : 1);
      
      if (version === 1 && sigOpCount !== 0) {
        throw new Error("INVALID_V1_SIG_OP_COUNT: V1 transactions must have sigOpCount = 0.");
      }
      
      // FINDINGS-CHECK 2026-12-02 (P0): the budget sent is the one the transaction was built and signed with (a v1 id
      // covers it). A budget the plan states is CHECKED against it and never written over it: the plan-level value used
      // to replace every input's own budget in the payload, unchecked (NaN, a fraction, past u16), so the payload could
      // carry budgets the signed transaction does not have.
      const finalComputeBudget = toRpcNumber(computeBudget ?? 0, `input ${idx} computeBudget`);
      if (finalComputeBudget > U16_MAX) {
        throw serializationError("RPC_COMPUTE_BUDGET_INVALID", `input ${idx} carries compute budget ${finalComputeBudget}, which is not a u16`);
      }
      const planned = plannedComputeBudget(plan, idx);
      if (planned !== undefined && planned !== finalComputeBudget) {
        throw serializationError(
          "RPC_COMPUTE_BUDGET_MISMATCH",
          `input ${idx} of the transaction carries compute budget ${finalComputeBudget}; the plan states ${planned}. Nothing was serialized.`
        );
      }

      return {
        previousOutpoint: {
          transactionId: prevOut.transactionId,
          index: toRpcNumber(prevOut.index ?? 0, `input ${idx} index`)
        },
        signatureScript: finalSigScript,
        sequence: toRpcNumber(isFlattened ? (i.sequence ?? 0) : (i.inner.sequence ?? 0), `input ${idx} sequence`),
        sigOpCount: sigOpCount,
        computeBudget: finalComputeBudget
      };
    }),
    outputs: (txInner.outputs || []).map((o: any, idx: number) => {
      const isFlattened = !!o.scriptPublicKey || !!o.script_public_key || !!o.value || !!o.amount;
      const innerOut = isFlattened ? o : o.inner;
      const scriptObj = innerOut.scriptPublicKey || innerOut.script_public_key;

      const ret: any = {
        amount: toRpcAmount(innerOut.value || innerOut.amount || 0, `output ${idx} amount`),
        scriptPublicKey: {
          version: typeof scriptObj === 'string' ? parseInt(scriptObj.substring(0, 4), 16) || 0 : (scriptObj.version || 0),
          scriptPublicKey: typeof scriptObj === 'string' ? scriptObj.substring(4) : (scriptObj.scriptPublicKey || scriptObj.script || "")
        }
      };

      if (innerOut.covenant) {
        ret.covenant = {
          authorizingInput: innerOut.covenant.authorizingInput !== undefined ? innerOut.covenant.authorizingInput : 0,
          covenantId: typeof innerOut.covenant.covenantId === 'string' ? innerOut.covenant.covenantId : ""
        };
      } else if (signedTx && typeof signedTx.outputs === "function") {
        const outputs = signedTx.outputs();
        if (outputs && outputs[idx] && outputs[idx].covenant) {
          const cov = outputs[idx].covenant;
          ret.covenant = {
            authorizingInput: cov.authorizingInput !== undefined ? cov.authorizingInput : 0,
            covenantId: typeof cov.covenantId === 'string' ? cov.covenantId : cov.covenantId.toString()
          };
        }
      } else if (signedTx && signedTx.outputs && signedTx.outputs[idx] && signedTx.outputs[idx].covenant) {
        const cov = signedTx.outputs[idx].covenant;
        ret.covenant = {
          authorizingInput: cov.authorizingInput !== undefined ? cov.authorizingInput : 0,
          covenantId: typeof cov.covenantId === 'string' ? cov.covenantId : cov.covenantId.toString()
        };
      }
      return ret;
    }),
    lockTime: toRpcNumber(txInner.lockTime ?? 0, "lockTime"),
    subnetworkId: txInner.subnetworkId || "0000000000000000000000000000000000000000",
    gas: toRpcNumber(txInner.gas ?? 0, "gas"),
    // The transaction's storage mass commitment, under its Toccata name only. The
    // node refuses a `mass` that differs from `storageMass`, so the deprecated
    // field is read (older serializations) but never written.
    storageMass: storageMassOf(txInner),
    payload: txInner.payload && txInner.payload.length > 0 ? (typeof txInner.payload === 'string' ? txInner.payload : toHex(txInner.payload)) : ""
  };
}
