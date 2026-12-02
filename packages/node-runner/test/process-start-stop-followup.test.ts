import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { startKaspaNode, stopKaspaNode } from "../src/orchestrator/process";
import { readProcessIdentity } from "../src/orchestrator/process-identity";

vi.setConfig({ testTimeout: 60_000 });

// FOLLOWUP-CHECK 2026-12-02 (4h) · the native kaspad helpers (exported, called by no HardKAS command):
//  - startKaspaNode never closed its log FileHandle (one leaked per start) and threw from the child's `error` listener:
//    an uncaught exception in the caller's process instead of a rejected start;
//  - stopKaspaNode sent SIGTERM to whatever PID the pid file held — a reused PID is another process, and on Windows the
//    kill is immediate — and deleted the pid file either way.
// No kaspad runs here: a plain Node process stands in for "the process that was started", and the kill is a spy
// wherever the process must NOT be stopped.

let tmp = "";
const children: ChildProcess[] = [];
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hk-native-kaspad-proc-"));
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
/** A data directory with the pid file (and, when given, the recorded identity) of `pid`. */
function nodeDir(pid: number, recorded?: unknown) {
  const dataDir = path.join(tmp, `node-${++n}`);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "kaspad.pid"), String(pid));
  if (recorded !== undefined) fs.writeFileSync(path.join(dataDir, "hardkas-node.json"), JSON.stringify({ network: "simnet", processIdentity: recorded }));
  return { config: { network: "simnet" as const, dataDir, rpcListen: "127.0.0.1:1" }, pidFile: path.join(dataDir, "kaspad.pid") };
}
/** A live process of our own, standing in for the started kaspad. */
function liveProcess(): ChildProcess {
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(c);
  return c;
}
const exited = (c: ChildProcess, ms: number) =>
  new Promise<boolean>((resolve) => {
    if (c.exitCode !== null || c.signalCode !== null) return resolve(true);
    const t = setTimeout(() => resolve(false), ms);
    c.once("exit", () => {
      clearTimeout(t);
      resolve(true);
    });
  });

describe("FOLLOWUP-CHECK 2026-12-02 (4h) · startKaspaNode", () => {
  it("PS-1: a kaspad that cannot be spawned rejects the start (KASPAD_START_FAILED); no pid file; the log handle is closed", async () => {
    const handles: Array<{ closed: boolean }> = [];
    const realOpen = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation((async (...args: any[]) => {
      const h: any = await (realOpen as any)(...args);
      const entry = { closed: false };
      handles.push(entry);
      const close = h.close.bind(h);
      h.close = async () => {
        entry.closed = true;
        return close();
      };
      return h;
    }) as any);
    const dataDir = path.join(tmp, "start-enoent");
    // the spawn error itself rejects the start (its cause is the ENOENT): it reached the listener. A listener attached
    // too late leaves the error uncaught (vitest reports it) and the start fails only on the missing pid, with no cause.
    await expect(
      startKaspaNode({ network: "simnet", dataDir, rpcListen: "127.0.0.1:1", binaryPath: path.join(tmp, "no-such-kaspad") } as any)
    ).rejects.toMatchObject({ code: "KASPAD_START_FAILED", cause: { code: "ENOENT" } });
    expect(handles).toHaveLength(1);
    expect(handles[0]!.closed, "the parent's log handle").toBe(true);
    expect(fs.existsSync(path.join(dataDir, "kaspad.pid"))).toBe(false);
  });
});

describe("FOLLOWUP-CHECK 2026-12-02 (4h) · stopKaspaNode stops only the process that was started", () => {
  it("PS-2: the recorded process (same creation instant and executable) is stopped; the pid file goes", async () => {
    const c = liveProcess();
    const identity = await readProcessIdentity(c.pid!);
    expect(identity, "the OS identity of a live process").toBeDefined();
    const { config, pidFile } = nodeDir(c.pid!, identity);
    await stopKaspaNode(config);
    expect(await exited(c, 10_000)).toBe(true);
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("PS-3: a PID whose identity is not the recorded one (reused) is NOT stopped; the stale pid file goes", async () => {
    const c = liveProcess();
    const identity = await readProcessIdentity(c.pid!);
    const { config, pidFile } = nodeDir(c.pid!, { ...identity, startTime: "another-instant" });
    const kill = vi.fn();
    await stopKaspaNode(config, { kill });
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
    expect(c.exitCode).toBeNull();
  });

  it("PS-4: a pid file without a recorded identity whose PID runs another executable (not kaspad) is NOT stopped", async () => {
    const c = liveProcess();
    const { config, pidFile } = nodeDir(c.pid!);
    const kill = vi.fn();
    await stopKaspaNode(config, { kill });
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("PS-5: a live PID whose identity cannot be read is refused (NODE_PROCESS_UNVERIFIED); nothing stopped, the pid file kept", async () => {
    const c = liveProcess();
    const { config, pidFile } = nodeDir(c.pid!, { pid: c.pid, startTime: "x", executable: "y" });
    const kill = vi.fn();
    await expect(stopKaspaNode(config, { kill, readIdentity: async () => undefined })).rejects.toMatchObject({ code: "NODE_PROCESS_UNVERIFIED" });
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(true);
  });

  it("PS-6: a PID that is gone leaves nothing to stop; the stale pid file goes", async () => {
    const { config, pidFile } = nodeDir(999999);
    const kill = vi.fn();
    await stopKaspaNode(config, { kill, readIdentity: async () => undefined });
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
  });
});
