import fs from "node:fs";
import path from "node:path";
import { getHardkasHome } from "@hardkas/core";

/**
 * FORENSIC 2026-11-27 · PLAN-AUTHORSHIP-1 (TX-01 follow-up). A plan's contentHash is unkeyed: whoever can write a plan
 * file (a shared or synced folder, a CI artifact, an attachment) can change it — add an output, redirect one — and seal
 * it again, and it verifies. What they cannot do is make it a plan THIS user planned: every node-network plan HardKAS
 * makes is recorded by its contentHash outside the workspace (which may itself be shared), under the user's own
 * HARDKAS_HOME. A plan with no record was planned elsewhere or changed after it was planned; `tx.sign` signs it only
 * with the caller's explicit consent (`allowForeignPlan`, CLI `--foreign-plan`). The simulator is not concerned.
 *
 * Where the records live: `$HARDKAS_AUTHORED_PLANS_DIR`, else `<HARDKAS_HOME>/authored-plans`.
 */
export function authoredPlansDir(): string {
  const fromEnv = process.env.HARDKAS_AUTHORED_PLANS_DIR;
  return fromEnv && fromEnv.trim() !== "" ? path.resolve(fromEnv) : path.join(getHardkasHome(), "authored-plans");
}

const isContentHash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const recordOf = (contentHash: string, dir: string) => path.join(dir, contentHash.slice(0, 2), contentHash);

/**
 * Records a plan this user just made (by its contentHash). Simulator plans are not recorded. Best effort: a location
 * that cannot be written leaves the plan unrecorded, and signing it then asks for the explicit consent.
 */
export function recordAuthoredPlan(plan: unknown, dir: string = authoredPlansDir()): void {
  const p = plan as { contentHash?: unknown; planId?: unknown; networkId?: unknown; mode?: unknown } | null | undefined;
  if (!p || p.mode === "simulator" || !isContentHash(p.contentHash)) return;
  try {
    const file = recordOf(p.contentHash, dir);
    if (fs.existsSync(file)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ planId: p.planId ?? null, networkId: p.networkId ?? null }) + "\n", { mode: 0o600 });
  } catch {
    // unrecorded: tx.sign asks for the explicit consent instead
  }
}

/** Whether this user recorded the plan (by its contentHash) when it was made. */
export function isAuthoredPlan(plan: unknown, dir: string = authoredPlansDir()): boolean {
  const hash = (plan as { contentHash?: unknown } | null | undefined)?.contentHash;
  return isContentHash(hash) && fs.existsSync(recordOf(hash, dir));
}
