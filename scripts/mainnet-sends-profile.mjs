// MAINNET SENDS VALIDATION PROFILE (2026-12-13): the pieces shared by vitest.mainnet-sends.config.ts and
// scripts/mainnet-sends-validation.mjs.
//
// HardKAS 1.0.2 reads mainnet and signs and sends nothing there: MAINNET_WALLET_SIGNING_ENABLED and
// MAINNET_BROADCAST_ENABLED are `false` in @hardkas/core (packages/core/src/mainnet-policy.ts) and in the SDK's browser
// copy (packages/sdk/src/wallets/networks.ts). The code behind them (the one door, the wallet route, their checks) is
// kept, and its tests run here only, with both switches `true` inside the test run:
//   - sources: a Vite transform turns the three literals to `true` while vitest loads those two files;
//   - built packages (the suites that spawn the built CLI or import a dist/): the validation script rewrites the same
//     literals in the built chunks of @hardkas/core and @hardkas/sdk for the run, and puts the original bytes back after.
// Nothing here is published, read by a package, or reachable through a flag, an option, an environment variable or a
// configuration: a package built from the repository has the literals as written (`false`), and the release tarballs are
// checked to refuse a mainnet signature and send (scripts/check-packaging-smoke.mjs).
import fs from "node:fs";
import path from "node:path";

/** The source files that hold the switches, and the switches each one holds. */
export const SWITCH_SOURCES = Object.freeze([
  { file: "packages/core/src/mainnet-policy.ts", names: ["MAINNET_WALLET_SIGNING_ENABLED", "MAINNET_BROADCAST_ENABLED"] },
  { file: "packages/sdk/src/wallets/networks.ts", names: ["MAINNET_WALLET_SIGNING_ENABLED"] }
]);

/** The built packages whose chunks hold the same switches (tsup output), and how many definitions each must have. */
export const SWITCH_DISTS = Object.freeze([
  { dir: "packages/core/dist", names: ["MAINNET_WALLET_SIGNING_ENABLED", "MAINNET_BROADCAST_ENABLED"] },
  { dir: "packages/sdk/dist", names: ["MAINNET_WALLET_SIGNING_ENABLED"] }
]);

/** A test file belongs to this profile when it gates tests on the switches this way (and only this way). */
export const GATE_PATTERN = /\.(?:runIf|skipIf)\(\s*!?\s*MAINNET_TRANSACTIONS_ENABLED\b/;

const posix = (p) => p.split(path.sep).join("/");

/**
 * The source with the switches of `relFile` turned on, or `undefined` when `relFile` holds none. Throws when a switch is
 * not written exactly once as `export const NAME = false as const;` (a profile that silently ran with them off, or
 * turned on something else, would prove nothing).
 */
export function sendsOnSource(code, relFile) {
  const entry = SWITCH_SOURCES.find((s) => s.file === posix(relFile));
  if (!entry) return undefined;
  let out = code;
  for (const name of entry.names) {
    const off = `export const ${name} = false as const;`;
    const count = out.split(off).length - 1;
    if (count !== 1) {
      throw new Error(`mainnet sends profile: expected '${off}' exactly once in ${entry.file}, found ${count}. The profile turns on only this literal.`);
    }
    out = out.replace(off, `export const ${name} = true as const;`);
  }
  return out;
}

/** Test files (repository-relative, posix) that gate tests on MAINNET_TRANSACTIONS_ENABLED. */
export function gatedTestFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".test.ts") && GATE_PATTERN.test(fs.readFileSync(full, "utf8"))) found.push(posix(path.relative(root, full)));
    }
  };
  for (const top of ["packages", "examples"]) {
    const base = path.join(root, top);
    if (!fs.existsSync(base)) continue;
    for (const pkg of fs.readdirSync(base, { withFileTypes: true })) {
      const testDir = path.join(base, pkg.name, "test");
      if (pkg.isDirectory() && fs.existsSync(testDir)) walk(testDir);
    }
  }
  return found.sort();
}

const definitionRe = (name) => new RegExp(`\\b(?:var|let|const)\\s+${name}\\d*\\s*=\\s*(true|false)\\s*;`, "g");

/**
 * The built chunks that define the switches: `{ file, text, defs: { NAME: ["true"|"false", ...] } }` per chunk that holds
 * at least one. Source maps and type declarations are not code and are skipped.
 */
export function distSwitchChunks(root) {
  const chunks = [];
  for (const { dir, names } of SWITCH_DISTS) {
    const abs = path.join(root, dir);
    if (!fs.existsSync(abs)) throw new Error(`mainnet sends profile: ${dir} does not exist; build the packages first (pnpm build).`);
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(?:c|m)?js$/.test(entry.name)) {
          const text = fs.readFileSync(full, "utf8");
          const defs = {};
          for (const name of names) {
            const values = [...text.matchAll(definitionRe(name))].map((m) => m[1]);
            if (values.length > 0) defs[name] = values;
          }
          if (Object.keys(defs).length > 0) chunks.push({ file: posix(path.relative(root, full)), dir, text, defs });
        }
      }
    };
    walk(abs);
  }
  return chunks;
}

/**
 * The state of the built switches: "off" when every expected definition exists once and is `false`, "on" when every one
 * is `true`, and an Error (thrown) for anything else (missing, duplicated, mixed).
 */
export function distSwitchState(root) {
  const chunks = distSwitchChunks(root);
  const values = [];
  for (const { dir, names } of SWITCH_DISTS) {
    for (const name of names) {
      const found = chunks.filter((c) => c.dir === dir && c.defs[name]).flatMap((c) => c.defs[name]);
      if (found.length !== 1) throw new Error(`mainnet sends profile: expected one definition of ${name} in ${dir}, found ${found.length}.`);
      values.push(found[0]);
    }
  }
  if (values.every((v) => v === "false")) return "off";
  if (values.every((v) => v === "true")) return "on";
  throw new Error(`mainnet sends profile: the built switches are mixed (${values.join(", ")}).`);
}

/** The text of a built chunk with its switch definitions turned on (only the expected names, `false` → `true`). */
export function sendsOnChunk(text, names) {
  let out = text;
  for (const name of names) out = out.replace(definitionRe(name), (m) => m.replace(/=\s*false/, "= true"));
  return out;
}
