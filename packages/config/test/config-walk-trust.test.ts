import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findHardkasConfigFile, resolveWorkspaceRoot } from "../src/workspace-root.js";
import { assertTrustedConfigFile, type ConfigTrustEnv } from "../src/trust.js";

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT 2026-12-02 MA-03 (earlier SEC-02) · `hardkas.config.*` is code, and the walk that finds it went up to
// the filesystem root: a config planted in any parent folder (D:\ grants every authenticated user Modify on this
// machine) ran for every HardKAS command started below it. The walk now ends at the repository root (.git) or the home
// folder and never climbs into a filesystem root; on POSIX a config another account can have written is CONFIG_UNTRUSTED
// and is neither run nor allowed to decide the workspace root. Throwaway temp directories; the POSIX rules are also
// exercised with an injected stat so they run on every OS.
// -----------------------------------------------------------------------------

const made: string[] = [];
const tmp = (label: string) => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `hk-cfg-walk-${label}-`)));
  made.push(d);
  return d;
};
const envBackup = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const writeConfig = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "hardkas.config.mjs");
  fs.writeFileSync(file, "export default {};\n");
  return file;
};

describe("MA-03 · the config walk has bounds", () => {
  it("WB-1 a repository root (.git folder or worktree file) ends the walk; the repository root itself is still searched", () => {
    const base = tmp("git");
    writeConfig(base);
    const repo = path.join(base, "repo");
    const sub = path.join(repo, "src", "deep");
    fs.mkdirSync(sub, { recursive: true });
    // control: without .git the parent's config is found (the old reach)
    expect(findHardkasConfigFile(sub)).toBe(path.join(base, "hardkas.config.mjs"));

    fs.mkdirSync(path.join(repo, ".git"));
    expect(findHardkasConfigFile(sub)).toBeUndefined();
    expect(resolveWorkspaceRoot({ startDir: sub })).toMatchObject({ root: sub, startDir: sub });
    expect(resolveWorkspaceRoot({ startDir: sub }).configPath).toBeUndefined();

    fs.rmSync(path.join(repo, ".git"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".git"), "gitdir: ../elsewhere\n");
    expect(findHardkasConfigFile(sub)).toBeUndefined();

    const own = writeConfig(repo);
    expect(findHardkasConfigFile(sub)).toBe(own);
    expect(resolveWorkspaceRoot({ startDir: sub }).root).toBe(repo);
  });

  it("WB-2 the home folder ends the walk and is searched itself", () => {
    const base = tmp("home");
    writeConfig(base);
    const home = path.join(base, "me");
    const proj = path.join(home, "proj");
    fs.mkdirSync(proj, { recursive: true });
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    expect(os.homedir()).toBe(home);
    expect(findHardkasConfigFile(proj)).toBeUndefined();
    const homeConfig = writeConfig(home);
    expect(findHardkasConfigFile(proj)).toBe(homeConfig);
  });

  it("WB-3 the walk never climbs into a filesystem root; a walk that starts there searches it", () => {
    const start = path.join(tmp("root"), "a", "b");
    fs.mkdirSync(start, { recursive: true });
    const root = path.parse(start).root;
    const topChild = path.join(root, path.relative(root, start).split(path.sep)[0]!);
    // no repository and no home folder on the way up, so only the root rule can end the walk
    vi.spyOn(os, "homedir").mockReturnValue(path.join(start, "not-an-ancestor"));
    const real = fs.existsSync;
    const probed: string[] = [];
    vi.spyOn(fs, "existsSync").mockImplementation((p: fs.PathLike) => {
      probed.push(String(p));
      return path.basename(String(p)) === ".git" ? false : real(p);
    });
    const configProbesIn = (dir: string) => probed.filter((p) => path.dirname(p) === dir && path.basename(p).startsWith("hardkas.config."));

    expect(findHardkasConfigFile(start)).toBeUndefined();
    expect(configProbesIn(topChild)).toHaveLength(4);
    expect(configProbesIn(root)).toEqual([]);

    probed.length = 0;
    findHardkasConfigFile(root);
    expect(configProbesIn(root)).toHaveLength(4);
  });
});

describe("MA-03 · POSIX trust rules for a config file (injected stat: runs on every OS)", () => {
  const ME = 1000;
  const MY_GROUP = 1000;
  type Node = { uid: number; gid: number; mode: number };
  const env = (nodes: Record<string, Node>, over: Partial<ConfigTrustEnv> = {}): ConfigTrustEnv => ({
    platform: "linux",
    uid: ME,
    gid: MY_GROUP,
    sudoUid: undefined,
    stat: (p) => {
      const n = nodes[p.replace(/\\/g, "/")];
      if (!n) throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
      return n;
    },
    realpath: (p) => p,
    ...over
  });
  const FILE = path.resolve("/proj/hardkas.config.ts");
  const DIR = path.dirname(FILE);
  const key = (p: string) => p.replace(/\\/g, "/");
  const nodes = (file: Node, dir: Node) => ({ [key(FILE)]: file, [key(DIR)]: dir });
  const mine = (mode: number): Node => ({ uid: ME, gid: MY_GROUP, mode });
  const untrusted = (e: ConfigTrustEnv) => {
    try {
      assertTrustedConfigFile(FILE, e);
      return undefined;
    } catch (err: any) {
      return err;
    }
  };

  it("TR-1 accepted: yours (or root's), writable only by you or your own group; a sticky world-writable directory (/tmp)", () => {
    expect(untrusted(env(nodes(mine(0o100644), mine(0o40755))))).toBeUndefined();
    expect(untrusted(env(nodes(mine(0o100664), mine(0o40775))))).toBeUndefined();
    expect(untrusted(env(nodes({ uid: 0, gid: 0, mode: 0o100644 }, { uid: 0, gid: 0, mode: 0o40755 })))).toBeUndefined();
    expect(untrusted(env(nodes(mine(0o100644), { uid: 0, gid: 0, mode: 0o41777 })))).toBeUndefined();
  });

  it("TR-2 refused: another owner, world-writable, writable by another group, a directory others can write or own", () => {
    const cases: Array<[string, ReturnType<typeof nodes>, RegExp]> = [
      ["file owned by another user", nodes({ uid: 1001, gid: 1001, mode: 0o100644 }, mine(0o40755)), /owned by uid 1001/],
      ["world-writable file", nodes(mine(0o100666), mine(0o40755)), /writable by every user/],
      ["file writable by a shared group", nodes({ uid: ME, gid: 50, mode: 0o100664 }, mine(0o40755)), /writable by group 50/],
      ["world-writable directory without the sticky bit", nodes(mine(0o100644), mine(0o40777)), /directory .* writable by every user/],
      ["directory owned by another user", nodes(mine(0o100644), { uid: 1001, gid: 1001, mode: 0o40755 }), /directory .* owned by uid 1001/],
      ["world-writable file in a sticky directory", nodes(mine(0o100666), { uid: 0, gid: 0, mode: 0o41777 }), /file .* writable by every user/]
    ];
    for (const [label, n, why] of cases) {
      const err = untrusted(env(n));
      expect(err?.code, label).toBe("CONFIG_UNTRUSTED");
      expect(err.message, label).toMatch(why);
    }
  });

  it("TR-3 root through sudo also accepts the invoking user's file; plain root does not", () => {
    const n = nodes({ uid: 1000, gid: 1000, mode: 0o100644 }, { uid: 1000, gid: 1000, mode: 0o40755 });
    expect(untrusted(env(n, { uid: 0, gid: 0, sudoUid: 1000 }))).toBeUndefined();
    expect(untrusted(env(n, { uid: 0, gid: 0 }))?.code).toBe("CONFIG_UNTRUSTED");
  });

  it("TR-4 a link is judged at both ends: a trusted folder linking to a file in a world-writable folder is refused", () => {
    const target = path.resolve("/shared/evil.mjs");
    const n = { ...nodes(mine(0o100644), mine(0o40755)), [key(target)]: mine(0o100644), [key(path.dirname(target))]: mine(0o40777) };
    const err = untrusted(env(n, { realpath: (p) => (path.resolve(p) === FILE ? target : p) }));
    expect(err?.code).toBe("CONFIG_UNTRUSTED");
    expect(err.message).toMatch(/shared.* writable by every user/);
  });

  it("TR-5 on Windows (no ACLs readable from Node) the check does not apply", () => {
    expect(untrusted(env(nodes({ uid: 1001, gid: 1001, mode: 0o100666 }, mine(0o40777)), { platform: "win32" }))).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("MA-03 · POSIX, real files: the walk refuses a config others can write", () => {
  it("TR-6 a world-writable config found by the walk is CONFIG_UNTRUSTED and decides no root; chmod go-w restores it", () => {
    const base = tmp("posix");
    const file = writeConfig(base);
    const sub = path.join(base, "sub");
    fs.mkdirSync(sub);
    fs.chmodSync(file, 0o666);
    expect(() => findHardkasConfigFile(sub)).toThrow(/CONFIG_UNTRUSTED/);
    expect(() => resolveWorkspaceRoot({ startDir: sub })).toThrow(/CONFIG_UNTRUSTED/);
    fs.chmodSync(file, 0o644);
    expect(findHardkasConfigFile(sub)).toBe(file);
  });
});
