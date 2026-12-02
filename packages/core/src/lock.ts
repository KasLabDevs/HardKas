import { HardkasSchemas } from "./registry.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { HardkasError } from "./index.js";
import { EnvironmentTelemetry } from "./telemetry.js";
import { plainChildPath } from "./fs.js";
import { judgeAppendLock } from "./append-coordinator.js";

/**
 * HardKAS Lock Metadata schema v1
 */
export interface LockMetadata {
  schema: typeof HardkasSchemas.LockV1;
  name: string;
  pid: number;
  command: string;
  cwd: string;
  hostname: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface LockHandle {
  readonly path: string;
  readonly metadata: LockMetadata;
  release(): Promise<void>;
}

export interface AcquireLockArgs {
  rootDir: string;
  name: string;
  command?: string;
  staleMs?: number;
  wait?: boolean;
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * ARTIFACT-LOCK-REENTRANCY-1: one lock file held by this process. Its handles are shares of it, released once each, and
 * the file goes with the last share — only if it is still exactly the file this holding wrote. Holdings are visible to
 * the call chain running inside them (withLock/withLocks) through one AsyncLocalStorage shared by every copy of this
 * module in the process: a nested acquisition joins, while another process or an independent operation of this same
 * process is excluded as before.
 */
interface Holding {
  readonly key: string;
  readonly lockPath: string;
  readonly content: string;
  readonly metadata: LockMetadata;
  shares: number;
}

/**
 * EVIDENCE-TRUST-1 (D9): what a lock records about its holder when the caller names no command — the executable, the
 * script and at most two command words (`tx send`), never the arguments. A lock needs no credentials to do its job, and
 * an argument can carry one (`--url https://user:password@…`) that would outlive a crash in `.hardkas/locks`.
 */
export function lockCommandOf(argv: readonly string[]): string {
  const words: string[] = [];
  for (const token of argv.slice(2)) {
    if (words.length === 2 || !/^[a-z][a-z0-9-]*$/.test(token)) break;
    words.push(token);
  }
  return [...argv.slice(0, 2), ...words].join(" ");
}

const HOLDING_SCOPE = Symbol.for("@hardkas/core/lock-holding-scope.v1");
const HOLDING_OF = Symbol.for("@hardkas/core/lock-holding.v1");
const holdingScope: AsyncLocalStorage<ReadonlyMap<string, Holding>> =
  ((globalThis as any)[HOLDING_SCOPE] ??= new AsyncLocalStorage<ReadonlyMap<string, Holding>>());

/** Canonical identity of a lock: the real path of the workspace's lock directory plus the lock name. */
function holdingKey(lockDir: string, name: string): string {
  let dir = lockDir;
  try {
    dir = fs.realpathSync.native(lockDir);
  } catch {
    // keep the resolved path
  }
  return path.join(dir, `${name}.lock`);
}

function readLockFile(lockPath: string): string | undefined {
  try {
    return fs.readFileSync(lockPath, "utf-8");
  } catch {
    return undefined;
  }
}

function shareOf(holding: Holding): LockHandle {
  let released = false;
  const handle: LockHandle = {
    path: holding.lockPath,
    metadata: holding.metadata,
    release: async () => {
      if (released) return; // a share is released once; a repeated release never drops another share
      released = true;
      holding.shares--;
      if (holding.shares > 0) return;
      // never remove a file this holding did not write (replaced or recovered by someone else)
      if (readLockFile(holding.lockPath) === holding.content) {
        try {
          fs.unlinkSync(holding.lockPath);
        } catch {
          // as before: a failed unlink leaves a lock naming this (live) process
        }
      }
    }
  };
  Object.defineProperty(handle, HOLDING_OF, { value: holding, enumerable: false });
  return handle;
}

/** Runs fn inside the holdings of these handles, so acquisitions in its call chain join them. */
function runInHoldings<T>(handles: LockHandle[], fn: () => Promise<T>): Promise<T> {
  const scope = new Map(holdingScope.getStore() ?? []);
  for (const handle of handles) {
    const holding = (handle as any)[HOLDING_OF] as Holding | undefined;
    if (holding) scope.set(holding.key, holding);
  }
  return holdingScope.run(scope, fn);
}

/**
 * Deterministic lock ordering to avoid deadlocks.
 * workspace > node > accounts > simulator-state > artifacts > events > query-store
 * (a simulated execution holds simulator-state and takes artifacts inside it for its writes: SIMULATOR-EXECUTION-UNIT-1)
 */
export const LOCK_ORDER = [
  "workspace",
  "node",
  "accounts",
  "simulator-state",
  "artifacts",
  "events",
  "pending-spends",
  "query-store"
];

/** A corrupt lock younger than this is a holder between creating the file and writing its record: never recovered. */
const LOCK_CREATION_GRACE_MS = 2000;

/** What one attempt to remove a lock judged stale came to (recoverJudgedLock). */
type StaleLockRecovery =
  | { kind: "recovered" }
  | { kind: "retry" }
  | { kind: "waiting"; reason: string }
  | { kind: "blocked"; recoveryName: string; recoveryPath: string; reason: string; holder: Record<string, unknown> | undefined }
  | { kind: "failed"; error: unknown };

/** Removes `file` only if it still holds exactly `bytes` (what this call wrote); anything else is left alone. */
function removeIfStillMine(file: string, bytes: Buffer): void {
  try {
    if (fs.readFileSync(file).equals(bytes)) fs.unlinkSync(file);
  } catch {
    // gone already, or unreadable right now: left alone
  }
}

/**
 * FINDINGS-CHECK 2026-12-02 · removes a lock judged stale (its holder dead on this host, or a corrupt file past the
 * creation grace) the way append locks are recovered (append-coordinator, EVENT-LEDGER-2 D1 / closeout CL-4). Two
 * acquisitions that judged the same stale lock each unlinked whatever stood at the lock path: the first removed the
 * stale file and created its own lock, the second then removed THAT fresh lock and created its own, and both went on
 * holding the lock. Now:
 *  1. a recovery lock (`<name>.recover.lock`, taken with `wx`, carrying its recoverer's record) serializes the
 *     recoverers. An existing one is judged like a lock (judgeAppendLock) and never removed automatically: while its
 *     recoverer may be alive it is waited for ("waiting"); when its recoverer is gone (a recovery that stopped halfway)
 *     removing it could race with another recoverer, so the recovery fails closed ("blocked") and an administrator
 *     clears it with `hardkas lock clear <name>.recover --if-dead`;
 *  2. under it the lock is read again and removed ONLY if it is byte for byte the file judged and, for a corrupt file,
 *     still past the creation grace (a new holder's empty file is just as empty, but fresh). Nobody else removes a
 *     judged file while the recovery lock is held, so no new holder can appear between the check and the unlink.
 * The recovery lock this call took is released by this call, and only if it still holds what this call wrote.
 */
function recoverJudgedLock(
  lockDir: string,
  name: string,
  command: string,
  judged: Buffer,
  minAgeMs: number
): StaleLockRecovery {
  const lockPath = path.join(lockDir, `${name}.lock`);
  const recoveryName = `${name}.recover`;
  const recoveryPath = path.join(lockDir, `${recoveryName}.lock`);
  let fd: number;
  try {
    fd = fs.openSync(recoveryPath, "wx");
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return { kind: "failed", error: e };
    const recovery = judgeAppendLock(recoveryPath);
    if (recovery.state === "gone") return { kind: "retry" };
    if (recovery.state === "abandoned") {
      return { kind: "blocked", recoveryName, recoveryPath, reason: recovery.reason, holder: recovery.holder ? { ...recovery.holder } : undefined };
    }
    // a recovery that may still be running is waited for, never taken over
    return { kind: "waiting", reason: recovery.reason };
  }
  const record: LockMetadata = {
    schema: HardkasSchemas.LockV1,
    name: recoveryName,
    pid: process.pid,
    command,
    cwd: process.cwd(),
    hostname: os.hostname(),
    createdAt: new Date().toISOString(),
    expiresAt: null
  };
  const mine = Buffer.from(JSON.stringify(record, null, 2), "utf8");
  let written = 0;
  try {
    written = fs.writeSync(fd, mine);
    let current: Buffer;
    let stat: fs.Stats;
    try {
      current = fs.readFileSync(lockPath);
      stat = fs.statSync(lockPath);
    } catch {
      return { kind: "retry" }; // gone meanwhile: released, or recovered by someone else
    }
    // a different lock now (a new holder's), or a corrupt file that is not old any more: never touched
    if (!current.equals(judged) || (minAgeMs > 0 && Date.now() - stat.mtimeMs < minAgeMs)) return { kind: "retry" };
    fs.unlinkSync(lockPath);
    return { kind: "recovered" };
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { kind: "retry" };
    return { kind: "failed", error: e };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // closed already
    }
    removeIfStillMine(recoveryPath, mine.subarray(0, written));
  }
}

/** The way out of a blocked recovery: the recovery lock an earlier recovery left, and the lock-tool command that clears it. */
function blockedRecoveryText(r: Extract<StaleLockRecovery, { kind: "blocked" }>): string {
  const clear =
    typeof r.holder?.pid === "number"
      ? `'hardkas lock clear ${r.recoveryName} --if-dead' (it removes the recovery lock only if its process is gone)`
      : `'hardkas lock clear ${r.recoveryName} --force' (an empty or unreadable recovery lock names no process to check)`;
  return (
    `It is not recovered automatically: an earlier recovery of it stopped halfway and left its recovery lock ` +
    `${r.recoveryPath} (${r.reason}). HardKAS never removes a recovery lock by itself, because removing it could race ` +
    `with another recoverer. Check that no HardKAS command is running in this workspace, then run ${clear}; the next ` +
    `command recovers the lock.`
  );
}

/** A blocked recovery names the recovery lock as its cause, so the lock tools point at the file to clear. */
function blockedRecoveryCause(r: Extract<StaleLockRecovery, { kind: "blocked" }>): Record<string, unknown> {
  return { ...(r.holder ?? {}), name: r.recoveryName, path: r.recoveryPath };
}

/**
 * Acquires a named lock for the workspace.
 * Supports automatic stale lock recovery when the holding process is dead (recoverJudgedLock: one recoverer at a time,
 * and only the exact file judged stale is removed).
 */
export async function acquireLock(args: AcquireLockArgs): Promise<LockHandle> {
  const lockDir = path.join(args.rootDir, ".hardkas", "locks");
  // FOLLOWUP-CHECK 2026-12-02 (1): a lock name names ONE plain file directly in .hardkas/locks, as clearLock already
  // requires (CONTAINMENT-2). `../x`, a separator, a drive, a device name or an empty name never makes acquireLock (nor
  // withLock/withLocks, nor its stale-lock recovery) create, read or remove a file anywhere else. Decided before the
  // directory is created or anything is read.
  const lockPath = typeof args.name === "string" && args.name.trim() !== "" ? plainChildPath(lockDir, `${args.name}.lock`) : undefined;
  if (!lockPath) {
    throw new HardkasError(
      "LOCK_NAME_INVALID",
      `${JSON.stringify(args.name)} is not a lock name: a lock name is one plain file name, without separators, '..' or device names. Nothing was locked.`
    );
  }
  const timeoutMs = args.timeoutMs ?? 30000;
  const pollMs = args.pollMs ?? 250;
  const start = Date.now();
  const command = args.command || lockCommandOf(process.argv);
  let staleRecoveryAttempted = false;

  if (!fs.existsSync(lockDir)) {
    fs.mkdirSync(lockDir, { recursive: true });
  }

  // ARTIFACT-LOCK-REENTRANCY-1: an acquisition made inside a holding of this lock (its call chain) joins it
  const key = holdingKey(lockDir, args.name);
  const held = holdingScope.getStore()?.get(key);
  if (held && held.shares > 0) {
    if (readLockFile(lockPath) !== held.content) {
      throw new HardkasError(
        "LOCK_LOST",
        `Lock ${args.name} at ${lockPath} was removed or replaced from outside while this process held it; a nested acquisition cannot join it`
      );
    }
    held.shares++;
    return shareOf(held);
  }

  while (true) {
    try {
      // 1. Attempt atomic creation
      const metadata: LockMetadata = {
        schema: HardkasSchemas.LockV1,
        name: args.name,
        pid: process.pid,
        command,
        cwd: process.cwd(),
        hostname: os.hostname(),
        createdAt: new Date().toISOString(),
        expiresAt: null
      };

      const content = JSON.stringify(metadata, null, 2);
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, content);
      fs.closeSync(fd);

      return shareOf({ key, lockPath, content, metadata, shares: 1 });
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") {
        // Lock exists. Check liveness/staleness.
        // FINDINGS-CHECK 2026-12-02: the exact bytes judged are kept; a recovery removes that file and nothing else
        // (recoverJudgedLock), never a lock that replaced it meanwhile.
        let judged: Buffer | undefined;
        let existingMetadata: LockMetadata | null = null;
        try {
          judged = fs.readFileSync(lockPath);
          existingMetadata = JSON.parse(judged.toString("utf-8"));
        } catch (err) {
          // Corrupted lock file - attempt recovery
          let stats: fs.Stats | null = null;
          try {
            stats = fs.statSync(lockPath);
          } catch {
            // Lock disappeared
            continue;
          }

          const ageMs = Date.now() - stats.mtimeMs;
          if (ageMs < LOCK_CREATION_GRACE_MS) {
            // "In-flight" creation, not corrupt. Wait and retry.
            await new Promise((resolve) => setTimeout(resolve, pollMs));
            continue;
          }

          if (!staleRecoveryAttempted) {
            // an unreadable file cannot be compared under the recovery lock: it is never removed automatically
            const recovery: StaleLockRecovery =
              judged === undefined
                ? { kind: "failed", error: err }
                : recoverJudgedLock(lockDir, args.name, command, judged, LOCK_CREATION_GRACE_MS);
            if (recovery.kind === "retry") continue; // the lock changed meanwhile: judged again
            if (recovery.kind === "waiting") {
              if (Date.now() - start < timeoutMs) {
                await new Promise((resolve) => setTimeout(resolve, pollMs));
                continue;
              }
              throw new HardkasError(
                "LOCK_METADATA_INVALID",
                `Lock file at ${lockPath} is corrupted; a recovery of it is in progress (${recovery.reason}) and did not finish within ${timeoutMs} ms.`,
                { cause: err }
              );
            }
            if (recovery.kind === "blocked") {
              throw new HardkasError(
                "LOCK_METADATA_INVALID",
                `Lock file at ${lockPath} is corrupted. ${blockedRecoveryText(recovery)}`,
                { cause: blockedRecoveryCause(recovery) }
              );
            }
            staleRecoveryAttempted = true;
            if (recovery.kind === "recovered") {
              EnvironmentTelemetry.logAnomaly(
                "STALE_LOCK_RECOVERY",
                "medium",
                "lock",
                `Recovered corrupted lock file at ${lockPath} (Age: ${ageMs}ms)`,
                args.rootDir
              );
              continue; // Retry acquisition
            }
            throw new HardkasError(
              "LOCK_METADATA_INVALID",
              `Lock file at ${lockPath} is corrupted and cannot be recovered.`,
              { cause: err }
            );
          }
          throw new HardkasError(
            "LOCK_METADATA_INVALID",
            `Lock file at ${lockPath} is corrupted.`,
            { cause: err }
          );
        }

        if (existingMetadata) {
          // Process liveness check
          const isLocal = existingMetadata.hostname === os.hostname();
          const isAlive = isLocal ? isProcessAlive(existingMetadata.pid) : true;

          if (!isAlive && !staleRecoveryAttempted) {
            // Stale lock detected - recover exactly the file judged, then retry
            const recovery = recoverJudgedLock(lockDir, args.name, command, judged!, 0);
            if (recovery.kind === "retry") continue; // the lock changed meanwhile: judged again
            if (recovery.kind === "waiting") {
              if (Date.now() - start < timeoutMs) {
                await new Promise((resolve) => setTimeout(resolve, pollMs));
                continue;
              }
              throw new HardkasError(
                "STALE_LOCK",
                `Workspace is locked by a dead process (PID: ${existingMetadata.pid}); a recovery of it is in progress (${recovery.reason}) and did not finish within ${timeoutMs} ms.`,
                { cause: existingMetadata }
              );
            }
            if (recovery.kind === "blocked") {
              throw new HardkasError(
                "STALE_LOCK",
                `Workspace is locked by a dead process (PID: ${existingMetadata.pid}). ${blockedRecoveryText(recovery)}`,
                { cause: blockedRecoveryCause(recovery) }
              );
            }
            staleRecoveryAttempted = true;
            if (recovery.kind === "recovered") {
              EnvironmentTelemetry.logAnomaly(
                "STALE_LOCK_RECOVERY",
                "medium",
                "lock",
                `Recovered lock held by dead process (PID: ${existingMetadata.pid})`,
                args.rootDir
              );
              continue; // Retry acquisition after recovery
            }
            throw new HardkasError(
              "STALE_LOCK",
              `Workspace is locked by a dead process (PID: ${existingMetadata.pid}). Failed to auto-recover: ${recovery.error}`,
              { cause: existingMetadata }
            );
          }

          if (!isAlive) {
            // Already attempted recovery once - don't retry forever
            throw new HardkasError(
              "STALE_LOCK",
              `Workspace is locked by a dead process (PID: ${existingMetadata.pid}).`,
              { cause: existingMetadata }
            );
          }

          // Lock is held by a live process
          if (args.wait && Date.now() - start < timeoutMs) {
            EnvironmentTelemetry.logAnomaly(
              "LOCK_CONTENTION",
              "low",
              "lock",
              `Waiting for lock ${args.name} held by PID ${existingMetadata.pid}`,
              args.rootDir
            );
            await new Promise((resolve) => setTimeout(resolve, pollMs));
            continue;
          }

          throw new HardkasError(
            args.wait ? "LOCK_TIMEOUT" : "LOCK_HELD",
            `Workspace is locked by another HardKAS process (PID: ${existingMetadata.pid}).`,
            { cause: existingMetadata }
          );
        }
      }
      throw e;
    }
  }
}

/**
 * Helper to run a task with a single lock.
 */
export async function withLock<T>(
  args: AcquireLockArgs,
  fn: (handle: LockHandle) => Promise<T>
): Promise<T> {
  const handle = await acquireLock(args);
  try {
    return await runInHoldings([handle], () => fn(handle));
  } finally {
    await handle.release();
  }
}

/**
 * Helper to run a task with multiple locks in deterministic order.
 */
export async function withLocks<T>(
  rootDir: string,
  names: string[],
  fn: () => Promise<T>,
  options: { command?: string; wait?: boolean; timeoutMs?: number } = {}
): Promise<T> {
  // Sort names according to LOCK_ORDER
  const sortedNames = [...names].sort((a, b) => {
    const idxA = LOCK_ORDER.indexOf(a);
    const idxB = LOCK_ORDER.indexOf(b);
    return idxA - idxB;
  });

  const handles: LockHandle[] = [];
  try {
    for (const name of sortedNames) {
      handles.push(await acquireLock({ rootDir, name, ...options }));
    }
    return await runInHoldings(handles, fn);
  } finally {
    // Release in reverse order
    for (const handle of handles.reverse()) {
      await handle.release();
    }
  }
}

/**
 * Checks if a process is alive.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    // signal 0 does not kill the process but performs error checking
    process.kill(pid, 0);
    return true; // 0 success -> alive
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === "EPERM") return true; // Permission denied -> alive
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return false; // Process not found -> dead

    // Windows might return other errors, treat as ambiguous (assume alive to prevent aggressive deletion)
    return true;
  }
}

/**
 * Lists all active locks in the workspace.
 */
export function listLocks(
  rootDir: string
): Array<{ name: string; metadata: LockMetadata; path: string; isAlive: boolean }> {
  const lockDir = path.join(rootDir, ".hardkas", "locks");
  if (!fs.existsSync(lockDir)) return [];

  const files = fs.readdirSync(lockDir).filter((f) => f.endsWith(".lock"));
  const result = [];

  for (const file of files) {
    const lockPath = path.join(lockDir, file);
    try {
      const metadata = JSON.parse(fs.readFileSync(lockPath, "utf-8")) as LockMetadata;
      result.push({
        name: path.basename(file, ".lock"),
        metadata,
        path: lockPath,
        isAlive: metadata.hostname === os.hostname() ? isProcessAlive(metadata.pid) : true // Assume alive if remote
      });
    } catch (e) {
      // Corrupt lock metadata
    }
  }
  return result;
}

/**
 * Safely clears a lock if criteria are met.
 */
export function clearLock(
  rootDir: string,
  name: string,
  options: { force?: boolean; ifDead?: boolean } = {}
): { cleared: boolean; reason?: string } {
  const lockDir = path.join(rootDir, ".hardkas", "locks");
  // CONTAINMENT-2 (R1-I1): `name` names ONE plain lock file directly in .hardkas/locks. That, and the entry found
  // there being a plain file that physically lives in that directory, is decided before anything is read or removed.
  const lockPath = plainChildPath(lockDir, `${name}.lock`);
  const refuse = (why: string) =>
    new HardkasError("LOCK_NAME_INVALID", `${JSON.stringify(name)} is not a lock of ${lockDir}: ${why}. Nothing was read or removed.`);
  if (!lockPath) throw refuse("a lock name is one plain file name, without separators, '..' or device names");

  let entry: fs.Stats;
  try {
    entry = fs.lstatSync(lockPath);
  } catch {
    return { cleared: false, reason: "Lock not found" };
  }
  if (!entry.isFile() || path.dirname(fs.realpathSync.native(lockPath)) !== fs.realpathSync.native(lockDir)) {
    throw refuse(`${lockPath} is not a plain file of that directory`);
  }

  let metadata: LockMetadata;
  try {
    metadata = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
  } catch (e) {
    if (options.force) {
      fs.unlinkSync(lockPath);
      return { cleared: true };
    }
    return { cleared: false, reason: "Corrupt metadata (use --force to clear)" };
  }

  const isLocal = metadata.hostname === os.hostname();
  const isAlive = isLocal ? isProcessAlive(metadata.pid) : true;

  if (options.ifDead) {
    if (!isLocal)
      return {
        cleared: false,
        reason: "Cannot verify liveness of remote lock (host: " + metadata.hostname + ")"
      };
    if (isAlive)
      return { cleared: false, reason: `Process (PID: ${metadata.pid}) is still alive` };
  } else if (!options.force) {
    return {
      cleared: false,
      reason: "Lock is potentially active. Use --force or --if-dead."
    };
  }

  fs.unlinkSync(lockPath);
  return { cleared: true };
}

/**
 * FOLLOWUP-CHECK 2026-12-02 (4f) · one lock file of a workspace, judged without touching it (see workspaceLockFiles).
 *  - `held`: its process is alive on this host · `stale`: its process is gone on this host (the only state a repair
 *    removes) · `remote`: written on another host, or naming none (never judged from here) · `unreadable`: no record to
 *    judge (empty, corrupt, no PID).
 */
export interface WorkspaceLockFile {
  readonly name: string;
  readonly path: string;
  /** `locks`: .hardkas/locks (the workspace locks: LockV1 records) · `hardkas`: .hardkas itself (keystore and query-store rebuild locks: a bare PID). */
  readonly location: "locks" | "hardkas";
  readonly state: "held" | "stale" | "remote" | "unreadable";
  readonly pid?: number;
  readonly command?: string;
}

function judgeLockText(text: string, location: WorkspaceLockFile["location"]): Pick<WorkspaceLockFile, "state" | "pid" | "command"> {
  if (location === "hardkas") {
    const digits = /^\s*(\d+)\s*$/.exec(text)?.[1];
    const pid = digits === undefined ? NaN : Number(digits);
    if (!Number.isSafeInteger(pid) || pid <= 0) return { state: "unreadable" };
    return { state: isProcessAlive(pid) ? "held" : "stale", pid };
  }
  let record: Partial<LockMetadata> | null;
  try {
    record = JSON.parse(text);
  } catch {
    return { state: "unreadable" };
  }
  const pid = record?.pid;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return { state: "unreadable" };
  const command = typeof record?.command === "string" ? { command: record.command } : {};
  // as clearLock: a lock whose host is not this one (or not named) is never judged from here
  if (record?.hostname !== os.hostname()) return { state: "remote", pid, ...command };
  return { state: isProcessAlive(pid) ? "held" : "stale", pid, ...command };
}

/**
 * FOLLOWUP-CHECK 2026-12-02 (4f): every lock file of a workspace, judged without removing anything: the workspace locks
 * in .hardkas/locks (LockV1 records, recovery and append locks included) and the bare-PID locks in .hardkas itself (the
 * keystore and query-store rebuild locks). `hardkas repair`, `hardkas doctor` and the dev-server's health looked at
 * `.hardkas/*.lock` only, so they never saw the workspace locks, and `repair --force` removed what it did see unjudged.
 * A link or a folder named `*.lock` is not a lock this judges.
 */
export function workspaceLockFiles(rootDir: string): WorkspaceLockFile[] {
  const hardkas = path.join(rootDir, ".hardkas");
  const out: WorkspaceLockFile[] = [];
  for (const [location, dir] of [
    ["locks", path.join(hardkas, "locks")],
    ["hardkas", hardkas]
  ] as const) {
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".lock")).sort();
    } catch {
      continue; // no such folder
    }
    for (const file of files) {
      const filePath = path.join(dir, file);
      const name = file.slice(0, -".lock".length);
      try {
        if (!fs.lstatSync(filePath).isFile()) continue;
      } catch {
        continue; // gone meanwhile
      }
      let text: string;
      try {
        text = fs.readFileSync(filePath, "utf-8");
      } catch {
        out.push({ name, path: filePath, location, state: "unreadable" });
        continue;
      }
      out.push({ name, path: filePath, location, ...judgeLockText(text, location) });
    }
  }
  return out;
}

/**
 * FOLLOWUP-CHECK 2026-12-02 (4f): removes ONE lock file that workspaceLockFiles judged stale, after judging it again from
 * what is on disk now (its process still gone on this host): a held, remote or unreadable lock is never removed. A
 * workspace lock goes through clearLock (`--if-dead`); a bare-PID lock is removed only if it still holds the same PID.
 */
export function removeStaleWorkspaceLock(rootDir: string, lock: WorkspaceLockFile): { removed: boolean; reason?: string } {
  if (lock.location === "locks") {
    const r = clearLock(rootDir, lock.name, { ifDead: true });
    return r.cleared ? { removed: true } : { removed: false, reason: r.reason ?? "not removed" };
  }
  const expected = path.join(rootDir, ".hardkas", `${lock.name}.lock`);
  if (path.resolve(lock.path) !== path.resolve(expected) || !plainChildPath(path.join(rootDir, ".hardkas"), `${lock.name}.lock`)) {
    return { removed: false, reason: "not a lock file of .hardkas" };
  }
  let text: string;
  try {
    if (!fs.lstatSync(expected).isFile()) return { removed: false, reason: "not a plain file" };
    text = fs.readFileSync(expected, "utf-8");
  } catch {
    return { removed: false, reason: "Lock not found" };
  }
  const now = judgeLockText(text, "hardkas");
  if (now.state !== "stale" || now.pid !== lock.pid) {
    return { removed: false, reason: now.state === "held" ? `Process (PID: ${now.pid}) is still alive` : `the lock is ${now.state} now` };
  }
  fs.unlinkSync(expected);
  return { removed: true };
}
