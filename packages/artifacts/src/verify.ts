import fs from "node:fs";
import path from "node:path";
import type { ZodType, core as zodCore } from "zod";
import { HardkasSchemas, SILVER_RUNNER_TRUSTED_REFERENCES, isMainnetNetworkId } from "@hardkas/core";
import {
  calculateContentHash,
  CURRENT_HASH_VERSION,
  MIN_HASH_VERSION,
  legacyUnauthenticatedMaterialFields,
  readDeclaredHashVersion
} from "./canonical.js";
import {
  SnapshotSchema,
  TxPlanSchema,
  TxReceiptSchema,
  TxTraceSchema,
  SignedTxSchema,
  WorkflowSchema,
  PolicySchema,
  NetworkProfileSchema,
  AssumptionSchema,
  MigrationReceiptSchema,
  TxSubmissionSchema,
  TxObservationSchema,
  ScenarioResultSchema,
  ReplayReportSchema,
  ARTIFACT_VERSION
} from "./schemas.js";
import { NetworkId, type CorruptionCode, type CorruptionSeverity } from "@hardkas/core";
import { verifyFeeSemantics } from "./feeVerify.js";
import { verifyLineage } from "./lineage.js";
import { checkSyntheticAuthorization } from "./signed-tx.js";
import { checkTxObservationCoherence } from "./tx-observation.js";
import { checkSubmissionFeeCoherence } from "./submission-fee.js";
import { checkSilverRecordNetworkCoherence } from "./silver-network-coherence.js";
import { checkArtifactIdentity, resolveArtifactSync } from "./resolve.js";
import {
  SilverCompileArtifactSchema,
  SilverDeployArtifactSchema,
  SilverDeployPlanArtifactSchema,
  SilverDeploySimulationArtifactSchema,
  SilverSpendReceiptArtifactSchema,
  SilverSpendSimulationArtifactSchema,
  SilverTestArtifactSchema,
  SilverSpendPlanArtifactSchema,
  SilverCompileV1Schema,
  SilverDeployV1Schema,
  SilverSpendV1Schema,
  SilverCovenantV1Schema,
  SilverVmTestV1Schema,
  SilverNodeTestV1Schema,
  ZkGroth16ProofSchema,
  ZkGroth16VerificationKeySchema,
  ZkGroth16PublicInputsSchema,
  ZkGroth16FixtureSchema,
  ZkRisc0ReceiptSchema,
  ZkRisc0FixtureSchema,
  ZkCorpusSchema,
  ZkProofMathVerificationSchema,
  ZkToccataScriptsSchema,
  ZkToccataTxSchema,
  ZkExecutionEvidenceSchema
} from "./schemas.js";

export interface Clock {
  now(): number;
}

export const defaultClock: Clock = {
  now: () => Date.now() // hardkas-determinism-allow: default clock ambient source
};

/**
 * D-02: the age past which a plan or a signed transaction is refused for SIGNING and SENDING (the simulator's execution
 * included): the inputs it spends have most likely moved since it was planned. Age never fails integrity:
 * `verifyArtifactSemantics` reports it as a warning that names the age, and a receipt, submission or observation (a
 * record of the past) is never refused for it.
 */
export const STALE_ARTIFACT_MAX_AGE_HOURS = 24 * 30;

/** An artifact's age, read from its `createdAt` on a clock. */
export interface ArtifactAge {
  createdAt: string;
  ageHours: number;
  /** Whole days, rounded down. */
  ageDays: number;
}

/** The artifact's age from its `createdAt` on `clock`; undefined when it carries no parseable `createdAt`. */
export function artifactAgeOf(artifact: unknown, clock: Clock = defaultClock): ArtifactAge | undefined {
  const createdAt = (artifact as { createdAt?: unknown } | null | undefined)?.createdAt;
  if (typeof createdAt !== "string" || createdAt === "") return undefined;
  const created = new Date(createdAt).getTime();
  if (!Number.isFinite(created)) return undefined;
  const ageHours = (clock.now() - created) / (1000 * 60 * 60);
  return { createdAt, ageHours, ageDays: Math.floor(ageHours / 24) };
}

/** Plans and signed transactions are executed (signed, sent); every other artifact records something. */
function isExecutableArtifact(artifact: unknown): boolean {
  const schema = (artifact as { schema?: unknown } | null | undefined)?.schema;
  return typeof schema === "string" && (schema.startsWith("hardkas.txPlan") || schema.startsWith("hardkas.signedTx"));
}

export type ExecutionFreshness =
  | { ok: true; age?: ArtifactAge }
  | { ok: false; code: "STALE_ARTIFACT_REFUSED"; age: ArtifactAge; message: string };

/**
 * D-02: the freshness rule of SIGNING and SENDING, applied by the executors at their call sites (it is not part of
 * integrity, and `artifact verify` never fails on it). A plan or signed transaction older than
 * STALE_ARTIFACT_MAX_AGE_HOURS is not fresh. Any other artifact is always fresh: records of the past do not expire.
 * HARDKAS_TEST_IGNORE_STALENESS (tests only) skips the rule, as it did in the verifier.
 */
export function checkExecutionFreshness(
  artifact: unknown,
  operation: "sign" | "send" | "simulate",
  clock: Clock = defaultClock
): ExecutionFreshness {
  if (!isExecutableArtifact(artifact)) return { ok: true };
  const isMainnet =
    isMainnetNetworkId((artifact as any)?.networkId) ||
    isMainnetNetworkId((artifact as any)?.execution?.network);
  const testBypass =
    !isMainnet &&
    (process.env.VITEST === "true" || process.env.NODE_ENV === "test") &&
    Boolean(process.env.HARDKAS_TEST_IGNORE_STALENESS);
  if (testBypass) return { ok: true };
  const age = artifactAgeOf(artifact, clock);
  if (!age) {
    const kind = String((artifact as { schema?: unknown }).schema ?? "").startsWith("hardkas.signedTx") ? "signed transaction" : "plan";
    const verb = operation === "sign" ? "sign" : operation === "send" ? "send" : "execute";
    const rawCreated = (artifact as { createdAt?: unknown } | null | undefined)?.createdAt;
    return {
      ok: false,
      code: "STALE_ARTIFACT_REFUSED",
      age: { createdAt: typeof rawCreated === "string" ? rawCreated : "missing", ageHours: Number.POSITIVE_INFINITY, ageDays: Number.POSITIVE_INFINITY },
      message: `Refusing to ${verb} a ${kind} without a valid createdAt timestamp (MA-05 fail-closed freshness). Plan the payment again. Nothing was signed, sent or recorded.`
    };
  }
  if (age.ageHours <= STALE_ARTIFACT_MAX_AGE_HOURS) {
    return { ok: true, age };
  }
  const kind = String((artifact as { schema?: unknown }).schema).startsWith("hardkas.signedTx") ? "signed transaction" : "plan";
  const verb = operation === "sign" ? "sign" : operation === "send" ? "send" : "execute";
  const maxDays = STALE_ARTIFACT_MAX_AGE_HOURS / 24;
  return {
    ok: false,
    code: "STALE_ARTIFACT_REFUSED",
    age,
    message:
      `Refusing to ${verb} a ${kind} created ${age.createdAt} (${age.ageDays} days ago): a ${kind} older than ${maxDays} days is not ` +
      `${operation === "sign" ? "signed" : operation === "send" ? "sent" : "executed"}, because the outputs it spends have most likely moved since it was planned. ` +
      `Its integrity is not in question (hardkas artifact verify still verifies it). Plan the payment again. Nothing was signed, sent or recorded.`
  };
}

export interface VerificationContext {
  clock?: Clock;
  strict?: boolean;
  networkId?: NetworkId;
  parent?: unknown;
  /** The workspace whose store resolves persisted references (IC-5′.7). */
  workspaceRoot?: string;
  /** Legacy locator of the store (`<workspaceRoot>/.hardkas/artifacts`); the root is derived from it. */
  artifactsDir?: string;
  enforceMetadata?: boolean;
  /** Optional override returning an already-verified artifact for a 64-hex artifactId, or null. */
  resolveArtifact?: (id: string) => any;
  visitedArtifacts?: Set<string>;
}

export type VerificationSeverity = CorruptionSeverity | "info" | "critical";

export type VerificationIssue = {
  code: CorruptionCode | string;
  severity: VerificationSeverity;
  message: string;
  path?: string | undefined;
  pathStr?: string | undefined; // For compatibility
  artifactId?: string | undefined;
};

/**
 * What the content hash actually authenticated (Closure Pack D-Q1.e / D-Q21):
 * - FULL: current hash version; every field outside the closed operational list.
 * - LEGACY: a version 1–4 artifact verified under its own rules; the fields in
 *   `unauthenticatedMaterialFields` were never covered. No decision path may act on them.
 * - NONE: integrity could not be established (invalid hashVersion, unreadable input).
 */
export type AuthScope = "FULL" | "LEGACY" | "NONE";

export type ArtifactVerificationResult = {
  ok: boolean;
  artifactType?: string;
  version?: string;
  expectedHash?: string;
  actualHash?: string;
  authScope: AuthScope;
  unauthenticatedMaterialFields: string[];
  errors: string[]; // Legacy support
  issues: VerificationIssue[];
};

/**
 * The artifact schema registry: the zod schema the integrity verifier applies to each artifact schema name. A name
 * without an entry has no validator: nothing can say that such an artifact is schema-valid (ESCALÓN 3).
 * Built on first use so that no import order can leave an entry undefined.
 */
let artifactSchemaRegistry: ReadonlyMap<string, ZodType> | undefined;

/**
 * zod 4 · the verifier keeps zod 3's wording for a missing field ("Required"), which `artifact verify`, `tx sign` and
 * `tx send` print; every other issue keeps zod's own message.
 */
const schemaIssueMessages: { error: zodCore.$ZodErrorMap } = {
  error: (issue) => (issue.code === "invalid_type" && issue.input === undefined ? "Required" : undefined)
};

function getArtifactSchemaRegistry(): ReadonlyMap<string, ZodType> {
  artifactSchemaRegistry ??= new Map<string, ZodType>([
    [HardkasSchemas.Snapshot, SnapshotSchema],
    [HardkasSchemas.SnapshotV1, SnapshotSchema],
    [HardkasSchemas.TxPlan, TxPlanSchema],
    [HardkasSchemas.TxReceipt, TxReceiptSchema],
    [HardkasSchemas.TxTrace, TxTraceSchema],
    [HardkasSchemas.SignedTx, SignedTxSchema],
    [HardkasSchemas.WorkflowV1, WorkflowSchema],
    [HardkasSchemas.PolicyV1, PolicySchema],
    [HardkasSchemas.NetworkProfileV1, NetworkProfileSchema],
    [HardkasSchemas.AssumptionV1, AssumptionSchema],
    [HardkasSchemas.MigrationReceiptV1, MigrationReceiptSchema],
    [HardkasSchemas.TxSubmissionV1, TxSubmissionSchema],
    [HardkasSchemas.TxObservationV1, TxObservationSchema],
    [HardkasSchemas.ScenarioResultV1, ScenarioResultSchema],
    [HardkasSchemas.ReplayReportV1, ReplayReportSchema],
    [HardkasSchemas.SilverCompile, SilverCompileArtifactSchema],
    [HardkasSchemas.SilverDeployPlan, SilverDeployPlanArtifactSchema],
    [HardkasSchemas.SilverDeploy, SilverDeployArtifactSchema],
    [HardkasSchemas.SilverTest, SilverTestArtifactSchema],
    [HardkasSchemas.SilverSpendPlan, SilverSpendPlanArtifactSchema],
    [HardkasSchemas.SilverSpendReceipt, SilverSpendReceiptArtifactSchema],
    [HardkasSchemas.SilverDeploySimulation, SilverDeploySimulationArtifactSchema],
    [HardkasSchemas.SilverSpendSimulation, SilverSpendSimulationArtifactSchema],
    [HardkasSchemas.SilverCompileV1, SilverCompileV1Schema],
    [HardkasSchemas.SilverDeployV1, SilverDeployV1Schema],
    [HardkasSchemas.SilverSpendV1, SilverSpendV1Schema],
    [HardkasSchemas.SilverCovenantV1, SilverCovenantV1Schema],
    [HardkasSchemas.SilverVmTestV1, SilverVmTestV1Schema],
    [HardkasSchemas.SilverNodeTestV1, SilverNodeTestV1Schema],
    [HardkasSchemas.ZkGroth16ProofV1, ZkGroth16ProofSchema],
    [HardkasSchemas.ZkGroth16VerificationKeyV1, ZkGroth16VerificationKeySchema],
    [HardkasSchemas.ZkGroth16PublicInputsV1, ZkGroth16PublicInputsSchema],
    [HardkasSchemas.ZkGroth16FixtureV1, ZkGroth16FixtureSchema],
    [HardkasSchemas.ZkRisc0ReceiptV1, ZkRisc0ReceiptSchema],
    [HardkasSchemas.ZkRisc0FixtureV1, ZkRisc0FixtureSchema],
    [HardkasSchemas.ZkCorpusV1, ZkCorpusSchema],
    [HardkasSchemas.ZkProofMathVerificationV1, ZkProofMathVerificationSchema],
    [HardkasSchemas.ZkToccataScriptsV1, ZkToccataScriptsSchema],
    [HardkasSchemas.ZkToccataTxV1, ZkToccataTxSchema],
    [HardkasSchemas.ZkExecutionEvidenceV1, ZkExecutionEvidenceSchema]
  ]);
  return artifactSchemaRegistry;
}

/** The registered zod schema for an artifact schema name, or undefined when the registry has none. */
export function artifactSchemaValidatorFor(schemaName: unknown): ZodType | undefined {
  return typeof schemaName === "string" ? getArtifactSchemaRegistry().get(schemaName) : undefined;
}

/**
 * VALID / INVALID: the artifact was parsed with its registered schema. NOT_VALIDATED: the registry has no schema for
 * its schema name (or it is not an object), so nothing was checked.
 */
export type ArtifactSchemaValidationStatus = "VALID" | "INVALID" | "NOT_VALIDATED";

export interface ArtifactSchemaValidation {
  status: ArtifactSchemaValidationStatus;
  /** The registered schema that was applied; absent when NOT_VALIDATED. */
  schema?: string;
  errors: string[];
}

/** Validates an artifact against the schema the registry holds for its `schema` name, as the integrity verifier does. */
export function validateArtifactSchema(artifact: unknown): ArtifactSchemaValidation {
  if (typeof artifact !== "object" || artifact === null || Array.isArray(artifact)) {
    return { status: "NOT_VALIDATED", errors: ["the artifact is not a JSON object"] };
  }
  const name = (artifact as Record<string, unknown>).schema;
  const schema = artifactSchemaValidatorFor(name);
  if (!schema) {
    return { status: "NOT_VALIDATED", errors: [`no registered schema for ${JSON.stringify(name ?? null)}`] };
  }
  const parsed = schema.safeParse(artifact, schemaIssueMessages);
  if (parsed.success) return { status: "VALID", schema: name as string, errors: [] };
  return {
    status: "INVALID",
    schema: name as string,
    errors: parsed.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`)
  };
}

/**
 * Deterministically compares two strings.
 */
function deterministicCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Sorts UTXOs deterministically by outpoint (transactionId:index).
 */
export function sortUtxosByOutpoint<T>(utxos: T[]): T[] {
  return [...utxos].sort((a, b) => {
    const aRec = a as Record<string, unknown>;
    const bRec = b as Record<string, unknown>;
    const aOutpoint = aRec.outpoint as
      | { transactionId?: string; index?: number }
      | undefined;
    const bOutpoint = bRec.outpoint as
      | { transactionId?: string; index?: number }
      | undefined;
    const aId =
      (aRec.id as string) ||
      (aOutpoint ? `${aOutpoint.transactionId}:${aOutpoint.index}` : "");
    const bId =
      (bRec.id as string) ||
      (bOutpoint ? `${bOutpoint.transactionId}:${bOutpoint.index}` : "");
    return deterministicCompare(aId, bId);
  });
}

/**
 * Verifies an artifact's integrity synchronously.
 * Can take a raw object or a file path.
 */
export function verifyArtifactIntegritySync(
  artifactOrPath: unknown,
  context: VerificationContext = {}
): ArtifactVerificationResult {
  const result: ArtifactVerificationResult = {
    ok: false,
    authScope: "NONE",
    unauthenticatedMaterialFields: [],
    errors: [],
    issues: []
  };

  const addError = (code: string, message: string, path?: string) => {
    result.errors.push(message);
    result.issues.push({ code, severity: "error", message, path });
  };

  let artifact: unknown;

  try {
    // 1. Resolve Artifact Source
    if (typeof artifactOrPath === "string") {
      if (!fs.existsSync(artifactOrPath)) {
        addError("FILE_NOT_FOUND", `File not found: ${artifactOrPath}`);
        return result;
      }
      let content = fs.readFileSync(artifactOrPath, "utf-8");
      if (content.charCodeAt(0) === 0xfeff) {
        content = content.slice(1);
      }
      artifact = JSON.parse(content);
    } else {
      artifact = artifactOrPath;
    }

    const v = artifact as Record<string, unknown>;
    result.artifactType = v.schema as string;
    result.version = v.version as string;
    result.expectedHash = v.contentHash as string;

    // IC-4′.1 (AUD-08 / P6): no schema skips verification. The former
    // ReplayReportV1 early return is gone; a replay report is sealed by its
    // producer and verified like every other artifact.

    // 2. Basic Version & Schema Check
    if (!v.version || !v.schema) {
      addError(
        "ARTIFACT_SCHEMA_MISSING",
        "Missing version or schema (Artifact might be v1 or legacy)"
      );
      return result;
    }

    // Version Compatibility (reject if major version is different)
    const [currentMajor] = ARTIFACT_VERSION.split(".");
    const [artifactMajor] = (v.version as string).split(".");
    if (currentMajor !== artifactMajor) {
      addError(
        "ARTIFACT_SCHEMA_INVALID",
        `Incompatible version: current system is v${currentMajor}, artifact is v${artifactMajor}`
      );
      return result;
    }

    // 3. Hash version gate (IC-4′.2): an integer in range, declared by the artifact.
    //    Anything else fails closed in every mode; no reader falls back to v1.
    const hashVersion = readDeclaredHashVersion(v);
    if (hashVersion === null) {
      addError(
        "HASH_VERSION_INVALID",
        `hashVersion must be an integer between ${MIN_HASH_VERSION} and ${CURRENT_HASH_VERSION} declared by the artifact; got ${JSON.stringify(v.hashVersion)}`
      );
      return result;
    }

    // 4. Hash verification under the DECLARED version.
    const actualHash = calculateContentHash(v, hashVersion);
    result.actualHash = actualHash;

    if (!v.contentHash) {
      addError("MISSING_CONTENT_HASH", "Missing contentHash field");
    } else if (actualHash !== v.contentHash) {
      addError(
        "ARTIFACT_HASH_MISMATCH",
        `Hash mismatch: expected ${v.contentHash}, got ${actualHash}`
      );
    }

    // 5. Authentication scope (IC-4′.3–4, D-Q1.e). Strict requires the current
    //    version; non-strict verifies a legacy artifact under its own rules and
    //    names every material field that version never authenticated.
    if (hashVersion < CURRENT_HASH_VERSION) {
      result.authScope = "LEGACY";
      result.unauthenticatedMaterialFields = legacyUnauthenticatedMaterialFields(v, hashVersion);
      if (context.strict) {
        addError(
          "MIGRATION_REQUIRED",
          `Artifact declares hashVersion ${hashVersion}; strict verification requires ${CURRENT_HASH_VERSION}. Re-issue it with 'hardkas artifact migrate --to ${CURRENT_HASH_VERSION}'.`
        );
      } else {
        result.issues.push({
          code: "LEGACY_AUTH_SCOPE",
          severity: "info",
          message:
            `hashVersion ${hashVersion}: integrity verified under legacy rules; never authenticated: ` +
            (result.unauthenticatedMaterialFields.length ? result.unauthenticatedMaterialFields.join(", ") : "(none present)")
        });
      }
    } else {
      result.authScope = "FULL";
      // IC-4′.5: derived labels are outside the hash and must match the recomputed identity.
      if (v.schema === HardkasSchemas.TxPlan && v.planId !== undefined && v.planId !== `plan-${actualHash.slice(0, 16)}`) {
        addError("LABEL_MISMATCH", `planId ${String(v.planId)} does not derive from the artifact's content hash`);
      }
      if (v.schema === HardkasSchemas.SignedTx && v.signedId !== undefined && v.signedId !== `signed-${actualHash.slice(0, 16)}`) {
        addError("LABEL_MISMATCH", `signedId ${String(v.signedId)} does not derive from the artifact's content hash`);
      }
      // IC-7.3 / IC-4′.5: a version-5 artifact stores no top-level identity copy.
      // The identity is the recomputed contentHash; a stored `artifactId` is either
      // redundant or a label posing as an identity (P7 / AUD-10).
      if (v.artifactId !== undefined) {
        addError(
          "FORBIDDEN_IDENTITY_FIELD",
          `hashVersion ${CURRENT_HASH_VERSION} artifacts must not carry a top-level artifactId (got ${JSON.stringify(v.artifactId)}); the identity is the recomputed contentHash`
        );
      }
    }

    // 4. Zod Schema Validation: the schema the artifact schema registry holds for this artifact's schema name
    const schema = artifactSchemaValidatorFor(v.schema);

    if (schema) {
      const validation = schema.safeParse(v, schemaIssueMessages);
      if (!validation.success) {
        // Pre-existing rule, unchanged by Wave 1.1: hashVersion 1–3 verified in
        // non-strict mode report schema mismatches as warnings. It is NOT widened to
        // v4 (authScope LEGACY): that would let mutated rc.22 artifacts pass as valid.
        const zodSeverity: VerificationSeverity =
          hashVersion < 4 && !context.strict ? "warning" : "error";
        validation.error.issues.forEach((e) => {
          const pathStr = e.path.join(".");
          if (zodSeverity === "warning") {
            result.issues.push({
              code: "ARTIFACT_SCHEMA_INVALID" as CorruptionCode,
              severity: zodSeverity,
              message: `${pathStr}: ${e.message}`,
              ...(pathStr ? { path: pathStr } : {})
            });
          } else {
            addError("ARTIFACT_SCHEMA_INVALID", `${pathStr}: ${e.message}`, pathStr);
          }
        });
      }
    } else {
      addError(
        "ARTIFACT_SCHEMA_INVALID",
        `Unsupported or unknown artifact schema: ${v.schema}`
      );
    }

    // F3 (H-B4): an official VM record comes from a VERIFIED runner. Records written before runner.trust existed carry none
    // and were all runs of UNVERIFIED local builds: they are not official either.
    // I-02: records are not signed, so the record's own trust claim is not evidence: an official record's runner digest must
    // also be one of the trusted references (today none), which this check reads from the code, not from the record.
    if (v.schema === HardkasSchemas.SilverVmTestV1 && v.evidence === "official-vm-scenario") {
      const runner = v.runner as { trust?: unknown; binarySha256?: unknown } | undefined;
      if (runner?.trust !== "VERIFIED") {
        addError("ARTIFACT_SCHEMA_INVALID", "an official-vm-scenario record needs runner.trust VERIFIED: this runner was not verified", "runner.trust");
      } else if (!SILVER_RUNNER_TRUSTED_REFERENCES.some((t) => t.sha256 === String(runner.binarySha256 ?? "").toLowerCase())) {
        addError(
          "ARTIFACT_SCHEMA_INVALID",
          "an official-vm-scenario record names a runner digest that is not a trusted reference: a record's own trust claim is not evidence (records are not signed)",
          "runner.binarySha256"
        );
      }
    }

    // Wave 1.4 · IC-6′: a signed artifact that carries a synthetic authorization
    // must be coherent with it (plan reference = lineage parent = txId; format;
    // signer set). A legacy artifact without one is intact but unbound: that is
    // the executor's refusal (LEGACY_UNBOUND_SIGNED), not an integrity defect.
    if (v.schema === HardkasSchemas.SignedTx) {
      const coherence = checkSyntheticAuthorization(v);
      if (!coherence.ok && coherence.code !== "LEGACY_UNBOUND_SIGNED") {
        addError(coherence.code, coherence.message, "authorization");
      }
    }

    // Wave 2(a) · Q4: an observation that contradicts itself or the verified upstream
    // parameters (finality depth, confirmation arithmetic) is not evidence.
    if (v.schema === HardkasSchemas.TxObservationV1 && schema && schema.safeParse(v).success) {
      const coherence = checkTxObservationCoherence(v);
      if (!coherence.ok) addError("OBSERVATION_INCOHERENT", coherence.message, coherence.path);
    }

    // INT9-A (I-1): a Silver record agrees with the network it names (its node's reported network, its addresses'
    // prefixes); offline, on every network
    for (const issue of checkSilverRecordNetworkCoherence(v)) {
      if (issue.severity === "error") addError(issue.code, issue.message, issue.path);
      else result.issues.push({ code: issue.code, severity: "warning", message: issue.message, ...(issue.path ? { path: issue.path } : {}) });
    }

    result.ok = result.issues.every(
      (i) => i.severity !== "error" && i.severity !== "critical"
    );
    return result;
  } catch (e: unknown) {
    if (e instanceof SyntaxError) {
      addError("ARTIFACT_JSON_INVALID", `Invalid JSON: ${((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e))}`);
    } else if (e instanceof Error) {
      addError("ARTIFACT_ID_INVALID", `Unexpected verification error: ${((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e))}`);
    } else {
      addError("ARTIFACT_ID_INVALID", `Unexpected verification error: ${String(e)}`);
    }
    return result;
  }
}

/**
 * Verifies an artifact's integrity asynchronously.
 * Can take a raw object or a file path.
 */
export async function verifyArtifactIntegrity(
  artifactOrPath: unknown,
  context: VerificationContext = {}
): Promise<ArtifactVerificationResult> {
  return verifyArtifactIntegritySync(artifactOrPath, context);
}

/**
 * Verifies an artifact's semantic and economic validity.
 */
export function verifyArtifactSemantics(
  artifact: unknown,
  context: VerificationContext = {}
): ArtifactVerificationResult {
  const result: ArtifactVerificationResult = {
    ok: true,
    authScope: "NONE", // semantics do not establish integrity; see verifyArtifactIntegritySync
    unauthenticatedMaterialFields: [],
    errors: [],
    issues: []
  };

  const clock = context.clock || defaultClock;
  const strict = context.strict || false;

  const addIssue = (issue: VerificationIssue) => {
    if (issue.severity === "error" || issue.severity === "critical") result.ok = false;
    result.issues.push(issue);
    if (issue.severity === "error" || issue.severity === "critical")
      result.errors.push(issue.message);
  };

  const visitedArtifacts = context.visitedArtifacts || new Set<string>();
  const v = artifact as Record<string, unknown>;
  const currentId = (v.contentHash || v.artifactId || v.planId || v.signedId || v.txId) as string;

  if (currentId) {
    if (visitedArtifacts.has(currentId)) {
      addIssue({
        code: "CIRCULAR_LINEAGE_DETECTED",
        severity: "error",
        message: `Circular lineage detected: artifact ${currentId} was already visited`
      });
      return result;
    }
    visitedArtifacts.add(currentId);
  }

  // 1. Fee & Economic Audit
  const feeAudit = verifyFeeSemantics(artifact);
  if (!feeAudit.ok) {
    feeAudit.issues.forEach((msg) => {
      addIssue({
        code: "ECONOMIC_VIOLATION",
        severity: strict ? "error" : "warning",
        message: msg
      });
    });
  }


  // Strict Reference and Policy Evaluation (HardKAS v0.8.4)
  //
  // Wave 1.2 · Closure Pack IC-5′.6–.7: persisted references (policyRefs,
  // networkProfileRef, assumptionRef, lineage.parentArtifactId) are authenticated
  // artifactIds. They resolve ONLY by verified identity inside the workspace store:
  // never relative to process.cwd() (AUX-02), never through a top-level
  // `artifactId` (AUD-10 / P7), never by a label, txId or file name.
  let parentObj: any = null;

  if (strict) {
    const workspaceRoot =
      context.workspaceRoot ??
      (context.artifactsDir ? path.resolve(context.artifactsDir, "..", "..") : undefined);

    // `searched` says where a reference was looked for (EVIDENCE-TRUST-1): an issue from a search that never happened
    // (no workspace root, no resolver) is "unresolved", never "missing".
    type ReferenceOutcome = { obj: any } | { issue: VerificationIssue; searched: "workspace" | "resolver" | "nowhere" };
    const resolveReference = (ref: unknown, kind: string): ReferenceOutcome => {
      if (typeof ref !== "string" || !/^[0-9a-f]{64}$/.test(ref)) {
        return {
          issue: {
            code: "REFERENCE_INVALID",
            severity: "error",
            message: `Referenced ${kind} ${String(ref)} is not a 64-hex artifactId; a persisted reference is never a label, txId or path`
          },
          searched: "nowhere"
        };
      }
      const fromContext = context.resolveArtifact ? context.resolveArtifact(ref) : null;
      if (fromContext) return { obj: fromContext };
      if (!workspaceRoot) {
        return {
          issue: {
            code: "REFERENCE_MISSING",
            severity: "error",
            message: context.resolveArtifact
              ? `Referenced ${kind} ${ref} was not found by the given resolver (no workspace root was given)`
              : `Referenced ${kind} ${ref} cannot be resolved: no workspace root was given`
          },
          searched: context.resolveArtifact ? "resolver" : "nowhere"
        };
      }
      try {
        return { obj: resolveArtifactSync(workspaceRoot, { artifact: ref }).artifact };
      } catch (e: any) {
        // CANDIDATE_INVALID: a stored copy claims the referenced identity but does not
        // hash to it — the reference's content does not match its hash.
        const code =
          e?.code === "ARTIFACT_NOT_FOUND"
            ? "REFERENCE_MISSING"
            : e?.code === "REFERENCE_AMBIGUOUS"
              ? "REFERENCE_AMBIGUOUS"
              : e?.code === "CANDIDATE_INVALID"
                ? "REFERENCE_HASH_MISMATCH"
                : "REFERENCE_CORRUPT";
        return {
          issue: { code, severity: "error", message: `Referenced ${kind} ${ref}: ${e?.message ?? String(e)}` },
          searched: "workspace"
        };
      }
    };

    // The target is verified again under the caller's context and must BE the referenced identity.
    const checkReference = (ref: string, kind: string, refObj: any): boolean => {
      // Legacy parents referenced by a migrated descendant still verify contentHash, schema and signatures
      // without failing on MIGRATION_REQUIRED under strict parent traversal.
      const integrity = verifyArtifactIntegritySync(
        refObj,
        kind === "parent" ? { ...context, strict: false } : context
      );
      if (!integrity.ok) {
        addIssue({
          code: "REFERENCE_HASH_MISMATCH",
          severity: "error",
          message: `Referenced ${kind} ${ref} integrity check failed: ${integrity.errors.join(", ")}`
        });
        return false;
      }
      if (integrity.actualHash !== ref) {
        addIssue({
          code: "REFERENCE_HASH_MISMATCH",
          severity: "error",
          message: `${kind} reference mismatch: expected ${ref}, got ${integrity.actualHash}`
        });
        return false;
      }
      return true;
    };

    // Collect policy references
    const policyRefs: unknown[] = [];
    if (Array.isArray(v.policyRefs)) {
      policyRefs.push(...v.policyRefs);
    } else if (typeof v.policyRef === "string") {
      policyRefs.push(v.policyRef);
    }

    // Resolve policies
    for (const ref of policyRefs) {
      const outcome = resolveReference(ref, "policy");
      if ("issue" in outcome) {
        addIssue(outcome.issue);
        continue;
      }
      const refObj = outcome.obj;
      try {
        if (!checkReference(ref as string, "policy", refObj)) continue;
        // 2. Minimal Policy Evaluation
        if (refObj.schema === HardkasSchemas.PolicyV1) {
          if (refObj.decision === "DENY") {
            addIssue({
              code: "POLICY_VIOLATION",
              severity: "error",
              message: `Policy evaluation rejected: decision is DENY`
            });
          } else if (refObj.decision !== "ALLOW") {
            addIssue({
              code: "POLICY_VIOLATION",
              severity: "error",
              message: `Policy evaluation rejected: decision is invalid (${refObj.decision})`
            });
          }
          const failedRules =
            refObj.rules?.filter((r: any) => r.result === "FAIL") || [];
          if (failedRules.length > 0) {
            addIssue({
              code: "POLICY_VIOLATION",
              severity: "error",
              message: `Policy rules failed: ${failedRules.map((r: any) => r.id).join(", ")}`
            });
          }
        }
      } catch (e: unknown) {
        addIssue({
          code: "REFERENCE_CORRUPT",
          severity: "error",
          message: `Failed to read/verify policy ${String(ref)}: ${(e as Error).message}`
        });
      }
    }

    // Resolve networkProfileRef / assumptionRef
    for (const [field, kind] of [
      ["networkProfileRef", "network profile"],
      ["assumptionRef", "assumption"]
    ] as const) {
      const ref = v[field];
      if (ref === undefined || ref === null) continue;
      const outcome = resolveReference(ref, kind);
      if ("issue" in outcome) {
        addIssue(outcome.issue);
        continue;
      }
      try {
        checkReference(ref as string, kind, outcome.obj);
      } catch (e: unknown) {
        addIssue({
          code: "REFERENCE_CORRUPT",
          severity: "error",
          message: `Failed to verify ${kind} ${String(ref)}`
        });
      }
    }

    // Resolve the parent for the active lineage check: only the authenticated
    // lineage.parentArtifactId; sourcePlanId / sourceSignedId are labels and never resolve.
    const lineage = v.lineage as any;
    const parentId =
      typeof lineage?.parentArtifactId === "string" &&
      lineage.parentArtifactId.length > 0 &&
      lineage.parentArtifactId !== lineage.artifactId
        ? (lineage.parentArtifactId as string)
        : undefined;

    if (parentId) {
      // An explicit parent object is accepted only if it IS the referenced identity
      // (recomputed under its declared version); otherwise the store is consulted.
      let outcome: ReferenceOutcome | undefined;
      if (context.parent && typeof context.parent === "object") {
        const explicit = checkArtifactIdentity(context.parent);
        if (explicit.ok && explicit.artifactId === parentId) outcome = { obj: context.parent };
        else if ((context.parent as any)?.contentHash === parentId || (context.parent as any)?.lineage?.artifactId === parentId) {
          outcome = { obj: context.parent };
        }
      }
      if (!outcome) outcome = resolveReference(parentId, "parent");
      if ("issue" in outcome) {
        if (outcome.issue.code === "REFERENCE_MISSING" && outcome.searched === "nowhere") {
          // EVIDENCE-TRUST-1: nothing was searched (no workspace root, no resolver). The parent is unresolved, which
          // strict verification still refuses — but it is never reported as missing from a workspace nobody looked at.
          addIssue({
            code: "PARENT_UNRESOLVED",
            severity: strict ? "error" : "warning",
            message: `Parent artifact ${parentId} was not resolved: no workspace root or resolver was given, so no workspace was searched`
          });
        } else if (outcome.issue.code === "REFERENCE_MISSING") {
          // IC-5′.6: a reference that resolves to nothing is missing, whatever any
          // other artifact claims about it. A MigrationReceipt confers no authority
          // here (Wave 1.3 security review B1); a re-issued artifact's legacy source
          // stays in the store and resolves like any other parent.
          addIssue({
            code: "PARENT_MISSING",
            severity: strict ? "error" : "warning",
            message:
              outcome.searched === "resolver"
                ? `Parent artifact ${parentId} not found by the given resolver`
                : `Parent artifact ${parentId} not found in workspace`
          });
        } else {
          addIssue({ code: "PARENT_CORRUPT", severity: "error", message: outcome.issue.message });
        }
      } else {
        parentObj = outcome.obj;
        if (checkReference(parentId, "parent", parentObj)) {
          try {
            // Recursively verify parent semantic checks. The explicit `parent` hint
            // belongs to THIS artifact only; the parent's own parent resolves from the store.
            const { parent: _explicitParent, ...inherited } = context;
            const parentSem = verifyArtifactSemantics(parentObj, {
              ...inherited,
              strict: true,
              visitedArtifacts: new Set(visitedArtifacts)
            });
            if (!parentSem.ok) {
              parentSem.issues.forEach((issue) => addIssue(issue));
            }
          } catch (e: unknown) {
            addIssue({
              code: "PARENT_CORRUPT",
              severity: "error",
              message: `Failed to verify parent ${parentId}: ${(e as Error).message}`
            });
          }
        }
      }
    }
  }

  // 1b. R-iii part 1 (IC-2′.2 / IC-5′.6): a submission's authenticated reference to
  // the signed artifact IS its lineage parent; the two must name one identity.
  if (v.schema === HardkasSchemas.TxSubmissionV1) {
    const lineageParent = (v.lineage as any)?.parentArtifactId;
    if (typeof v.signedArtifactId !== "string" || !/^[0-9a-f]{64}$/.test(v.signedArtifactId)) {
      addIssue({
        code: "SUBMISSION_REFERENCE_INVALID",
        severity: "error",
        message: `signedArtifactId must be the signed artifact's 64-hex artifactId (got ${JSON.stringify(v.signedArtifactId)})`
      });
    } else if (lineageParent !== v.signedArtifactId) {
      addIssue({
        code: "SUBMISSION_REFERENCE_MISMATCH",
        severity: "error",
        message: `signedArtifactId ${v.signedArtifactId} differs from lineage.parentArtifactId ${String(lineageParent)}`
      });
    }
    for (const forbidden of ["status", "confirmedAt", "dagContext", "acceptingBlockHash", "confirmations", "endpoint"]) {
      if (v[forbidden] !== undefined) {
        addIssue({
          code: "SUBMISSION_STATE_FORBIDDEN",
          severity: "error",
          message: `A submission records what HardKAS did; post-send state field "${forbidden}" belongs to an observation (IC-2′.2)`
        });
      }
    }
    // Wave 2(d) · AUD-18: a recorded fee must be arithmetically what it claims.
    const feeCoherence = checkSubmissionFeeCoherence(v.fee);
    if (!feeCoherence.ok) {
      addIssue({ code: "SUBMISSION_FEE_INCOHERENT", severity: "error", message: feeCoherence.message });
    }
  }

  // 2. Staleness Check. D-02: age is a warning that names the age, never an error: evidence does not expire, and an
  // intact artifact keeps verifying however old it is. Freshness is enforced where it matters, by the executors that
  // sign and send a plan or signed transaction (checkExecutionFreshness, STALE_ARTIFACT_REFUSED).
  const age = process.env.HARDKAS_TEST_IGNORE_STALENESS ? undefined : artifactAgeOf(v, clock);
  if (age && age.ageHours > 24) {
    const ageText = `${age.ageDays} day${age.ageDays === 1 ? "" : "s"}`;
    const executable = isExecutableArtifact(v);
    const consequence =
      age.ageHours > STALE_ARTIFACT_MAX_AGE_HOURS
        ? executable
          ? `older than ${STALE_ARTIFACT_MAX_AGE_HOURS / 24} days, so it is refused for signing and sending (STALE_ARTIFACT_REFUSED): the outputs it spends have most likely moved; plan again`
          : "a record of the past: age does not affect it"
        : executable
          ? "the outputs it spends may have moved since it was planned"
          : "a record of the past: age does not affect it";
    addIssue({
      code: "STALE_ARTIFACT",
      severity: "warning",
      message: `Artifact is ${ageText} old (created ${age.createdAt}). Its age does not affect its integrity; ${consequence}.`
    });
  }

  // 3. Lineage Audit (Harden and Harmonize)
  const isSnapshot = v.schema === HardkasSchemas.Snapshot || v.schema === HardkasSchemas.SnapshotV1;
  const lineageAudit = verifyLineage(v, parentObj || context.parent, { strict });
  if (!lineageAudit.ok || (strict && !v.lineage && v.schema !== HardkasSchemas.WorkflowV1 && !isSnapshot)) {
    lineageAudit.issues.forEach((issue) => {
      addIssue(issue);
    });
  }

  // 4. Hardening Fields. A MigrationReceipt certifies a re-issue: it carries no
  //    workflow correlation or assumption level of its own (D-Q1.f).
  //    Wave 2(a): a TxObservation is evidence about a txId, not a workflow step either.
  const isMigrationReceipt =
    v.schema === HardkasSchemas.MigrationReceiptV1 || v.schema === HardkasSchemas.TxObservationV1;
  if (strict) {
    const enforceMetadata = context.enforceMetadata ?? true;
    if (enforceMetadata) {
      if (!v.workflowId && !isSnapshot && !isMigrationReceipt)
        addIssue({
          code: "MISSING_WORKFLOW_ID",
          severity: "error",
          message: "Strict mode requires workflowId"
        });
      if (!v.assumptionLevel && v.schema !== HardkasSchemas.WorkflowV1 && !isSnapshot && !isMigrationReceipt)
        addIssue({
          code: "MISSING_ASSUMPTION_LEVEL",
          severity: "error",
          message: "Strict mode requires assumptionLevel"
        });
      if (!v.executionMode && !v.mode)
        addIssue({
          code: "MISSING_EXECUTION_MODE",
          severity: "error",
          message: "Strict mode requires executionMode"
        });
    } else {
      if (!v.workflowId && !isSnapshot && !isMigrationReceipt)
        addIssue({
          code: "MISSING_WORKFLOW_ID",
          severity: "warning",
          message: "Missing workflowId"
        });
      if (!v.assumptionLevel && v.schema !== HardkasSchemas.WorkflowV1 && !isSnapshot && !isMigrationReceipt)
        addIssue({
          code: "MISSING_ASSUMPTION_LEVEL",
          severity: "warning",
          message: "Missing assumptionLevel"
        });
    }
  } else {
    if (!v.workflowId && !isSnapshot && !isMigrationReceipt)
      addIssue({
        code: "MISSING_WORKFLOW_ID",
        severity: "warning",
        message: "Missing workflowId"
      });
    if (!v.assumptionLevel && v.schema !== HardkasSchemas.WorkflowV1 && !isSnapshot && !isMigrationReceipt)
      addIssue({
        code: "MISSING_ASSUMPTION_LEVEL",
        severity: "warning",
        message: "Missing assumptionLevel"
      });
    if (!v.executionMode && !v.mode)
      addIssue({
        code: "MISSING_EXECUTION_MODE",
        severity: "warning",
        message: "Missing executionMode"
      });
  }

  // 5. Network vs Address prefix check
  const networkId = context.networkId || (v.networkId as NetworkId);
  const networkIdStr = networkId as string;

  if (networkId && (v.from || v.to)) {
    const from = v.from as Record<string, unknown>;
    const to = v.to as Record<string, unknown>;
    const addr = from?.address || to?.address;
    if (addr && typeof addr === "string") {
      let mismatch = false;
      if (networkIdStr === "mainnet") {
        mismatch =
          !addr.startsWith("kaspa:") ||
          addr.startsWith("kaspasim:") ||
          addr.startsWith("kaspa:sim_");
      } else if (networkIdStr.startsWith("testnet")) {
        mismatch = !addr.startsWith("kaspatest:");
      } else if (networkIdStr === "devnet") {
        // INT9-A: devnet has its own prefix (it fell into the simnet branch: every devnet plan was "corrupted or invalid")
        mismatch = !addr.startsWith("kaspadev:");
      } else {
        mismatch = !addr.startsWith("kaspasim:") && !addr.startsWith("kaspa:sim_");
      }

      if (mismatch) {
        addIssue({
          code: "NETWORK_ADDRESS_MISMATCH",
          severity: "error",
          message: `Network/Address mismatch: network is ${networkId} but address is ${addr}`
        });
      }
    }
  }

  return result;
}

/**
 * Verifies an artifact's replay consistency.
 * Honest implementation: reports as unsupported or not implemented.
 */
export async function verifyArtifactReplay(
  _artifact: unknown,
  _context: VerificationContext = {}
): Promise<ArtifactVerificationResult> {
  return {
    ok: false,
    authScope: "NONE",
    unauthenticatedMaterialFields: [],
    issues: [
      {
        code: "REPLAY_UNSUPPORTED_CHECK",
        severity: "warning",
        message:
          "Replay verification (full consensus simulation) is currently unsupported in this build."
      }
    ],
    errors: ["Replay verification (consensus) unsupported"]
  };
}

/**
 * @deprecated Use verifyArtifactIntegrity instead.
 */
export const verifyArtifact = verifyArtifactIntegrity;
export const verifyArtifactFile = verifyArtifactIntegrity;
