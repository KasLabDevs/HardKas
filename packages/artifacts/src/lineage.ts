import { HardkasSchemas } from "@hardkas/core";
import { VerificationIssue } from "./verify.js";
import { readDeclaredHashVersion } from "./canonical.js";

export interface LineageValidationResult {
  ok: boolean;
  issues: VerificationIssue[];
}

export interface LineageOptions {
  strict?: boolean;
}

/**
 * Validates the lineage relationship between an artifact and its parent.
 */
export function verifyLineage(
  artifact: any,
  parent?: any,
  options: LineageOptions = {}
): LineageValidationResult {
  const issues: VerificationIssue[] = [];

  const addIssue = (
    code: string,
    message: string,
    severity: "error" | "warning" = "error"
  ) => {
    issues.push({ code, severity, message });
  };

  const lineage = artifact.lineage;

  // 1. Structural Checks
  if (!lineage) {
    const isWorkflow = artifact.schema === HardkasSchemas.WorkflowV1;
    const isSnapshot = artifact.schema === HardkasSchemas.Snapshot || artifact.schema === HardkasSchemas.SnapshotV1;
    // Wave 2(a) · IC-2′.5: a TxObservation REFERENCES its subject; it is not a lineage link.
    const isObservation = artifact.schema === HardkasSchemas.TxObservationV1;
    if (isObservation) {
      return { ok: true, issues };
    }
    const severity = options.strict && !isWorkflow && !isSnapshot ? "error" : "warning";
    if (!isWorkflow && !isSnapshot || options.strict) {
      if (severity === "error" || !isSnapshot) {
        addIssue("MISSING_LINEAGE", "Artifact has no lineage metadata", severity);
      }
    }
    return {
      ok: issues.every((i) => i.severity !== "error"),
      issues
    };
  }

  const isHash = (s: any) => typeof s === "string" && /^[0-9a-f]{64}$/i.test(s);
  // Version 5 lineage (Closure Pack D-Q1.d): a ROOT stores only its own artifactId
  // (and sequence); a CHILD references its parent and the root's real artifactId.
  // Legacy versions keep the historical shape where the root copied its own
  // (first-pass) hash into lineageId/rootArtifactId.
  const isCurrentForm = (readDeclaredHashVersion(artifact) ?? 0) >= 5;
  const isRootForm = isCurrentForm && !lineage.parentArtifactId;

  if (isRootForm) {
    if (!lineage.artifactId) {
      addIssue("INVALID_LINEAGE_STRUCTURE", "Root lineage block is missing artifactId");
    } else if (!isHash(lineage.artifactId)) {
      addIssue("INVALID_LINEAGE_FORMAT", "artifactId must be a 64-char hex string");
    }
    // lineageId/rootArtifactId on a root can only ever name the root itself (that is
    // the two-pass self reference H6 removed); their presence is the defect.
    for (const field of ["lineageId", "rootArtifactId"] as const) {
      if (lineage[field] === undefined) continue;
      addIssue(
        "LINEAGE_ROOT_SELF_REFERENCE",
        `Root lineage must not carry ${field} (a self reference, IC-1′.5); children reference the root's artifactId`
      );
    }
  } else if (!lineage.artifactId || !lineage.lineageId || !lineage.rootArtifactId) {
    addIssue(
      "INVALID_LINEAGE_STRUCTURE",
      "Lineage block is missing required fields (artifactId, lineageId, or rootArtifactId)"
    );
  } else {
    if (!isHash(lineage.artifactId))
      addIssue("INVALID_LINEAGE_FORMAT", "artifactId must be a 64-char hex string");
    if (!isHash(lineage.lineageId))
      addIssue("INVALID_LINEAGE_FORMAT", "lineageId must be a 64-char hex string");
    if (!isHash(lineage.rootArtifactId))
      addIssue("INVALID_LINEAGE_FORMAT", "rootArtifactId must be a 64-char hex string");
    if (lineage.parentArtifactId && !isHash(lineage.parentArtifactId)) {
      addIssue("INVALID_LINEAGE_FORMAT", "parentArtifactId must be a 64-char hex string");
    }
  }

  // 2. Identity Verification
  if (artifact.contentHash && lineage.artifactId !== artifact.contentHash) {
    addIssue(
      "LINEAGE_IDENTITY_MISMATCH",
      `Lineage artifactId (${lineage.artifactId}) does not match contentHash (${artifact.contentHash})`
    );
  }

  // Self-parent check applies whether or not the caller supplied a separate parent object.
  if (
    typeof lineage.parentArtifactId === "string" &&
    lineage.parentArtifactId.length > 0 &&
    (lineage.artifactId === lineage.parentArtifactId || artifact.contentHash === lineage.parentArtifactId)
  ) {
    addIssue("SELF_PARENT", "Artifact cannot be its own parent.");
  }

  // 3. Chain Continuity (if parent is provided)
  if (parent) {
    const parentLineage = parent.lineage;

    if (!parentLineage) {
      addIssue("PARENT_MISSING_LINEAGE", "Parent artifact has no lineage metadata");
    } else {
      // Parent Reference Check
      if (!lineage.parentArtifactId) {
        addIssue(
          "MISSING_PARENT_ID",
          "Artifact is missing parentArtifactId reference, but parent was provided for verification."
        );
      } else if (lineage.parentArtifactId !== parentLineage.artifactId) {
        addIssue(
          "PARENT_ID_MISMATCH",
          `Parent Artifact ID mismatch: expected ${parentLineage.artifactId}, got ${lineage.parentArtifactId}`
        );
      }

      // Lineage Stability. A version-5 root carries no lineageId/rootArtifactId:
      // its children reference the root's real artifactId.
      const expectedLineageId = parentLineage.lineageId ?? parentLineage.artifactId;
      const expectedRootId = parentLineage.rootArtifactId ?? parentLineage.artifactId;
      if (lineage.lineageId !== expectedLineageId) {
        addIssue(
          "LINEAGE_ID_MISMATCH",
          `Lineage ID mismatch: expected ${expectedLineageId}, got ${lineage.lineageId}`
        );
      }

      if (lineage.rootArtifactId !== expectedRootId) {
        addIssue(
          "ROOT_ARTIFACT_ID_MISMATCH",
          `Root Artifact ID mismatch: expected ${expectedRootId}, got ${lineage.rootArtifactId}`
        );
      }

      // Sequence check
      if (lineage.sequence !== undefined && parentLineage.sequence !== undefined) {
        if (lineage.sequence <= parentLineage.sequence) {
          const severity = options.strict ? "error" : "warning";
          addIssue(
            "NON_MONOTONIC_SEQUENCE",
            `Non-monotonic sequence: current (${lineage.sequence}) <= parent (${parentLineage.sequence}).`,
            severity
          );
        }
      }
    }

    // Network & Mode Consistency
    if (artifact.networkId !== parent.networkId) {
      addIssue(
        "LINEAGE_NETWORK_MISMATCH",
        `Network mismatch: parent is ${parent.networkId}, current is ${artifact.networkId}`
      );
    }

    if (artifact.mode !== parent.mode) {
      addIssue(
        "MODE_MISMATCH",
        `Mode mismatch: parent is ${parent.mode}, current is ${artifact.mode}`
      );
    }
  }

  // 4. Transition Logic
  if (parent) {
    const validTransitions: Record<string, string[]> = {
      [HardkasSchemas.Snapshot]: [HardkasSchemas.TxPlan, HardkasSchemas.MigrationReceiptV1],
      [HardkasSchemas.TxPlan]: [HardkasSchemas.SignedTx, HardkasSchemas.MigrationReceiptV1],
      [HardkasSchemas.SignedTx]: [
        HardkasSchemas.TxReceipt,
        HardkasSchemas.TxSubmissionV1,
        HardkasSchemas.SignedTx,
        HardkasSchemas.MigrationReceiptV1
      ],
      // REPLAY-TRUST-2 (RT-I3): a replay report is evidence about the receipt it verified, so it is that receipt's child
      [HardkasSchemas.TxReceipt]: [HardkasSchemas.TxTrace, HardkasSchemas.ReplayReportV1, HardkasSchemas.MigrationReceiptV1],
      // IC-2′.5: plan → signed → submission; observations reference, they do not descend.
      [HardkasSchemas.TxSubmissionV1]: [HardkasSchemas.MigrationReceiptV1]
    };

    let isValidTransition = false;

    // Migration receipt rules
    if (parent.schema === HardkasSchemas.MigrationReceiptV1) {
      isValidTransition = parent.toSchema === artifact.schema;
    } else if (artifact.schema === HardkasSchemas.MigrationReceiptV1) {
      isValidTransition = artifact.fromSchema === parent.schema;
    } else {
      const allowed = validTransitions[parent.schema] || [];
      isValidTransition = allowed.includes(artifact.schema);
    }

    if (!isValidTransition) {
      // Also allow schema migration transitions (e.g., hardkas.txPlan.v1 → hardkas.txPlan)
      // where the parent's .v1 suffix was stripped during migration
      const parentBase = parent.schema?.replace(/\.v1$/, "");
      const childBase = artifact.schema?.replace(/\.v1$/, "");
      if (parentBase && childBase && parentBase === childBase) {
        isValidTransition = true;
      }
    }

    if (!isValidTransition) {
      addIssue(
        "INVALID_TRANSITION",
        `Invalid lineage transition: ${parent.schema} -> ${artifact.schema}`
      );
    }
  }

  return {
    ok: issues.every((i) => i.severity !== "error"),
    issues
  };
}

/**
 * Creates a valid lineage transition object for a new child artifact based on its parent.
 * This should be attached to the child artifact before calculating its final hash.
 *
 * FOLLOWUP-CHECK 2026-12-02 (4e): the parent is named by its content hash, its identity, or not at all. A parent without
 * one used to be named by a label (`artifactId`, `planId`, `signedId`) or by "0"×64: the child was written with a parent
 * reference no store can resolve. Now that refuses (LINEAGE_PARENT_IDENTITY_MISSING) before the child exists.
 */
export function createLineageTransition(
  parent: any,
  _childType: string
): {
  artifactId: string;
  lineageId: string;
  parentArtifactId: string;
  rootArtifactId: string;
  sequence: number;
} {
  const parentId = parent?.contentHash;
  if (typeof parentId !== "string" || !/^[0-9a-f]{64}$/i.test(parentId)) {
    throw Object.assign(
      new Error(
        `LINEAGE_PARENT_IDENTITY_MISSING: the parent ${typeof parent?.schema === "string" ? `${parent.schema} ` : ""}has no content hash (a 64-hex contentHash), so a child cannot name it. Nothing was written.`
      ),
      { code: "LINEAGE_PARENT_IDENTITY_MISSING" }
    );
  }
  const parentLineage = parent.lineage || {};

  return {
    artifactId: "", // To be computed after the rest of the artifact is hashed
    lineageId: parentLineage.lineageId || parentId,
    parentArtifactId: parentId,
    rootArtifactId: parentLineage.rootArtifactId || parentId,
    sequence: (parentLineage.sequence || 0) + 1
  };
}
