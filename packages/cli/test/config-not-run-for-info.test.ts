import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { cliDist, childEnv } from "./first-contact-helpers.js";

vi.setConfig({ testTimeout: 240_000 });

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT 2026-12-02 MA-03 (earlier SEC-02) · the CLI ran the nearest `hardkas.config.*` at or above the
// current directory on every invocation, before parsing its arguments, and swallowed its errors: run from a subfolder,
// a parent's config ran for `--version` and `tx sign --help` and saw every environment variable. Now help, the version
// and `security audit` never run it; a config found above the starting directory is named on stderr (human mode); a
// config that fails to load is reported; and the walk ends at a repository root. Real processes on the built CLI; the
// config below only records the argv it ran for.
// -----------------------------------------------------------------------------

const made: string[] = [];
const tmp = (label: string) => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `hk-cfg-info-${label}-`)));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const PROBE_CONFIG =
  'import fs from "node:fs";\n' +
  // hardkas-append-allow: the text of the probe config a test writes into a temporary project (it logs the argv it ran for)
  'if (process.env.HK_CONFIG_PROBE) fs.appendFileSync(process.env.HK_CONFIG_PROBE, JSON.stringify(process.argv.slice(2)) + "\\n");\n' +
  "export default {};\n";

function project(source = PROBE_CONFIG) {
  const ws = tmp("ws");
  fs.writeFileSync(path.join(ws, "hardkas.config.mjs"), source);
  const sub = path.join(ws, "sub");
  fs.mkdirSync(sub);
  return { ws, sub, config: path.join(ws, "hardkas.config.mjs"), log: path.join(tmp("log"), "ran.log") };
}
const run = (args: string[], cwd: string, log: string) => {
  const r = spawnSync(process.execPath, [cliDist, ...args], { cwd, env: childEnv({ HK_CONFIG_PROBE: log }), encoding: "utf8", timeout: 120_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};
const ranFor = (log: string): string[][] =>
  fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

describe("MA-03 · the CLI runs the project config only for commands that use it", () => {
  it("CN-1 --version, --help, a subcommand's --help, the help command and security audit never run it", () => {
    const p = project();
    for (const args of [["--version"], ["--help"], ["tx", "sign", "--help"], ["help", "tx"], ["security", "audit", "--json"]]) {
      const r = run(args, p.sub, p.log);
      if (args[0] !== "security") expect(r.status, args.join(" ")).toBe(0);
      expect(ranFor(p.log), args.join(" ")).toEqual([]);
    }
  });

  it("CN-2 a real command still runs it, and a config found above the starting directory is named (human mode only)", () => {
    const p = project();
    const human = run(["lock", "list"], p.sub, p.log);
    expect(human.status).toBe(0);
    expect(human.stderr).toContain(`Using HardKAS config ${p.config} (found above ${p.sub})`);
    const json = run(["lock", "list", "--json"], p.sub, p.log);
    expect(json.status).toBe(0);
    expect(json.stderr).not.toContain("Using HardKAS config");
    // from the project's own directory nothing is named
    expect(run(["lock", "list"], p.ws, p.log).stderr).not.toContain("Using HardKAS config");
    // `task` help lists the config's tasks, so it still loads it
    run(["task", "--help"], p.ws, p.log);
    expect(ranFor(p.log)).toEqual([["lock", "list"], ["lock", "list", "--json"], ["lock", "list"], ["task", "--help"]]);
  });

  it("CN-3 a config that fails to load is reported, not swallowed", () => {
    const p = project("export default {\n");
    const r = run(["lock", "list"], p.ws, p.log);
    expect(r.stderr).toContain("Warning: the HardKAS config was not loaded: Failed to load HardKAS config at");
  });

  it("CN-4 a repository root ends the walk: a config above it is neither run nor named", () => {
    const p = project();
    const repo = path.join(p.ws, "repo");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    const r = run(["lock", "list"], repo, p.log);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain("Using HardKAS config");
    expect(ranFor(p.log)).toEqual([]);
  });
});
