import { describe, it, expect } from "vitest";
import { isInfoOnlyInvocation } from "../src/info-invocation.js";

// -----------------------------------------------------------------------------
// MAINNET-PATH-AUDIT 2026-12-02 MA-03 · `hardkas --version` and `hardkas tx sign --help` ran the project's config (its
// code saw every environment variable). Help, the version and `security audit` no longer load it; `task` help still does
// (it lists the config's tasks). The decision is made on the raw argv, before commander parses it.
// -----------------------------------------------------------------------------

const argv = (...args: string[]) => ["node", "hardkas", ...args];

describe("MA-03 · which invocations never load the config", () => {
  it("IO-1 help, version, the help command, no arguments, security audit: info only", () => {
    for (const args of [
      [],
      ["--version"],
      ["-V"],
      ["--help"],
      ["-h"],
      ["tx", "sign", "--help"],
      ["tx", "sign", "plan.json", "-h"],
      ["help"],
      ["help", "tx", "sign"],
      ["--workspace", "proj", "--help"],
      ["--workspace=proj", "--version"],
      ["security", "audit"],
      ["security", "audit", "--json"],
      ["--workspace", "proj", "security", "audit"]
    ]) {
      expect(isInfoOnlyInvocation(argv(...args)), JSON.stringify(args)).toBe(true);
    }
  });

  it("IO-2 real commands, task help, and flags after `--` load it", () => {
    for (const args of [
      ["status"],
      ["tx", "sign", "plan.json"],
      ["lock", "list", "--json"],
      ["--workspace", "help"],
      ["--workspace", "security", "status"],
      ["task", "--help"],
      ["task", "deploy", "--help"],
      ["help", "task"],
      ["run", "script.ts", "--", "--help"],
      ["security"]
    ]) {
      expect(isInfoOnlyInvocation(argv(...args)), JSON.stringify(args)).toBe(false);
    }
  });
});
