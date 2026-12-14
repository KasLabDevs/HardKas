import { describe, it, expect } from "vitest";
import type { Command } from "commander";
import { buildHardkasProgram } from "../src/program.js";

// MATURITY-LABELS-EVIDENCE (2026-12-04). The --help labels of the SilverScript, KCC-20, HD wallet and consolidation
// commands say what their evidence supports (docs/status/versioning.md is the contract; the Testnet-10 runs are in
// docs/community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md, rows 39 to 49):
//   stable   compile and verify (the managed silverc), deploy and spend as transaction v0 (the corpus' P2SH baseline);
//   preview  everything on the SDK's v1 engine (covenants, engine, drafts, KCC-20), `silver test --on-node`, HD wallets and
//            `accounts consolidate`: proven on a simnet node, exercised on Testnet-10 in dated runs, not release checks;
//   experimental  the SilverScript runner (`silver test` without --on-node), whose verdicts are never a node's.
// A label is a promise about change (stable changes only with a major version): when one moves, move this pin with the
// evidence that justifies it.

const program = buildHardkasProgram({ forDocs: true });
const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");

function command(path: string): Command {
  let cur: Command = program;
  for (const name of path.split(" ")) {
    const next = cur.commands.find((c) => c.name() === name);
    if (!next) throw new Error(`command not found: ${path}`);
    cur = next;
  }
  return cur;
}

const text = (path: string) => command(path).description().replace(ANSI, "");
const leaves = (c: Command, prefix: string): Array<[string, Command]> =>
  c.commands.length === 0 ? [[prefix, c]] : c.commands.flatMap((s) => leaves(s, `${prefix} ${s.name()}`));

describe("maturity labels follow the evidence", () => {
  it("ML-1: silver compile and verify are stable", () => {
    for (const path of ["silver compile", "silver verify"]) expect(text(path), path).toMatch(/ stable$/);
  });

  it("ML-2: silver deploy and spend are stable as transaction v0 and preview on the v1 engine", () => {
    for (const path of ["silver deploy", "silver spend"]) {
      expect(text(path), path).toMatch(/As transaction v0, the default: stable; with --tx-version 1, the SDK's v1 engine: preview$/);
    }
  });

  it("ML-3: silver test names both levels: the runner experimental, --on-node preview", () => {
    const t = text("silver test");
    expect(t).toMatch(/On the SilverScript runner \(cli-debugger\), the default: experimental /);
    expect(t).toMatch(/With --on-node, on a Kaspa node: preview, proven on simnet and exercised on Testnet-10/);
    expect(t).not.toMatch(/\bstable\b/);
  });

  it("ML-4: every command on the v1 engine is preview: covenant, engine and draft, group and subcommands", () => {
    // `draft` is a group inside `engine`: `hardkas silver engine draft <step>`
    for (const group of ["silver covenant", "silver engine", "silver engine draft"]) {
      expect(text(group), group).toMatch(/ preview$/);
      const all = leaves(command(group), group);
      expect(all.length, group).toBeGreaterThan(0);
      for (const [path] of all) expect(text(path), path).toMatch(/ preview$/);
    }
    expect(leaves(command("silver covenant"), "silver covenant").map(([p]) => p).sort()).toEqual([
      "silver covenant advance",
      "silver covenant genesis",
      "silver covenant inspect",
      "silver covenant start",
      "silver covenant transition"
    ]);
    expect(leaves(command("silver engine"), "silver engine").map(([p]) => p).sort()).toEqual([
      "silver engine draft combine",
      "silver engine draft finalize",
      "silver engine draft prepare",
      "silver engine draft sign",
      "silver engine plan",
      "silver engine sign"
    ]);
  });

  it("ML-5: kcc and kcc20 are preview (they were experimental)", () => {
    expect(text("kcc")).toMatch(/ preview$/);
    expect(text("kcc20")).toMatch(/through the SDK's v1 engine preview\. Not KRC-20$/);
    for (const path of ["kcc", "kcc20"]) expect(text(path), path).not.toMatch(/experimental/);
  });

  it("ML-6: wallet hd and each of its commands are preview (they were experimental)", () => {
    expect(text("wallet hd")).toMatch(/ preview$/);
    const all = leaves(command("wallet hd"), "wallet hd");
    expect(all.length).toBeGreaterThan(0);
    for (const [path] of all) expect(text(path), path).toMatch(/ preview$/);
  });

  it("ML-7: accounts consolidate is preview (it was alpha), and says its dry run only estimates", () => {
    const t = text("accounts consolidate");
    expect(t).toMatch(/without --execute it only estimates the batches preview$/);
    expect(t).not.toMatch(/\balpha\b/);
  });
});
