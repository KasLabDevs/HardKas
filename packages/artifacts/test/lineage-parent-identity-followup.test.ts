import { describe, it, expect } from "vitest";
import { createLineageTransition, verifyLineage } from "../src/lineage.js";
import { resolveLineageChain } from "../src/lineage-chain.js";

// FOLLOWUP-CHECK 2026-12-02 (4e).
//  - createLineageTransition named a parent without a content hash by a label (artifactId, planId, signedId) or by
//    "0"×64: the child was written with a reference no store can resolve. It now refuses, before the child exists.
//  - resolveLineageChain read a parent reference equal to the artifact's own identity as "no parent" and reported a
//    complete chain with no issue, while verifyLineage calls the same artifact SELF_PARENT. It now says SELF_PARENT.

const H = "ab".repeat(32);
const P = "cd".repeat(32);

describe("FOLLOWUP-CHECK 2026-12-02 (4e) · a lineage parent is an identity", () => {
  it("LP-1: a parent without a 64-hex contentHash is refused (LINEAGE_PARENT_IDENTITY_MISSING); labels and zeros never stand in", () => {
    const parents: any[] = [
      {},
      { planId: "plan-label" },
      { signedId: "signed-label" },
      { artifactId: P },
      { contentHash: "" },
      { contentHash: "not-a-hash" },
      { contentHash: P.slice(2) },
      null,
      undefined
    ];
    for (const parent of parents) {
      let error: any;
      try {
        createLineageTransition(parent, "hardkas.signedTx");
      } catch (e) {
        error = e;
      }
      expect(error?.code, JSON.stringify(parent)).toBe("LINEAGE_PARENT_IDENTITY_MISSING");
    }
  });

  it("LP-2 (control): a parent with its content hash is named by it, its lineage carried down", () => {
    expect(createLineageTransition({ contentHash: P }, "hardkas.signedTx")).toEqual({
      artifactId: "",
      lineageId: P,
      parentArtifactId: P,
      rootArtifactId: P,
      sequence: 1
    });
    expect(createLineageTransition({ contentHash: P, lineage: { lineageId: H, rootArtifactId: H, sequence: 3 } }, "hardkas.txReceipt")).toMatchObject({
      lineageId: H,
      parentArtifactId: P,
      rootArtifactId: H,
      sequence: 4
    });
  });

  it("LP-3: an artifact that names itself as parent is SELF_PARENT in the chain walk, as in verifyLineage (it was a complete root)", () => {
    const self = {
      schema: "hardkas.signedTx",
      contentHash: H,
      lineage: { artifactId: H, lineageId: H, rootArtifactId: H, parentArtifactId: H, sequence: 1 }
    };
    expect(verifyLineage(self).issues.map((i) => i.code)).toContain("SELF_PARENT");
    const chain = resolveLineageChain(self);
    expect(chain.complete).toBe(false);
    expect(chain.issues.map((i) => i.code)).toEqual(["SELF_PARENT"]);
    // named by its content hash only (another lineage artifactId): the same
    const byHash = resolveLineageChain({ ...self, lineage: { ...self.lineage, artifactId: P } });
    expect(byHash.issues.map((i) => i.code)).toEqual(["SELF_PARENT"]);
  });

  it("LP-4 (control): a root (empty parent reference) is still a complete chain", () => {
    const root = { schema: "hardkas.txPlan", contentHash: H, lineage: { artifactId: H, lineageId: H, rootArtifactId: H, parentArtifactId: "", sequence: 0 } };
    const chain = resolveLineageChain(root);
    expect(chain).toMatchObject({ complete: true, issues: [] });
  });
});
