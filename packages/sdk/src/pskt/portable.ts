import {
  assertMainnetTransactionsDisabled,
  assertNoHardkasKeyOnMainnet,
  base64ToBytes,
  PsktAdapterMismatchError,
  PsktCapabilitiesChangedError,
  sha256Hex,
  type PortableSigningPayload,
  type PortableSigningSession,
  type PsktRuntimeBinding,
  type PsktRuntimeCapabilities,
  type PsktSignRequest,
  type SessionAttestation
} from "@hardkas/core/portable";
import { DefaultPsktAdapterRegistry, PsktAdapterRegistry } from "./registry.js";
import { PortablePsktAdapter } from "./adapters/portable.js";
import { UnavailablePsktAdapter } from "./adapters/unavailable.js";
import { assertPsktInputsOnSignerNetwork, assertPsktSignerNetwork, type PsktSignContext } from "./input-verification.js";
import { assertSignedPsktPayload, psktSignerPublicKey } from "./signed-payload-check.js";

export type { PsktSignContext, PsktUtxoSource } from "./input-verification.js";

export interface PortableTxPlanInput {
  readonly planId: string;
  readonly networkId: string;
  readonly inputs?: readonly any[];
  readonly selectedUtxos?: readonly any[];
  readonly outputs?: readonly any[];
  readonly change?: any;
  readonly [key: string]: unknown;
}

export interface PortableFallbackOptions {
  /** Use pure-JS `"portable-js"` when executing on a WASM-bound session in portable/mobile runtimes. */
  readonly preferPortableForWasm?: boolean;
}

const PORTABLE_JS_ADAPTER_ID = "portable-js";
const WASM_LOCAL_ADAPTER_ID = "kaspa-wasm-local";

/** Shared PSKT runtime adapter registry across portable and Node entrypoints. */
export const adapterRegistry: PsktAdapterRegistry = new DefaultPsktAdapterRegistry();

/** Ensure default Node-free adapters stay registered even under aggressive `sideEffects: false` tree-shaking. */
function ensurePortableAdaptersRegistered(): void {
  if (!adapterRegistry.has(PORTABLE_JS_ADAPTER_ID)) {
    adapterRegistry.register(new PortablePsktAdapter(PORTABLE_JS_ADAPTER_ID));
  }
  if (!adapterRegistry.has("unavailable")) {
    adapterRegistry.register(new UnavailablePsktAdapter({ reason: "Fallback unavailable adapter" }));
  }
}

// Register Node-free portable adapters; Node entrypoint additionally registers "kaspa-wasm-local" as default.
ensurePortableAdaptersRegistered();
adapterRegistry.setDefault(PORTABLE_JS_ADAPTER_ID);

export async function capabilities(adapterId?: string): Promise<PsktRuntimeCapabilities> {
  ensurePortableAdaptersRegistered();
  const adapter = adapterId ? adapterRegistry.get(adapterId) : adapterRegistry.getDefault();
  return adapter.probe();
}

function hasSensitiveKeys(obj: any): boolean {
  if (typeof obj !== "object" || obj === null) return false;
  if (Array.isArray(obj)) return obj.some(hasSensitiveKeys);

  const prohibitedKeys = [
    "privatekey", "private_key", "privkey", "secretkey",
    "seed", "seedphrase", "mnemonic",
    "xprv", "kprv", "ktrv", "extendedprivatekey", "extended_private_key"
  ];

  for (const [key, value] of Object.entries(obj)) {
    if (prohibitedKeys.includes(key.toLowerCase())) {
      return true;
    }
    if (hasSensitiveKeys(value)) {
      return true;
    }
  }
  return false;
}

function canonicalStringify(obj: any): string {
  if (typeof obj !== "object" || obj === null) return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalStringify).join(",")}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `"${k}":${canonicalStringify(obj[k])}`).join(",")}}`;
}

export function computeCapabilitiesHash(caps: PsktRuntimeCapabilities): string {
  return sha256Hex(canonicalStringify(caps));
}

export function computeSessionId(session: Partial<PortableSigningSession>): string {
  return sha256Hex(canonicalStringify({
    networkId: session.networkId,
    planId: session.planId,
    schemaVersion: session.schemaVersion,
    unsignedTransactionId: session.unsignedTransactionId
  }));
}

export function computePayloadHash(payload: PortableSigningPayload): string {
  if (payload.format === "pskt-binary-base64") {
    return sha256Hex(base64ToBytes(payload.data));
  }
  return sha256Hex(canonicalStringify(payload.data));
}

export function computeIntegrityHash(
  session: Omit<PortableSigningSession, "integrityHash" | "metadata" | "createdAt" | "updatedAt">
): string {
  const canonicalFields = {
    attestations: session.attestations,
    kind: session.kind,
    networkId: session.networkId,
    parentRevisionHash: session.parentRevisionHash,
    participants: session.participants,
    payload: session.payload,
    planId: session.planId,
    requirements: session.requirements,
    revision: session.revision,
    runtimeBinding: session.runtimeBinding,
    schemaVersion: session.schemaVersion,
    sessionId: session.sessionId,
    state: session.state,
    unsignedTransactionId: session.unsignedTransactionId
  };
  return sha256Hex(canonicalStringify(canonicalFields));
}

export function serializeSession(session: PortableSigningSession): string {
  return JSON.stringify(session, null, 2);
}

export function deserializeSession(json: string): PortableSigningSession {
  let parsed: any;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Invalid JSON");
  }

  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== "1" && parsed.schemaVersion !== "v1" && parsed.schemaVersion !== "hardkas.pskt.v1") {
    throw new Error("Unsupported schema version");
  }
  if (!parsed.payload || !["pskt-binary-base64", "pskb-bundle-json"].includes(parsed.payload.format)) {
    throw new Error("Unknown payload format");
  }
  if (!parsed.networkId) throw new Error("Empty networkId");
  if (parsed.revision < 0) throw new Error("Negative revision");

  const participants = parsed.participants || [];
  const pIds = new Set(participants.map((p: any) => p.id));
  if (pIds.size !== participants.length) throw new Error("Duplicate participants");

  const reqs = parsed.requirements || [];
  const reqIdx = new Set(reqs.map((r: any) => r.inputIndex));
  if (reqIdx.size !== reqs.length) throw new Error("Duplicate input indices in requirements");

  if (hasSensitiveKeys(parsed.metadata)) {
    throw new Error("Sensitive material rejected in metadata");
  }

  const result = verifySessionIntegrity(parsed as PortableSigningSession);
  if (!result.valid) {
    throw new Error(`Integrity check failed: ${result.reason}`);
  }

  return parsed as PortableSigningSession;
}

export function verifySessionIntegrity(session: PortableSigningSession): { valid: boolean; reason?: string } {
  const expectedSessionId = computeSessionId(session);
  if (session.sessionId !== expectedSessionId) {
    return { valid: false, reason: "sessionId mismatch or immutable fields violated" };
  }

  const expectedIntegrity = computeIntegrityHash(session);
  if (session.integrityHash !== expectedIntegrity) {
    return { valid: false, reason: "integrityHash mismatch" };
  }

  if (session.revision > 0 && !session.parentRevisionHash) {
    return { valid: false, reason: "Missing parentRevisionHash for revision > 0" };
  }

  const expectedPayloadHash = computePayloadHash(session.payload);
  if (session.payload.payloadHash !== expectedPayloadHash) {
    return { valid: false, reason: "payloadHash mismatch" };
  }

  if (session.payload.format === "pskt-binary-base64") {
    const regex = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
    if (!regex.test(session.payload.data)) {
      return { valid: false, reason: "Invalid base64 payload" };
    }
  }

  return { valid: true };
}

export function createSessionRevision(
  previousSession: PortableSigningSession,
  newPayload: PortableSigningPayload,
  attestation: SessionAttestation,
  nextState?: PortableSigningSession["state"],
  nextRuntimeBinding?: PsktRuntimeBinding
): PortableSigningSession {
  const nextRevision = previousSession.revision + 1;

  const updatedSession = {
    ...previousSession,
    ...(nextState !== undefined ? { state: nextState } : {}),
    ...(nextRuntimeBinding !== undefined ? { runtimeBinding: nextRuntimeBinding } : {}),
    revision: nextRevision,
    parentRevisionHash: previousSession.integrityHash,
    payload: newPayload,
    attestations: [...previousSession.attestations, attestation],
    updatedAt: new Date().toISOString()
  };

  const integrityHash = computeIntegrityHash(
    updatedSession as Omit<PortableSigningSession, "integrityHash" | "metadata" | "createdAt" | "updatedAt">
  );

  return {
    ...updatedSession,
    integrityHash
  } as PortableSigningSession;
}

async function verifyAdapterCapabilities(session: PortableSigningSession, adapter: ReturnType<PsktAdapterRegistry["get"]>) {
  const caps = await adapter.probe();
  const currentCapsHash = computeCapabilitiesHash(caps);
  if (currentCapsHash !== session.runtimeBinding.capabilitiesHash) {
    throw new PsktCapabilitiesChangedError(
      `Capabilities for adapter '${adapter.id}' have changed since the session was created.`,
      { adapterId: adapter.id, sessionId: session.sessionId }
    );
  }
  return caps;
}

async function resolveSessionAdapter(
  session: PortableSigningSession,
  options?: PortableFallbackOptions
): Promise<{
  adapter: ReturnType<PsktAdapterRegistry["get"]>;
  nextRuntimeBinding?: PsktRuntimeBinding;
}> {
  ensurePortableAdaptersRegistered();
  const boundId = session.runtimeBinding.adapterId;
  if (options?.preferPortableForWasm && boundId === WASM_LOCAL_ADAPTER_ID) {
    const portable = adapterRegistry.get(PORTABLE_JS_ADAPTER_ID);
    const caps = await portable.probe();
    return {
      adapter: portable,
      nextRuntimeBinding: {
        adapterId: portable.id,
        adapterKind: portable.kind,
        ...(caps.providerVersion !== undefined ? { providerVersion: caps.providerVersion } : {}),
        ...(caps.providerHash !== undefined ? { providerHash: caps.providerHash } : {}),
        capabilitiesHash: computeCapabilitiesHash(caps)
      }
    };
  }
  const adapter = adapterRegistry.get(boundId);
  await verifyAdapterCapabilities(session, adapter);
  return { adapter };
}

export async function createSession(plan: PortableTxPlanInput, adapterId?: string): Promise<PortableSigningSession> {
  assertMainnetTransactionsDisabled("sign", [plan?.networkId, (plan as any)?.execution?.network], "pskt.createSession");
  ensurePortableAdaptersRegistered();
  const adapter = adapterId ? adapterRegistry.get(adapterId) : adapterRegistry.getDefault();
  const caps = await adapter.probe();
  const capabilitiesHash = computeCapabilitiesHash(caps);

  const payload = await adapter.exportPlan(plan);

  const runtimeBinding: PsktRuntimeBinding = {
    adapterId: adapter.id,
    adapterKind: adapter.kind,
    capabilitiesHash
  };
  if (caps.providerVersion !== undefined) {
    (runtimeBinding as any).providerVersion = caps.providerVersion;
  }
  if (caps.providerHash !== undefined) {
    (runtimeBinding as any).providerHash = caps.providerHash;
  }

  const networkId = plan.networkId;
  const planId = plan.planId;
  let unsignedTransactionId = planId;
  if (adapter.trustProfile.verifiesUnsignedTxIdentity && caps.operations.import) {
    const inspection = await adapter.importPayload(payload);
    if (inspection?.unsignedTransactionId) {
      unsignedTransactionId = inspection.unsignedTransactionId;
    }
  }

  const sessionId = computeSessionId({
    networkId,
    planId,
    schemaVersion: 1,
    unsignedTransactionId
  });

  const sessionData = {
    kind: "hardkas-portable-signing-session",
    schemaVersion: 1,
    sessionId,
    revision: 0,
    planId,
    networkId,
    unsignedTransactionId,
    state: "created",
    payload,
    participants: [],
    requirements: [],
    attestations: [],
    runtimeBinding,
    createdAt: new Date().toISOString()
  };

  const integrityHash = computeIntegrityHash(
    sessionData as Omit<PortableSigningSession, "integrityHash" | "metadata" | "createdAt" | "updatedAt">
  );

  return {
    ...sessionData,
    integrityHash
  } as PortableSigningSession;
}

export async function exportSession(plan: PortableTxPlanInput, adapterId?: string): Promise<PortableSigningSession> {
  return createSession(plan, adapterId);
}

export async function mergeSessions(
  sessions: PortableSigningSession[],
  options?: PortableFallbackOptions
): Promise<PortableSigningSession> {
  if (sessions.length === 0) throw new Error("No sessions provided");
  assertMainnetTransactionsDisabled(
    "sign",
    sessions.flatMap((s) => [s?.networkId, (s as any)?.execution?.network]),
    "pskt.mergeSessions"
  );
  const baseSession = sessions[0];
  if (!baseSession) throw new Error("No sessions provided");
  const { adapter, nextRuntimeBinding } = await resolveSessionAdapter(baseSession, options);

  const payloads = sessions.map((s) => s.payload);
  const combinedPayload = await adapter.combine(payloads);

  const attestation: SessionAttestation = {
    participantId: "merger",
    action: "merge",
    previousPayloadHash: baseSession.payload.payloadHash,
    resultingPayloadHash: combinedPayload.payloadHash,
    adapter: adapter.id,
    timestamp: new Date().toISOString()
  };

  return createSessionRevision(baseSession, combinedPayload, attestation, "partially-signed", nextRuntimeBinding);
}

export async function finalizeSession(
  session: PortableSigningSession,
  options?: PortableFallbackOptions
): Promise<PortableSigningSession> {
  assertMainnetTransactionsDisabled("sign", [session?.networkId, (session as any)?.execution?.network], "pskt.finalizeSession");
  const { adapter, nextRuntimeBinding } = await resolveSessionAdapter(session, options);

  const finalizedPayload = await adapter.finalize(session.payload);

  const attestation: SessionAttestation = {
    participantId: "finalizer",
    action: "finalize",
    previousPayloadHash: session.payload.payloadHash,
    resultingPayloadHash: finalizedPayload.payloadHash,
    adapter: adapter.id,
    timestamp: new Date().toISOString()
  };

  return createSessionRevision(session, finalizedPayload, attestation, "finalized", nextRuntimeBinding);
}

export async function migrateRuntime(
  session: PortableSigningSession,
  options: { targetAdapterId: string }
): Promise<PortableSigningSession> {
  assertMainnetTransactionsDisabled("sign", [session?.networkId, (session as any)?.execution?.network], "pskt.migrateRuntime");
  ensurePortableAdaptersRegistered();
  const targetAdapter = adapterRegistry.get(options.targetAdapterId);
  const targetCaps = await targetAdapter.probe();

  if (!targetCaps.formats.includes(session.payload.format)) {
    throw new PsktAdapterMismatchError(
      `Target adapter '${targetAdapter.id}' does not support format '${session.payload.format}'`,
      { adapterId: targetAdapter.id, sessionId: session.sessionId }
    );
  }

  await targetAdapter.importPayload(session.payload);

  const targetCapabilitiesHash = computeCapabilitiesHash(targetCaps);
  const nextRevision = session.revision + 1;
  const migratedSession = {
    ...session,
    revision: nextRevision,
    parentRevisionHash: session.integrityHash,
    runtimeBinding: {
      adapterId: targetAdapter.id,
      adapterKind: targetAdapter.kind,
      providerVersion: targetCaps.providerVersion,
      providerHash: targetCaps.providerHash,
      capabilitiesHash: targetCapabilitiesHash
    },
    updatedAt: new Date().toISOString()
  };

  const integrityHash = computeIntegrityHash(
    migratedSession as Omit<PortableSigningSession, "integrityHash" | "metadata" | "createdAt" | "updatedAt">
  );

  return {
    ...migratedSession,
    integrityHash
  } as PortableSigningSession;
}

export async function extractSession(
  session: PortableSigningSession,
  options?: PortableFallbackOptions
): Promise<any> {
  assertMainnetTransactionsDisabled("sign", [session?.networkId, (session as any)?.execution?.network], "pskt.extractSession");
  const { adapter } = await resolveSessionAdapter(session, options);
  return adapter.extract(session.payload, session.networkId);
}

/**
 * A1 (audit 2026-11-13): checks, without any key, that a session may be signed by this caller.
 */
export async function assertSessionSignable(
  session: PortableSigningSession,
  inputIndexes: readonly number[],
  context: PsktSignContext | undefined
): Promise<void> {
  const networkId = assertPsktSignerNetwork(session.networkId, context, "pskt.signSession");
  await assertPsktInputsOnSignerNetwork(session.payload, inputIndexes, networkId, context?.node);
}

/**
 * Signs the inputs `request.inputIndexes` of a session after A1 network+UTXO verification and §2.3 item 4 payload
 * cross-checking.
 */
export async function signSession(
  session: PortableSigningSession,
  request: PsktSignRequest,
  context?: PsktSignContext,
  options?: PortableFallbackOptions
): Promise<PortableSigningSession> {
  assertNoHardkasKeyOnMainnet([session.networkId, context?.networkId], "pskt.signSession");
  await assertSessionSignable(session, request.inputIndexes, context);
  const { adapter, nextRuntimeBinding } = await resolveSessionAdapter(session, options);

  const signerPublicKey = psktSignerPublicKey(request.keyMaterial);
  const signedPayload = await adapter.sign(session.payload, {
    ...request,
    networkId: session.networkId
  } as PsktSignRequest);
  assertSignedPsktPayload(session.payload, signedPayload, request.inputIndexes, signerPublicKey);

  const attestation: SessionAttestation = {
    participantId: request.participantId,
    action: "sign",
    previousPayloadHash: session.payload.payloadHash,
    resultingPayloadHash: signedPayload.payloadHash,
    adapter: adapter.id,
    timestamp: new Date().toISOString()
  };

  return createSessionRevision(session, signedPayload, attestation, "partially-signed", nextRuntimeBinding);
}
