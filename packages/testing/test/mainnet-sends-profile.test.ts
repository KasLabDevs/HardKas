import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import canonical from "../../../vitest.config.js";
import sendsProfile from "../../../vitest.mainnet-sends.config.js";
import { GATE_PATTERN, SWITCH_SOURCES, gatedTestFiles, sendsOnChunk, sendsOnSource } from "../../../scripts/mainnet-sends-profile.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ROOT_GUARD = "./scripts/vitest-root-hygiene.global-setup.ts";
const pluginNames = (config: { plugins?: unknown }) => ((config.plugins as Array<{ name?: string }> | undefined) ?? []).map((p) => p?.name);

// 2026-12-13 · HardKAS 1.0.2 reads mainnet and signs and sends nothing there. The tests of the sends' code run in an internal
// validation profile only (vitest.mainnet-sends.config.ts through scripts/mainnet-sends-validation.mjs). What these tests
// hold: the release's sources say off; the profile turns on exactly the three literals, in those two files, and nothing
// else; the canonical gate has no part of it; and every file the profile runs gates tests on the switches.
describe("the internal validation profile of the mainnet sends", () => {
  it("the sources of the release have mainnet signing and sending off and mainnet reads on", () => {
    const core = fs.readFileSync(path.join(ROOT, "packages/core/src/mainnet-policy.ts"), "utf8");
    expect(core).toContain("export const MAINNET_CONNECTIONS_ENABLED = true as const;");
    expect(core).toContain("export const MAINNET_WALLET_SIGNING_ENABLED = false as const;");
    expect(core).toContain("export const MAINNET_BROADCAST_ENABLED = false as const;");
    const browser = fs.readFileSync(path.join(ROOT, "packages/sdk/src/wallets/networks.ts"), "utf8");
    expect(browser).toContain("export const MAINNET_WALLET_SIGNING_ENABLED = false as const;");
  });

  it("turns on the three literals in the two files and nothing else, and refuses a file where a literal is not written as expected", () => {
    for (const { file, names } of SWITCH_SOURCES) {
      const source = fs.readFileSync(path.join(ROOT, file), "utf8");
      const on = sendsOnSource(source, file)!;
      for (const name of names) {
        expect(on).toContain(`export const ${name} = true as const;`);
        expect(on).not.toContain(`export const ${name} = false as const;`);
      }
      // only those lines change
      const before = source.split(/\r?\n/);
      const changed = on.split(/\r?\n/).filter((line, i) => line !== before[i]);
      expect(changed).toHaveLength(names.length);
      expect(changed.every((line) => /^export const MAINNET_(WALLET_SIGNING|BROADCAST)_ENABLED = true as const;$/.test(line))).toBe(true);
    }
    // the connections switch and the permanent bans are never touched
    const core = sendsOnSource(fs.readFileSync(path.join(ROOT, "packages/core/src/mainnet-policy.ts"), "utf8"), "packages/core/src/mainnet-policy.ts")!;
    expect(core).toContain("export const MAINNET_OWN_KEY_SIGNING_ENABLED = false as const;");
    expect(core).toContain("export const MAINNET_NODE_MANAGEMENT_ENABLED = false as const;");
    // any other file is left alone, and a literal that is not there exactly once stops the run
    expect(sendsOnSource("export const MAINNET_BROADCAST_ENABLED = false as const;", "packages/cli/src/index.ts")).toBeUndefined();
    expect(() => sendsOnSource("export const MAINNET_BROADCAST_ENABLED = true as const;", "packages/core/src/mainnet-policy.ts")).toThrow(/exactly once/);
  });

  it("turns on the built definitions of those switches only", () => {
    const chunk = "var MAINNET_CONNECTIONS_ENABLED = true;\nvar MAINNET_WALLET_SIGNING_ENABLED = false;\nvar MAINNET_BROADCAST_ENABLED2 = false;\nvar MAINNET_OWN_KEY_SIGNING_ENABLED = false;\n";
    const on = sendsOnChunk(chunk, ["MAINNET_WALLET_SIGNING_ENABLED", "MAINNET_BROADCAST_ENABLED"]);
    expect(on).toBe("var MAINNET_CONNECTIONS_ENABLED = true;\nvar MAINNET_WALLET_SIGNING_ENABLED = true;\nvar MAINNET_BROADCAST_ENABLED2 = true;\nvar MAINNET_OWN_KEY_SIGNING_ENABLED = false;\n");
  });

  it("is not part of the canonical gate: no transform there, and its files are the ones that gate tests on the switches", () => {
    expect(pluginNames(canonical)).not.toContain("hardkas:mainnet-sends-validation");
    expect(pluginNames(sendsProfile)).toContain("hardkas:mainnet-sends-validation");
    const include = sendsProfile.test?.include ?? [];
    expect(include.length).toBeGreaterThan(0);
    expect(include).toEqual(gatedTestFiles(ROOT));
    for (const file of include) expect(GATE_PATTERN.test(fs.readFileSync(path.join(ROOT, file), "utf8")), file).toBe(true);
    // the canonical gate runs those files too (their other tests, and the gated ones skipped)
    expect(include.every((f) => f.startsWith("packages/") || f.startsWith("examples/"))).toBe(true);
    expect(sendsProfile.test?.globalSetup).toEqual([ROOT_GUARD, "./scripts/mainnet-sends.global-setup.ts"]);
    expect((sendsProfile.test as { coverage?: { enabled?: boolean } }).coverage?.enabled).toBe(false);
  });
});
