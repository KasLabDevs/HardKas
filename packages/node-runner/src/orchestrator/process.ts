import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { buildKaspadArgs, kaspadNetworkFlags } from "./args";
import { resolveRuntimeConfig } from "./paths";
import { getNodeStatus } from "./status";
import { readProcessIdentity, sameIdentity, type ProcessIdentity, type ProcessIdentityReader } from "./process-identity";
import type { KaspaNodeConfig, KaspaNodeHandle, KaspaNodeStatus } from "./types";

import { writeFileAtomic } from "@hardkas/core";

const START_FAILED = "Failed to start kaspad. Provide --binary /path/to/kaspad or ensure kaspad is in PATH.";

function processError(code: string, message: string, cause?: unknown): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${message}`), { code }, cause !== undefined ? { cause } : {});
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

/** The executable's name without directory, extension or case (`C:\x\kaspad.exe` → `kaspad`). */
const executableName = (p: string) => path.basename(p.replace(/\\/g, "/")).replace(/\.exe$/i, "").toLowerCase();

/** The identity startKaspaNode recorded for the process it started (FOLLOWUP-CHECK 2026-12-02, 4h), if any. */
async function recordedIdentity(configFile: string): Promise<ProcessIdentity | undefined> {
  try {
    const recorded = JSON.parse(await fs.readFile(configFile, "utf-8"))?.processIdentity;
    return recorded && typeof recorded.pid === "number" && typeof recorded.startTime === "string" && typeof recorded.executable === "string"
      ? recorded
      : undefined;
  } catch {
    return undefined;
  }
}

export async function startKaspaNode(config: KaspaNodeConfig): Promise<KaspaNodeHandle> {
  // MAINNET-PATH-AUDIT MB-01: the network is decided before anything is resolved, created or spawned. A mainnet
  // spelling is MAINNET_CONNECTION_DISABLED and an unknown name NODE_NETWORK_UNSUPPORTED (kaspad without a network flag
  // would run mainnet): no data directory, no log, no process.
  kaspadNetworkFlags(config?.network);
  const runtime = resolveRuntimeConfig(config);
  const args = buildKaspadArgs(config, runtime);
  runtime.args = args;

  const currentStatus = await getNodeStatus(config);
  if (currentStatus.running) {
    throw new Error(
      `Kaspa node is already running for network ${config.network} (PID: ${currentStatus.pid})`
    );
  }

  if (config.reset) {
    await fs.rm(runtime.dataDir, { recursive: true, force: true });
  }

  await fs.mkdir(runtime.dataDir, { recursive: true });

  // FOLLOWUP-CHECK 2026-12-02 (4h): the log handle is closed once the child has its own copy of it (it leaked, one per
  // start, closed only by the garbage collector with a warning)
  const logFile = await fs.open(runtime.logFile, "a");
  let child: ReturnType<typeof spawn>;
  let spawnFailed: Promise<never>;
  try {
    child = spawn(runtime.binaryPath, args, {
      detached: true,
      stdio: ["ignore", logFile.fd, logFile.fd]
    });
    // FOLLOWUP-CHECK 2026-12-02 (4h): a spawn error (ENOENT: no such kaspad) rejects this start. It was thrown from the
    // `error` listener: an uncaught exception in the caller's process, not a rejected promise. The listener is attached
    // here, before anything is awaited: the error is emitted on the next tick, while the log handle is being closed.
    const started = child;
    spawnFailed = new Promise<never>((_, reject) => {
      started.on("error", (err: any) =>
        reject(processError("KASPAD_START_FAILED", err?.code === "ENOENT" ? START_FAILED : `kaspad could not be started: ${err?.message ?? String(err)}`, err))
      );
    });
    spawnFailed.catch(() => {}); // a late error, after the start was decided, is not an unhandled rejection
  } finally {
    await logFile.close();
  }

  // Check if process is actually alive after a short delay
  await Promise.race([spawnFailed, new Promise((resolve) => setTimeout(resolve, 500))]);

  if (child.pid === undefined) {
    throw processError("KASPAD_START_FAILED", START_FAILED);
  }

  if (!isAlive(child.pid)) {
    throw processError("KASPAD_START_FAILED", START_FAILED);
  }

  // FOLLOWUP-CHECK 2026-12-02 (4h): who the started process is (creation instant + executable), so that stopKaspaNode
  // stops this process and never whatever later holds its PID
  const processIdentity = await readProcessIdentity(child.pid);
  await writeFileAtomic(runtime.pidFile, child.pid.toString());
  await writeFileAtomic(runtime.configFile, JSON.stringify({ ...runtime, processIdentity: processIdentity ?? null }, null, 2));

  child.unref();

  return {
    pid: child.pid,
    rpcUrl: runtime.rpcUrl,
    dataDir: runtime.dataDir,
    async stop() {
      await stopKaspaNode(config);
    },
    async status() {
      return getNodeStatus(config);
    }
  };
}

/**
 * Stops the kaspad startKaspaNode started. FOLLOWUP-CHECK 2026-12-02 (4h): it sent SIGTERM to whatever PID the pid file
 * held (a reused PID is another process; on Windows the kill is immediate) and deleted the pid file either way. Now the
 * PID is stopped only when it is still that process: the identity recorded at start (creation instant + executable)
 * matches, or — for a pid file written before identities were recorded — it runs the configured kaspad executable. A PID
 * that is gone or belongs to another process leaves nothing to stop (the stale pid file is removed); a live PID whose
 * identity cannot be read is refused (NODE_PROCESS_UNVERIFIED), the pid file kept.
 */
export async function stopKaspaNode(
  config: KaspaNodeConfig,
  deps: { readIdentity?: ProcessIdentityReader; kill?: (pid: number, signal: NodeJS.Signals) => void } = {}
): Promise<void> {
  const runtime = resolveRuntimeConfig(config);

  let pidStr: string;
  try {
    pidStr = await fs.readFile(runtime.pidFile, "utf-8");
  } catch {
    return; // No pid file, nothing to do
  }
  const pid = Number.parseInt(pidStr.trim(), 10);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    await fs.rm(runtime.pidFile, { force: true });
    return;
  }

  const now = await (deps.readIdentity ?? readProcessIdentity)(pid);
  if (!now) {
    if (isAlive(pid)) {
      throw processError(
        "NODE_PROCESS_UNVERIFIED",
        `process ${pid} of ${runtime.pidFile} is alive but its identity cannot be read, so it is not provably the kaspad started here. Nothing was stopped; the pid file is kept.`
      );
    }
    await fs.rm(runtime.pidFile, { force: true }); // gone: a stale pid file
    return;
  }

  const recorded = await recordedIdentity(runtime.configFile);
  const ours = recorded ? recorded.pid === pid && sameIdentity(recorded, now) : executableName(now.executable) === executableName(runtime.binaryPath);
  if (ours) {
    try {
      (deps.kill ?? ((p, s) => process.kill(p, s)))(pid, "SIGTERM");
    } catch {
      // Process might already be dead
    }
  }
  // not ours: the PID was reused, the kaspad started here is gone and its pid file is stale
  await fs.rm(runtime.pidFile, { force: true });
}

export async function readKaspaNodeLogs(config: KaspaNodeConfig): Promise<string> {
  const runtime = resolveRuntimeConfig(config);
  try {
    return await fs.readFile(runtime.logFile, "utf-8");
  } catch (e) {
    return "";
  }
}

export async function cleanKaspaNodeData(config: KaspaNodeConfig): Promise<void> {
  const runtime = resolveRuntimeConfig(config);
  const status = await getNodeStatus(config);

  if (status.running) {
    throw new Error(
      `Cannot clean node data while node is running. Stop it first with hardkas node stop --network ${config.network}.`
    );
  }

  await fs.rm(runtime.dataDir, { recursive: true, force: true });
}
