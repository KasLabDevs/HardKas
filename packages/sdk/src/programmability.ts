import fs from "node:fs";
import path from "node:path";
import { calculateContentHash, readDeclaredHashVersion, verifyArtifactIntegritySync } from "@hardkas/artifacts";
import type { Hardkas } from "./index.js";
import { HardkasSchemas } from "@hardkas/artifacts";
import { HardkasZk } from "./zk.js";
import { HardkasVprogs } from "./vprogs.js";
import { HardkasCorpus } from "./corpus.js";
export type ProgrammabilityKind = "silver" | "zk" | "vprog" | "full-lab";

/**
 * SilverScript claims mirror the exact capability IDs used across the corpus,
 * evidence records and `hardkas corpus verify`. Each REAL_NODE_EVIDENCE value
 * is backed by fixtures/toccata-v2/silver (recompiled by the managed silverc,
 * re-derived by the Kaspa SDK, evidenced by the verified reference rusty-kaspad).
 * Covenant EVIDENCE is exactly the 1:1 auth-bound transition. The v1 engine (hardkas.covenants, `silver engine`) also
 * plans and checks 1:N, N:M and terminating transitions (F1.4); a simnet test judges them on a real rusty-kaspad
 * (covenant-topologies-node.simnet, INT9), but they are no corpus capability and are not claimed, and neither are
 * leader/cov-bound, derived state mappings or signed covenant metering. Results of @hardkas/simulator or of
 * the unverified SilverScript runner (SCRIPT_VM) are never REAL_NODE_EVIDENCE.
 */
export interface ProgrammabilityClaims {
  artifactCoherence: "READY_MATCH";
  silverCapabilities: {
    "silver.compile.v1": "REAL_NODE_EVIDENCE";
    "silver.p2sh.deploy-spend.v1": "REAL_NODE_EVIDENCE";
    "silver.p2sh.relative-timelock.v1": "REAL_NODE_EVIDENCE";
    "toccata.covenant.auth-1to1-transition.v1": "REAL_NODE_EVIDENCE";
  };
  silverCompiler: "OFFICIAL_SILVERC_V1_0_0_MANAGED";
  generalCovenantSupport: "NOT_CLAIMED";
  zkCorpusSurface: "ZK_CORPUS_SURFACE_READY";
  zkLocalVerification: "READY_GROTH16_FIXTURE_COHERENCE";
  risc0InspectSurface: "RISC0_INSPECT_SURFACE_READY";
  vProgsInspectSurface: "VPROGS_INSPECT_SURFACE_READY";
  runtimeOutcome: "PARTIAL";
  vmConsensusEquivalence: "NOT_CLAIMED";
  zkOnchainVerification: "NOT_CLAIMED";
  vProgsRuntime: "NOT_CLAIMED";
  vProgsStableApi: "NOT_CLAIMED";
  mainnet: "BLOCKED_BY_POLICY";
}

export interface ProgrammabilityIssue {
  code: string;
  message: string;
  file?: string;
}

export interface ProgrammabilityCapabilitiesResult {
  ok: boolean;
  schema: typeof HardkasSchemas.ProgrammabilityCapabilitiesV1;
  status: "PROGRAMMABILITY_SURFACE_READY";
  surfaces: {
    silverScript: "SILVERSCRIPT_V1_LIFECYCLE";
    zkCorpus: "ZK_CORPUS_SURFACE_READY";
    groth16FixtureCoherence: "READY_GROTH16_FIXTURE_COHERENCE";
    risc0Inspect: "RISC0_INSPECT_SURFACE_READY";
    vProgsInspect: "VPROGS_INSPECT_SURFACE_READY";
  };
  claims: ProgrammabilityClaims;
  nonClaims: string[];
}

/**
 * ESCALÓN 2 · P10: what an inspect or verify result says of the ARTIFACT it read, kept apart from the product's claims.
 * Those claims (`programmabilityClaims()`, REAL_NODE_EVIDENCE among them) are backed by the corpus
 * (fixtures/toccata-v2, `hardkas corpus verify`), never by the file given here: they are not part of a per-artifact
 * result, which used to carry them as if a freshly compiled record were node evidence. Inspect and verify read the file
 * (schema, content hash, integrity); they never establish that it ran on a node.
 */
export interface ProgrammabilityArtifactEvidence {
  realNodeEvidence: "NOT_ESTABLISHED";
  reason: string;
  /** Where the product-level claims are reported. */
  productClaims: "hardkas programmability capabilities";
}

export function programmabilityArtifactEvidence(): ProgrammabilityArtifactEvidence {
  return {
    realNodeEvidence: "NOT_ESTABLISHED",
    reason:
      "inspect and verify read this file (schema, content hash, integrity); they do not establish that it ran on a node. The product's claims are backed by its corpus, not by this artifact.",
    productClaims: "hardkas programmability capabilities"
  };
}

export interface ProgrammabilityInspectResult {
  ok: boolean;
  schema: typeof HardkasSchemas.ProgrammabilityInspectV1;
  status: "PROGRAMMABILITY_ARTIFACT_INSPECTED" | "PROGRAMMABILITY_ARTIFACT_INVALID";
  kind: Exclude<ProgrammabilityKind, "full-lab">;
  path: string;
  artifactSchema?: string;
  contentHash?: string;
  sourceStatus?: string;
  artifactEvidence: ProgrammabilityArtifactEvidence;
  issues: ProgrammabilityIssue[];
}

export interface ProgrammabilityVerifyResult {
  ok: boolean;
  schema: typeof HardkasSchemas.ProgrammabilityVerifyV1;
  status:
    | "PROGRAMMABILITY_VERIFY_PASS"
    | "PROGRAMMABILITY_VERIFY_FAIL"
    | "PROGRAMMABILITY_VERIFY_PARTIAL";
  kind: Exclude<ProgrammabilityKind, "full-lab">;
  path: string;
  sourceStatus?: string;
  artifactEvidence: ProgrammabilityArtifactEvidence;
  issues: ProgrammabilityIssue[];
}

export interface ProgrammabilityCorpusReport {
  ok: boolean;
  schema: typeof HardkasSchemas.ProgrammabilityCorpusReportV1;
  path: string;
  status: "PROGRAMMABILITY_CORPUS_PASS" | "PROGRAMMABILITY_CORPUS_FAIL";
  summary: {
    silver: "PASS" | "FAIL" | "SKIPPED";
    zk: "PASS" | "FAIL" | "SKIPPED";
    vprogs: "PASS" | "FAIL" | "SKIPPED";
    rootManifest: "PASS" | "FAIL";
    knownLimitations: string[];
  };
  claims: ProgrammabilityClaims;
  issues: ProgrammabilityIssue[];
}

export interface ProgrammabilityAppPlan {
  ok: boolean;
  schema: typeof HardkasSchemas.ProgrammabilityAppPlanV1;
  status: "PROGRAMMABILITY_APP_PLAN_READY";
  kind: ProgrammabilityKind;
  template: string;
  commands: string[];
  sdkSurfaces: string[];
  claims: ProgrammabilityClaims;
  nonClaims: string[];
}

export class HardkasProgrammability {
  public readonly corpus: {
    verify: (options?: {
      path?: string;
      include?: Array<"silver" | "zk" | "vprogs">;
    }) => Promise<ProgrammabilityCorpusReport>;
  };
  public readonly app: {
    plan: (options?: {
      kind?: ProgrammabilityKind;
      template?: string;
    }) => ProgrammabilityAppPlan;
  };

  constructor(private sdk: Hardkas) {
    this.corpus = {
      verify: (options = {}) => this.verifyCorpus(options)
    };
    this.app = {
      plan: (options = {}) => this.planApp(options)
    };
  }

  async capabilities(): Promise<ProgrammabilityCapabilitiesResult> {
    return createProgrammabilityCapabilities();
  }

  async inspect(options: {
    kind: Exclude<ProgrammabilityKind, "full-lab">;
    path: string;
  }): Promise<ProgrammabilityInspectResult> {
    if (options.kind === "zk") {
      const zk = new HardkasZk(this.sdk);
      const result = await zk.proof.inspect(options.path);
      return {
        ok: result.ok,
        schema: HardkasSchemas.ProgrammabilityInspectV1,
        status: result.ok
          ? "PROGRAMMABILITY_ARTIFACT_INSPECTED"
          : "PROGRAMMABILITY_ARTIFACT_INVALID",
        kind: "zk",
        path: result.path,
        sourceStatus: result.status,
        artifactEvidence: programmabilityArtifactEvidence(),
        issues: result.issues
      };
    }

    if (options.kind === "vprog") {
      const vprogs = new HardkasVprogs(this.sdk);
      const result = await vprogs.inspect(options.path);
      return {
        ok: result.ok,
        schema: HardkasSchemas.ProgrammabilityInspectV1,
        status: result.ok
          ? "PROGRAMMABILITY_ARTIFACT_INSPECTED"
          : "PROGRAMMABILITY_ARTIFACT_INVALID",
        kind: "vprog",
        path: result.path,
        ...(result.artifactSchema ? { artifactSchema: result.artifactSchema } : {}),
        ...(result.artifactHash ? { contentHash: result.artifactHash } : {}),
        sourceStatus: result.status,
        artifactEvidence: programmabilityArtifactEvidence(),
        issues: result.issues
      };
    }

    return inspectJsonArtifact(this.sdk.cwd, options.path, "silver");
  }

  async verify(options: {
    kind: Exclude<ProgrammabilityKind, "full-lab">;
    path: string;
  }): Promise<ProgrammabilityVerifyResult> {
    if (options.kind === "zk") {
      const zk = new HardkasZk(this.sdk);
      const result = await zk.proof.verifyLocal(options.path);
      return {
        ok: result.ok,
        schema: HardkasSchemas.ProgrammabilityVerifyV1,
        status: result.ok
          ? "PROGRAMMABILITY_VERIFY_PASS"
          : "PROGRAMMABILITY_VERIFY_PARTIAL",
        kind: "zk",
        path: result.path,
        sourceStatus: result.status,
        artifactEvidence: programmabilityArtifactEvidence(),
        issues: result.issues
      };
    }

    if (options.kind === "vprog") {
      const vprogs = new HardkasVprogs(this.sdk);
      const inspected = await vprogs.inspect(options.path);
      return {
        ok: inspected.ok,
        schema: HardkasSchemas.ProgrammabilityVerifyV1,
        status: inspected.ok
          ? "PROGRAMMABILITY_VERIFY_PASS"
          : "PROGRAMMABILITY_VERIFY_FAIL",
        kind: "vprog",
        path: inspected.path,
        sourceStatus: inspected.status,
        artifactEvidence: programmabilityArtifactEvidence(),
        issues: inspected.issues
      };
    }

    const resolved = path.resolve(this.sdk.cwd, options.path);
    const result = verifyArtifactIntegritySync(resolved, { strict: false });
    return {
      ok: result.ok,
      schema: HardkasSchemas.ProgrammabilityVerifyV1,
      status: result.ok ? "PROGRAMMABILITY_VERIFY_PASS" : "PROGRAMMABILITY_VERIFY_FAIL",
      kind: "silver",
      path: path.relative(this.sdk.cwd, resolved).replace(/\\/g, "/"),
      sourceStatus: result.ok ? "ARTIFACT_INTEGRITY_PASS" : "ARTIFACT_INTEGRITY_FAIL",
      artifactEvidence: programmabilityArtifactEvidence(),
      issues: result.issues.map((issue) => ({
        code: String(issue.code),
        message: issue.message,
        ...(issue.path ? { file: issue.path } : {})
      }))
    };
  }

  private async verifyCorpus(options: {
    path?: string;
    include?: Array<"silver" | "zk" | "vprogs">;
  }): Promise<ProgrammabilityCorpusReport> {
    const root = path.resolve(this.sdk.cwd, options.path ?? "fixtures/toccata-v2");
    const include = new Set(options.include ?? ["silver", "zk", "vprogs"]);
    const issues: ProgrammabilityIssue[] = [];
    const manifestPath = path.join(root, "manifest.json");
    const manifest = readJson(manifestPath, issues);

    if (manifest) {
      expectEqual(
        manifest.schema,
        HardkasSchemas.ToccataProgrammabilityCorpusV1,
        issues,
        "PROGRAMMABILITY_CORPUS_SCHEMA_INVALID",
        manifestPath
      );
      expectEqual(
        manifest.network,
        "simnet",
        issues,
        "PROGRAMMABILITY_CORPUS_NETWORK_INVALID",
        manifestPath
      );
      expectEqual(
        manifest.profile,
        "toccata-v2",
        issues,
        "PROGRAMMABILITY_CORPUS_PROFILE_INVALID",
        manifestPath
      );
      expectEqual(
        manifest.claims?.artifactCoherence,
        "READY_MATCH",
        issues,
        "PROGRAMMABILITY_CLAIM_INVALID",
        manifestPath
      );
      expectEqual(
        manifest.claims?.runtimeOutcome,
        "PARTIAL",
        issues,
        "PROGRAMMABILITY_CLAIM_INVALID",
        manifestPath
      );
      expectEqual(
        manifest.claims?.vmConsensusEquivalence,
        "NOT_CLAIMED",
        issues,
        "PROGRAMMABILITY_CLAIM_INVALID",
        manifestPath
      );
      expectEqual(
        manifest.claims?.mainnet,
        "BLOCKED_BY_POLICY",
        issues,
        "PROGRAMMABILITY_CLAIM_INVALID",
        manifestPath
      );
      if (
        !Array.isArray(manifest.expectedKnownLimitations) ||
        !manifest.expectedKnownLimitations.includes("PARTIAL_VM_SIMULATION")
      ) {
        issues.push({
          code: "PROGRAMMABILITY_LIMITATION_NOT_DECLARED",
          message: "Root corpus must declare PARTIAL_VM_SIMULATION.",
          file: manifestPath
        });
      }
    }

    let silver: "PASS" | "FAIL" | "SKIPPED" = "SKIPPED";
    let zk: "PASS" | "FAIL" | "SKIPPED" = "SKIPPED";
    let vprogs: "PASS" | "FAIL" | "SKIPPED" = "SKIPPED";

    if (include.has("silver")) {
      const corpus = new HardkasCorpus(this.sdk);
      const result = await corpus.verify(
        path.join(path.relative(this.sdk.cwd, root), "silver")
      );
      silver = result.ok ? "PASS" : "FAIL";
      issues.push(
        ...result.issues.map((i) => ({
          code: i.code,
          message: i.case ? `[${i.case}] ${i.message}` : i.message,
          ...(i.file ? { file: i.file } : {})
        }))
      );
    }
    if (include.has("zk")) {
      const zkApi = new HardkasZk(this.sdk);
      const result = await zkApi.corpus.verify(
        path.join(path.relative(this.sdk.cwd, root), "zk")
      );
      zk = result.ok ? "PASS" : "FAIL";
      issues.push(...result.issues);
    }
    if (include.has("vprogs")) {
      const artifact =
        manifest?.components?.vprogs?.artifact ?? "vprogs/inspect-only-artifact.json";
      const vprogsApi = new HardkasVprogs(this.sdk);
      const result = await vprogsApi.inspect(
        path.join(path.relative(this.sdk.cwd, root), artifact)
      );
      vprogs = result.ok ? "PASS" : "FAIL";
      issues.push(...result.issues);
    }

    const ok = issues.length === 0;
    return {
      ok,
      schema: HardkasSchemas.ProgrammabilityCorpusReportV1,
      path: path.relative(this.sdk.cwd, root).replace(/\\/g, "/"),
      status: ok ? "PROGRAMMABILITY_CORPUS_PASS" : "PROGRAMMABILITY_CORPUS_FAIL",
      summary: {
        silver,
        zk,
        vprogs,
        rootManifest: manifest ? "PASS" : "FAIL",
        knownLimitations: Array.isArray(manifest?.expectedKnownLimitations)
          ? manifest.expectedKnownLimitations
          : []
      },
      claims: programmabilityClaims(),
      issues
    };
  }

  private planApp(options: {
    kind?: ProgrammabilityKind;
    template?: string;
  }): ProgrammabilityAppPlan {
    const kind = options.kind ?? "full-lab";
    const template = options.template ?? defaultTemplate(kind);
    return {
      ok: true,
      schema: HardkasSchemas.ProgrammabilityAppPlanV1,
      status: "PROGRAMMABILITY_APP_PLAN_READY",
      kind,
      template,
      commands: commandsForKind(kind),
      sdkSurfaces: sdkSurfacesForKind(kind),
      claims: programmabilityClaims(),
      nonClaims: nonClaims()
    };
  }
}

export function createProgrammabilityCapabilities(): ProgrammabilityCapabilitiesResult {
  return {
    ok: true,
    schema: HardkasSchemas.ProgrammabilityCapabilitiesV1,
    status: "PROGRAMMABILITY_SURFACE_READY",
    surfaces: {
      silverScript: "SILVERSCRIPT_V1_LIFECYCLE",
      zkCorpus: "ZK_CORPUS_SURFACE_READY",
      groth16FixtureCoherence: "READY_GROTH16_FIXTURE_COHERENCE",
      risc0Inspect: "RISC0_INSPECT_SURFACE_READY",
      vProgsInspect: "VPROGS_INSPECT_SURFACE_READY"
    },
    claims: programmabilityClaims(),
    nonClaims: nonClaims()
  };
}

export function programmabilityClaims(): ProgrammabilityClaims {
  return {
    artifactCoherence: "READY_MATCH",
    silverCapabilities: {
      "silver.compile.v1": "REAL_NODE_EVIDENCE",
      "silver.p2sh.deploy-spend.v1": "REAL_NODE_EVIDENCE",
      "silver.p2sh.relative-timelock.v1": "REAL_NODE_EVIDENCE",
      "toccata.covenant.auth-1to1-transition.v1": "REAL_NODE_EVIDENCE"
    },
    silverCompiler: "OFFICIAL_SILVERC_V1_0_0_MANAGED",
    generalCovenantSupport: "NOT_CLAIMED",
    zkCorpusSurface: "ZK_CORPUS_SURFACE_READY",
    zkLocalVerification: "READY_GROTH16_FIXTURE_COHERENCE",
    risc0InspectSurface: "RISC0_INSPECT_SURFACE_READY",
    vProgsInspectSurface: "VPROGS_INSPECT_SURFACE_READY",
    runtimeOutcome: "PARTIAL",
    vmConsensusEquivalence: "NOT_CLAIMED",
    zkOnchainVerification: "NOT_CLAIMED",
    vProgsRuntime: "NOT_CLAIMED",
    vProgsStableApi: "NOT_CLAIMED",
    mainnet: "BLOCKED_BY_POLICY"
  };
}

function inspectJsonArtifact(
  workspaceRoot: string,
  targetPath: string,
  kind: "silver"
): ProgrammabilityInspectResult {
  const resolved = path.resolve(workspaceRoot, targetPath);
  const issues: ProgrammabilityIssue[] = [];
  const artifact = readJson(resolved, issues);
  const ok = Boolean(artifact);
  return {
    ok,
    schema: HardkasSchemas.ProgrammabilityInspectV1,
    status: ok
      ? "PROGRAMMABILITY_ARTIFACT_INSPECTED"
      : "PROGRAMMABILITY_ARTIFACT_INVALID",
    kind,
    path: path.relative(workspaceRoot, resolved).replace(/\\/g, "/"),
    ...(artifact?.schema ? { artifactSchema: artifact.schema } : {}),
    ...(artifact
      ? { contentHash: calculateContentHash(artifact, readDeclaredHashVersion(artifact) ?? 4) }
      : {}),
    artifactEvidence: programmabilityArtifactEvidence(),
    issues
  };
}

function readJson(filePath: string, issues: ProgrammabilityIssue[]): any | undefined {
  if (!fs.existsSync(filePath)) {
    issues.push({
      code: "PROGRAMMABILITY_FILE_MISSING",
      message: `Missing ${filePath}.`,
      file: filePath
    });
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error: any) {
    issues.push({
      code: "PROGRAMMABILITY_JSON_INVALID",
      message: error?.message || `Invalid JSON in ${filePath}.`,
      file: filePath
    });
    return undefined;
  }
}

function expectEqual(
  actual: unknown,
  expected: unknown,
  issues: ProgrammabilityIssue[],
  code: string,
  file: string
) {
  if (actual !== expected) {
    issues.push({
      code,
      message: `Expected ${String(expected)}, got ${String(actual)}.`,
      file
    });
  }
}

function defaultTemplate(kind: ProgrammabilityKind): string {
  if (kind === "silver") return "templates/programmability/silver-policy-app";
  if (kind === "zk") return "templates/programmability/zk-fixture-app";
  if (kind === "vprog") return "templates/programmability/vprogs-inspect-app";
  return "templates/programmability/full-lab-app";
}

function commandsForKind(kind: ProgrammabilityKind): string[] {
  const common = [
    "hardkas programmability capabilities --json",
    "hardkas programmability corpus verify fixtures/toccata-v2 --json"
  ];
  if (kind === "silver") return [...common, "hardkas silver inspect <artifact>"];
  if (kind === "zk")
    return [...common, "hardkas zk corpus verify fixtures/toccata-v2/zk --json"];
  if (kind === "vprog") return [...common, "hardkas vprogs inspect <artifact> --json"];
  return [
    ...common,
    "hardkas silver inspect <artifact>",
    "hardkas zk corpus verify fixtures/toccata-v2/zk --json",
    "hardkas vprogs inspect <artifact> --json"
  ];
}

/**
 * External finding #12 (2-dic): these surfaces moved under `hardkas.experimental.*`, and the plan still named them at the
 * top level (`hardkas.programmability.*`, `hardkas.zk.*`, `hardkas.vprogs.*`), where calling them throws a TypeError.
 */
function sdkSurfacesForKind(kind: ProgrammabilityKind): string[] {
  const common = [
    "hardkas.experimental.programmability.capabilities()",
    "hardkas.experimental.programmability.corpus.verify()"
  ];
  if (kind === "silver") return [...common, "hardkas.experimental.silver.*"];
  if (kind === "zk")
    return [...common, "hardkas.experimental.zk.proof.*", "hardkas.experimental.zk.corpus.verify()"];
  if (kind === "vprog") return [...common, "hardkas.experimental.vprogs.inspect()"];
  return [...common, "hardkas.experimental.silver.*", "hardkas.experimental.zk.*", "hardkas.experimental.vprogs.*"];
}

function nonClaims(): string[] {
  return [
    "no mainnet",
    "no testnet claim",
    "no bridge",
    "no trustless exit",
    "no on-chain ZK verification",
    "no full vProgs runtime",
    "no VM/consensus equivalence",
    "no general covenant support: only 1:1 auth-bound transitions have node evidence; the engine's 1:N, N:M and termination plans are checked locally (F1.4) only, and leader/cov-bound, derived state mappings and signed covenant metering are absent",
    "no consensus evidence from @hardkas/simulator or the SilverScript runner (SCRIPT_VM)",
    "no production or audited SilverScript contracts"
  ];
}
