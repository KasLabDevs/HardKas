// FOLLOWUP-CHECK 2026-12-02 (4b). verifyZkCorpus read each groth16 fixture's manifest from the fixture path as given,
// into a throwaway issue list (`readJson(fixturePath, [])`). inspect and verify accept a directory (→ its manifest.json),
// so a corpus naming its fixtures by directory passed them, but that read failed (EISDIR) without a word: the fixture's
// cryptographicVerification claim was never held to M-02 (expectedMathStatus, pinned key, the pairing actually run).
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyZkCorpus } from "../src/index.js";

function repoRoot(): string {
  let current = path.dirname(fileURLToPath(import.meta.url));
  while (current !== path.dirname(current)) {
    if (fs.existsSync(path.join(current, "pnpm-workspace.yaml"))) return current;
    current = path.dirname(current);
  }
  throw new Error("repo root not found");
}

const ZK = path.join(repoRoot(), "fixtures", "toccata-v2", "zk");
const rj = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));

/** A copy of the shipped corpus whose fixtures are named by directory; `edit` changes its manifest further. */
async function withDirectoryCorpus<T>(edit: (manifest: any) => void, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zk-dir-corpus-"));
  try {
    fs.cpSync(ZK, dir, { recursive: true });
    const mp = path.join(dir, "manifest.json");
    const m = rj(mp);
    for (const f of m.fixtures) f.path = String(f.path).replace(/\/manifest\.json$/, "");
    edit(m);
    fs.writeFileSync(mp, JSON.stringify(m, null, 2));
    return await run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("FOLLOWUP-CHECK 2026-12-02 (4b) · verifyZkCorpus with fixtures named by directory", () => {
  it("ZD-1: the shipped corpus by directory passes with its math claim checked, as it does by manifest path", async () => {
    const shipped = await verifyZkCorpus(ZK, repoRoot());
    expect(shipped.ok, JSON.stringify(shipped.issues)).toBe(true);
    await withDirectoryCorpus(
      () => {},
      async (dir) => {
        const res = await verifyZkCorpus(dir, os.tmpdir());
        expect(res.ok, JSON.stringify(res.issues)).toBe(true);
        expect(res.summary.fixturesChecked).toBe(shipped.summary.fixturesChecked);
        // the multiplier toy claims a cryptographic verification: it is held to it by directory too (0 before)
        expect(res.summary.mathChecked).toBe(shipped.summary.mathChecked);
        expect(res.summary.mathChecked).toBe(1);
      }
    );
  });

  it("ZD-2: a fixture named by directory that claims math verification without expectedMathStatus is refused", async () => {
    await withDirectoryCorpus(
      (m) => {
        for (const f of m.fixtures) if (f.id === "groth16-multiplier-toy") delete f.expectedMathStatus;
      },
      async (dir) => {
        const res = await verifyZkCorpus(dir, os.tmpdir());
        expect(res.ok).toBe(false);
        expect(res.status).toBe("ZK_CORPUS_VERIFICATION_FAIL");
        expect(res.issues.map((i) => i.code)).toContain("ZK_MATH_EXPECTATION_MISSING");
      }
    );
  });
});
