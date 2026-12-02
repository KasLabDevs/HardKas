import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runArtifactVerify } from "../src/runners/artifact-verify-runner.js";

// -----------------------------------------------------------------------------
// FINDINGS-CHECK 2026-12-02 · `hardkas verify` refused a target only when its lexical path AND its real path were both
// outside the workspace, so a link inside the workspace that points outside passed, and a directory walk followed links
// out (or round a loop until it failed). Now the real path decides: the target's, and every entry's of a directory walk;
// a path that does not exist is placed under its nearest existing ancestor, so a workspace reached through a link (macOS
// temp dirs: /var is /private/var) is not refused by mistake. In-process (the runner `hardkas verify` calls); directory
// links are junctions on Windows (no privilege needed); throwaway temp directories.
// -----------------------------------------------------------------------------

const made: string[] = [];
const tmp = (label: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `hk-verify-real-${label}-`));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const linkDir = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
/** A file link; false where this OS user may not create one (Windows without Developer Mode). */
const linkFile = (target: string, at: string): boolean => {
  try {
    fs.symlinkSync(target, at, "file");
    return true;
  } catch (e: any) {
    if (process.platform === "win32" && e?.code === "EPERM") return false;
    throw e;
  }
};

const verify = (workspaceRoot: string, target: string, extra: Record<string, unknown> = {}) =>
  runArtifactVerify({ path: target, strict: true, json: true, workspaceRoot, containedInWorkspace: true, command: "verify", ...extra } as any);

describe("FINDINGS-CHECK 2026-12-02 · hardkas verify decides containment on real paths", () => {
  it("VR-1 a directory link inside the workspace pointing outside: the link and a file through it are refused (they passed)", async () => {
    const ws = tmp("ws");
    const outside = tmp("outside");
    fs.writeFileSync(path.join(outside, "secret.json"), "{}");
    linkDir(outside, path.join(ws, "escape"));
    await expect(verify(ws, "escape")).rejects.toMatchObject({ code: "ARTIFACT_PATH_OUTSIDE_WORKSPACE" });
    await expect(verify(ws, path.join("escape", "secret.json"))).rejects.toMatchObject({ code: "ARTIFACT_PATH_OUTSIDE_WORKSPACE" });
  });

  it("VR-2 a file link inside the workspace pointing outside is refused (where the OS lets this user create one)", async () => {
    const ws = tmp("ws");
    const outside = tmp("outside");
    fs.writeFileSync(path.join(outside, "secret.json"), "{}");
    if (!linkFile(path.join(outside, "secret.json"), path.join(ws, "plan.json"))) return;
    await expect(verify(ws, "plan.json")).rejects.toMatchObject({ code: "ARTIFACT_PATH_OUTSIDE_WORKSPACE" });
  });

  it("VR-3 a directory walk: an entry linking outside refuses the whole verification, naming it, before anything is read", async () => {
    const ws = tmp("ws");
    const outside = tmp("outside");
    fs.writeFileSync(path.join(outside, "secret.json"), "{}");
    const artifacts = path.join(ws, ".hardkas", "artifacts");
    fs.mkdirSync(path.join(artifacts, "plans"), { recursive: true });
    linkDir(outside, path.join(artifacts, "plans", "escape"));
    const err: any = await verify(ws, ".hardkas/artifacts", { recursive: true }).then(
      () => undefined,
      (e) => e
    );
    expect(err?.code).toBe("ARTIFACT_PATH_OUTSIDE_WORKSPACE");
    expect(err.message).toContain(path.join("plans", "escape"));
    expect(err.message).toMatch(/Nothing was verified/);
  });

  it("VR-4 a directory link back up (a loop) is walked once: the walk ends", async () => {
    const ws = tmp("ws");
    const artifacts = path.join(ws, ".hardkas", "artifacts");
    fs.mkdirSync(artifacts, { recursive: true });
    linkDir(artifacts, path.join(artifacts, "loop"));
    await expect(verify(ws, ".hardkas/artifacts", { recursive: true })).resolves.toBeUndefined();
  });

  it("VR-5 a workspace reached through a link, or a target whose real path is inside: not refused (a missing file is PATH_NOT_FOUND)", async () => {
    const real = tmp("real");
    const via = tmp("via");
    linkDir(real, path.join(via, "ws"));
    const linkedRoot = path.join(via, "ws");
    await expect(verify(linkedRoot, "missing.json")).rejects.toMatchObject({ code: "PATH_NOT_FOUND" });
    // a lexical path outside that resolves inside: the real path decides, so it is not refused as outside
    await expect(verify(real, path.join(linkedRoot, "missing.json"))).rejects.toMatchObject({ code: "PATH_NOT_FOUND" });
  });
});
