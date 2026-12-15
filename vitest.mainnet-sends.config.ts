import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hardkasWorkspaceSources } from "./vitest.workspace-resolver.js";
import { gatedTestFiles, sendsOnSource } from "./scripts/mainnet-sends-profile.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * INTERNAL VALIDATION PROFILE of the mainnet sends (2026-12-13). Never the release gate, never a package.
 *
 * HardKAS 1.0.2 reads mainnet and signs and sends nothing there (MAINNET_WALLET_SIGNING_ENABLED and
 * MAINNET_BROADCAST_ENABLED are `false`). The code behind those switches is kept, and its suites run here, with the
 * switches loaded as `true` while vitest reads `packages/core/src/mainnet-policy.ts` and
 * `packages/sdk/src/wallets/networks.ts` (scripts/mainnet-sends-profile.mjs). Only the test files that gate tests on
 * MAINNET_TRANSACTIONS_ENABLED run, whole: the canonical gate (vitest.config.ts) skips their gated tests, which run
 * here, and runs the rest of them too.
 *
 * Run it through `node scripts/mainnet-sends-validation.mjs`, never directly: that script also turns the switches on
 * in the built chunks of @hardkas/core and @hardkas/sdk (the suites that spawn the built CLI need them), runs this
 * configuration under the hermetic gate (no network but loopback; the nodes are the suites' own loopback stand-ins),
 * puts the built chunks back and checks they are back. The global setup refuses a run whose built chunks are off.
 */
export default defineConfig({
  plugins: [
    hardkasWorkspaceSources(),
    {
      name: "hardkas:mainnet-sends-validation",
      enforce: "pre",
      transform(code: string, id: string) {
        const file = id.split("?")[0];
        if (!file) return null;
        const rel = path.relative(ROOT, file).split(path.sep).join("/");
        const on = sendsOnSource(code, rel);
        return on === undefined ? null : { code: on, map: null };
      }
    }
  ],
  test: {
    fileParallelism: false,
    teardownTimeout: 120000,
    hookTimeout: 120000,
    globalSetup: ["./scripts/vitest-root-hygiene.global-setup.ts", "./scripts/mainnet-sends.global-setup.ts"],
    include: gatedTestFiles(ROOT),
    exclude: ["**/node_modules/**", "**/dist/**"],
    coverage: { enabled: false }
  }
});
