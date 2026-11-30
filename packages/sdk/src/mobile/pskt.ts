import {
  assertMainnetTransactionsDisabled,
  HardkasError,
  scriptPublicKeyToAddress,
  type PortableSigningSession,
  type PsktSignRequest
} from "@hardkas/core/portable";
import {
  computePskbUnsignedTxId,
  decodePskbPayload,
  fromPskbScriptPublicKeyHex,
  resolvePskbLockTime
} from "../pskt/pskb.js";
import {
  createSession,
  deserializeSession,
  exportSession,
  extractSession,
  finalizeSession,
  mergeSessions,
  serializeSession,
  signSession,
  verifySessionIntegrity,
  type PortableTxPlanInput,
  type PsktSignContext
} from "../pskt/portable.js";

export interface PortablePsktSessionPreview {
  readonly sessionId: string;
  readonly revision: number;
  readonly state: PortableSigningSession["state"];
  readonly networkId: string;
  readonly unsignedTransactionId?: string;
  readonly lockTime: string;
  readonly inputs: ReadonlyArray<{
    readonly index: number;
    readonly previousOutpoint: { readonly transactionId: string; readonly index: number };
    readonly amountSompi?: string;
    readonly address?: string;
    readonly partialSigCount: number;
    readonly finalized: boolean;
    readonly sighashType: number;
  }>;
  readonly outputs: ReadonlyArray<{
    readonly index: number;
    readonly amountSompi: string;
    readonly address?: string;
    readonly scriptPublicKey: { readonly version: number; readonly script: string };
    readonly isCovenant: boolean;
  }>;
  readonly totalInputSompi?: string;
  readonly totalOutputSompi: string;
  readonly feeSompi?: string;
}

function trySpkToAddress(spk: { version: number; script: string }, networkId: string): string | undefined {
  try {
    return scriptPublicKeyToAddress(spk, networkId);
  } catch {
    return undefined;
  }
}

/**
 * Verify integrity hashes and inspect inputs, outputs, addresses, fee, and lockTime of a
 * `PortableSigningSession` purely in JS before showing a signing prompt on mobile.
 */
export function inspectPortablePsktSession(session: PortableSigningSession): PortablePsktSessionPreview {
  const integrity = verifySessionIntegrity(session);
  if (!integrity.valid) {
    throw new HardkasError("PSKT_SESSION_INTEGRITY_FAILED", `Session integrity check failed: ${integrity.reason}`);
  }

  const bundle = decodePskbPayload(session.payload);
  const inner = bundle[0];
  const unsignedTransactionId = session.unsignedTransactionId ?? computePskbUnsignedTxId(inner);
  const lockTime = resolvePskbLockTime(inner).toString();

  const inputs = (inner?.inputs ?? []).map((inp: any, index: number) => {
    const amountSompi = inp?.utxoEntry?.amount != null ? String(inp.utxoEntry.amount) : undefined;
    let address: string | undefined;
    if (typeof inp?.utxoEntry?.scriptPublicKey === "string") {
      try {
        address = trySpkToAddress(fromPskbScriptPublicKeyHex(inp.utxoEntry.scriptPublicKey), session.networkId);
      } catch {
        address = undefined;
      }
    }
    return {
      index,
      previousOutpoint: {
        transactionId: String(inp?.previousOutpoint?.transactionId ?? "").toLowerCase(),
        index: Number(inp?.previousOutpoint?.index ?? 0)
      },
      ...(amountSompi !== undefined ? { amountSompi } : {}),
      ...(address !== undefined ? { address } : {}),
      partialSigCount: Object.keys(inp?.partialSigs ?? {}).length,
      finalized: typeof inp?.finalScriptSig === "string" && inp.finalScriptSig.length > 0,
      sighashType: Number(inp?.sighashType ?? 1)
    };
  });

  const outputs = (inner?.outputs ?? []).map((out: any, index: number) => {
    const spk = fromPskbScriptPublicKeyHex(out?.scriptPublicKey);
    const address = trySpkToAddress(spk, session.networkId);
    return {
      index,
      amountSompi: String(out?.amount ?? 0),
      ...(address !== undefined ? { address } : {}),
      scriptPublicKey: spk,
      isCovenant: Boolean(out?.covenant && typeof out.covenant === "object")
    };
  });

  const totalOutputBig = outputs.reduce((acc: bigint, o: { amountSompi: string }) => acc + BigInt(o.amountSompi), 0n);
  let totalInputSompi: string | undefined;
  let feeSompi: string | undefined;
  if (inputs.length > 0 && inputs.every((i: { amountSompi?: string }) => i.amountSompi !== undefined)) {
    const totalInBig = inputs.reduce((acc: bigint, i: { amountSompi?: string }) => acc + BigInt(i.amountSompi!), 0n);
    totalInputSompi = totalInBig.toString();
    if (totalInBig >= totalOutputBig) {
      feeSompi = (totalInBig - totalOutputBig).toString();
    }
  }

  return {
    sessionId: session.sessionId,
    revision: session.revision,
    state: session.state,
    networkId: session.networkId,
    ...(unsignedTransactionId !== undefined ? { unsignedTransactionId } : {}),
    lockTime,
    inputs,
    outputs,
    ...(totalInputSompi !== undefined ? { totalInputSompi } : {}),
    totalOutputSompi: totalOutputBig.toString(),
    ...(feeSompi !== undefined ? { feeSompi } : {})
  };
}

export async function createPortablePsktSession(
  plan: PortableTxPlanInput,
  adapterId = "portable-js"
): Promise<PortableSigningSession> {
  return createSession(plan, adapterId);
}

export async function exportPortablePsktSession(
  plan: PortableTxPlanInput,
  adapterId = "portable-js"
): Promise<PortableSigningSession> {
  return exportSession(plan, adapterId);
}

/**
 * Verify session integrity, validate A1 network & live UTXO existence via `context.node`, and sign requested
 * inputs purely in JS using `PortablePsktAdapter` (seamlessly operating on `"kaspa-wasm-local"` sessions).
 */
export async function signPortablePsktSession(
  session: PortableSigningSession,
  request: PsktSignRequest,
  context?: PsktSignContext
): Promise<PortableSigningSession> {
  assertMainnetTransactionsDisabled("sign", [session?.networkId], "mobile.signPortablePsktSession");
  const integrity = verifySessionIntegrity(session);
  if (!integrity.valid) {
    throw new HardkasError("PSKT_SESSION_INTEGRITY_FAILED", `Session integrity check failed: ${integrity.reason}`);
  }
  return signSession(session, request, context, { preferPortableForWasm: true });
}

export async function mergePortablePsktSessions(
  sessions: PortableSigningSession[]
): Promise<PortableSigningSession> {
  return mergeSessions(sessions, { preferPortableForWasm: true });
}

export async function finalizePortablePsktSession(
  session: PortableSigningSession
): Promise<PortableSigningSession> {
  return finalizeSession(session, { preferPortableForWasm: true });
}

export async function extractPortablePsktTransaction(
  session: PortableSigningSession
): Promise<any> {
  return extractSession(session, { preferPortableForWasm: true });
}

export const verifyPortablePsktSession = verifySessionIntegrity;
export const serializePortablePsktSession = serializeSession;
export const deserializePortablePsktSession = deserializeSession;
