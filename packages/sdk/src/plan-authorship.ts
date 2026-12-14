import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HardkasError, getHardkasHome, isMainnetNetworkId } from "@hardkas/core";
import { STALE_ARTIFACT_MAX_AGE_HOURS } from "@hardkas/artifacts";

/**
 * FORENSIC 2026-11-27 · PLAN-AUTHORSHIP-1 (TX-01 follow-up). A plan's contentHash is unkeyed: whoever can write a plan
 * file (a shared or synced folder, a CI artifact, an attachment) can change it — add an output, redirect one — and seal
 * it again, and it verifies. What they cannot do is make it a plan THIS user planned: every node-network plan HardKAS
 * makes is recorded by its contentHash outside the workspace (which may itself be shared), under the user's own
 * HARDKAS_HOME. A plan with no record was planned elsewhere or changed after it was planned; `tx.sign` signs it only
 * with the caller's explicit consent (`allowForeignPlan`, CLI `--foreign-plan`). The simulator is not concerned.
 *
 * MA-05 hardening:
 *  - Each authorship record carries an explicit expiry matching `STALE_ARTIFACT_MAX_AGE_HOURS` and an HMAC keyed by
 *    a local secret in the authored-plans directory (`.authorship-key`), rejecting expired or tampered records.
 */
export function authoredPlansDir(): string {
  const defaultDir = path.join(path.resolve(getHardkasHome()), "authored-plans");
  const fromEnv = process.env.HARDKAS_AUTHORED_PLANS_DIR;
  return fromEnv && fromEnv.trim() !== "" ? path.resolve(fromEnv) : defaultDir;
}

const isContentHash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const recordOf = (contentHash: string, dir: string) => path.join(dir, contentHash.slice(0, 2), contentHash);
const AUTHORSHIP_TTL_MS = STALE_ARTIFACT_MAX_AGE_HOURS * 60 * 60 * 1000;

function getOrCreateAuthorshipKey(dir: string): Buffer {
  const keyFile = path.join(dir, ".authorship-key");
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, "utf8").trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, "hex");
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyFile, key.toString("hex") + "\n", { flag: "wx", mode: 0o600 });
    return key;
  } catch {
    const hex = fs.readFileSync(keyFile, "utf8").trim();
    return Buffer.from(hex, "hex");
  }
}

function readAuthorshipKeyIfPresent(dir: string): Buffer | undefined {
  const keyFile = path.join(dir, ".authorship-key");
  if (!fs.existsSync(keyFile)) return undefined;
  const hex = fs.readFileSync(keyFile, "utf8").trim();
  return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, "hex") : undefined;
}

/**
 * R1-4 (review of MAINNET-ONE-DOOR-1, 2026-12-06) · who wrote a record: HardKAS's own planner (`sdk.tx.plan`, the HD
 * wallet's sweep), or a caller through the public `recordAuthoredPlan` (no origin, the format records had before). On
 * mainnet only the planner's records count. The MAC covers the origin, so a caller's record cannot be relabelled through
 * HardKAS's routes; code that runs as the user can still write records directly (the key is in the same directory).
 */
export const PLANNER_RECORD_ORIGIN = "hardkas-planner";

function computeAuthorshipMac(
  key: Buffer,
  contentHash: string,
  planId: string | null,
  networkId: string | null,
  expiresAt: number,
  origin?: string
): string {
  const covered = `${contentHash}\n${planId ?? ""}\n${networkId ?? ""}\n${expiresAt}`;
  return crypto
    .createHmac("sha256", key)
    .update(origin === undefined ? covered : `${covered}\n${origin}`)
    .digest("hex");
}

/** A plan's authorship record, read and authenticated (its MAC, its expiry), or undefined. */
function verifiedRecordOf(plan: unknown, dir: string): { readonly expiresAt: number; readonly origin?: string } | undefined {
  const hash = (plan as { contentHash?: unknown } | null | undefined)?.contentHash;
  if (!isContentHash(hash)) return undefined;
  const file = recordOf(hash, dir);
  if (!fs.existsSync(file)) return undefined;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const expiresAt = Number(data?.expiresAt);
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return undefined;
    const mac = typeof data?.mac === "string" ? data.mac : "";
    const origin = typeof data?.origin === "string" ? data.origin : undefined;
    if (data?.origin !== undefined && origin === undefined) return undefined;
    const key = readAuthorshipKeyIfPresent(dir);
    if (!key) return undefined;
    const expected = computeAuthorshipMac(
      key,
      hash,
      typeof data?.planId === "string" ? data.planId : null,
      typeof data?.networkId === "string" ? data.networkId : null,
      expiresAt,
      origin
    );
    if (mac.length !== expected.length || !/^[0-9a-f]+$/.test(mac)) return undefined;
    if (!crypto.timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(expected, "hex"))) return undefined;
    return origin === undefined ? { expiresAt } : { expiresAt, origin };
  } catch {
    return undefined;
  }
}

/** Whether a plan is for mainnet: its network says so, or an address it names has the mainnet prefix. */
function isMainnetPlan(plan: unknown): boolean {
  const p = plan as { networkId?: unknown; from?: any; outputs?: any; change?: any; to?: any } | null | undefined;
  if (!p || typeof p !== "object") return false;
  if (isMainnetNetworkId(p.networkId)) return true;
  const addresses: unknown[] = [p.from?.address, p.change?.address, p.to?.address, ...(Array.isArray(p.outputs) ? p.outputs.map((o: any) => o?.address) : [])];
  return addresses.some((a) => typeof a === "string" && /^kaspa:/i.test(a.trim()) && !/^kaspa:sim_/i.test(a.trim()));
}

/**
 * Records a plan the SDK's own planner just made (by its contentHash). Internal to the SDK: not exported from the
 * package. Simulator plans are not recorded. Best effort: a location that cannot be written leaves the plan unrecorded,
 * and signing it then asks for the explicit consent (refused on mainnet).
 */
export function recordPlanAuthoredHere(plan: unknown, dir: string = authoredPlansDir()): void {
  writeAuthorshipRecord(plan, dir, PLANNER_RECORD_ORIGIN);
}

function writeAuthorshipRecord(plan: unknown, dir: string, origin: string | undefined): void {
  const p = plan as { contentHash?: unknown; planId?: unknown; networkId?: unknown; mode?: unknown } | null | undefined;
  if (!p || p.mode === "simulator" || !isContentHash(p.contentHash)) return;
  try {
    const file = recordOf(p.contentHash, dir);
    const planId = typeof p.planId === "string" ? p.planId : null;
    const networkId = typeof p.networkId === "string" ? p.networkId : null;
    const now = Date.now();
    const expiresAt = now + AUTHORSHIP_TTL_MS;
    const key = getOrCreateAuthorshipKey(dir);
    const mac = computeAuthorshipMac(key, p.contentHash, planId, networkId, expiresAt, origin);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      file,
      JSON.stringify({ planId, networkId, recordedAt: now, expiresAt, ...(origin !== undefined ? { origin } : {}), mac }) + "\n",
      { mode: 0o600 }
    );
  } catch {
    // unrecorded: tx.sign asks for the explicit consent instead
  }
}

/**
 * Records a plan this user just made (by its contentHash), for a planner of its own (public since 1.0.1). Simulator
 * plans are not recorded; best effort, as `tx.plan`'s own record.
 *
 * MAINNET-ONE-DOOR-1 (decision 2): a mainnet plan is refused (MAINNET_PLAN_AUTHORSHIP_REFUSED, nothing recorded). On
 * mainnet a plan counts as this user's only when HardKAS's own planner made it (`sdk.tx.plan`, `hardkas tx plan`), so a
 * program cannot make a plan it changed pass for one planned here. This is a rule of HardKAS's routes, not a boundary:
 * code that runs as the user can write the records directly (REVIEW.md 16.2, F7).
 */
export function recordAuthoredPlan(plan: unknown, dir: string = authoredPlansDir()): void {
  if (isMainnetPlan(plan)) {
    throw new HardkasError(
      "MAINNET_PLAN_AUTHORSHIP_REFUSED",
      "Refusing to record a mainnet plan as authored here: on mainnet only HardKAS's own planner records a plan (`sdk.tx.plan`, " +
        "`hardkas tx plan`). Plan the payment with it. Nothing was recorded."
    );
  }
  // a caller's record names no origin (R1-4): it never counts as the planner's on mainnet
  writeAuthorshipRecord(plan, dir, undefined);
}

/** Whether this user recorded the plan (by its contentHash) when it was made, still within expiry and authenticated. */
export function isAuthoredPlan(plan: unknown, dir: string = authoredPlansDir()): boolean {
  return verifiedRecordOf(plan, dir) !== undefined;
}

/**
 * R1-4 · whether HardKAS's own planner recorded the plan here (an authenticated record whose origin is the planner's),
 * not a caller through `recordAuthoredPlan`. What mainnet asks. Internal to the SDK: not exported from the package.
 */
export function isPlannerAuthoredPlan(plan: unknown, dir: string = authoredPlansDir()): boolean {
  return verifiedRecordOf(plan, dir)?.origin === PLANNER_RECORD_ORIGIN;
}

/**
 * R1-2 (review of MAINNET-ONE-DOOR-1, 2026-12-06) · when HardKAS's planner recorded the plan here, as an ISO time: its
 * record's expiry (which the record's MAC covers) less the record's lifetime. A plan's own `createdAt` is not part of
 * its identity (anyone who can write the plan file can change it without changing its contentHash), so the mainnet
 * send's double-payment rule asks this instead. Undefined without a planner's authenticated record. Internal to the SDK.
 */
export function plannerRecordedAt(plan: unknown, dir: string = authoredPlansDir()): string | undefined {
  const record = verifiedRecordOf(plan, dir);
  if (record?.origin !== PLANNER_RECORD_ORIGIN) return undefined;
  const at = record.expiresAt - AUTHORSHIP_TTL_MS;
  return Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : undefined;
}
