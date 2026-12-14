import { defineConfig } from "vitest/config";
import { mkdirSync } from "node:fs";
import { hardkasWorkspaceSources } from "./vitest.workspace-resolver.js";

// Ensure coverage temp directory exists (vitest v8 provider writes temp files here)
mkdirSync("./coverage/internal/.tmp", { recursive: true });

/**
 * Canonical gate (unit level). It must pass on a fresh checkout with the
 * supported toolchain baseline only (kaspa-wasm installed through
 * `hardkas toolchain install kaspa-wasm`): no Docker, no silverc, no network.
 * `node scripts/gate-hermetic.mjs --home <baseline>` runs it under exactly
 * those conditions.
 *
 * Suites that need more run at their own level and never here:
 *   *.silverc.test.ts   vitest.silverc.config.ts   pinned silverc installed in HARDKAS_HOME
 *   *.silver-runner.test.ts  vitest.silver-runner.config.ts  silverc + a local SilverScript runner (experimental)
 *   *.simnet.test.ts    vitest.simnet.config.ts    kaspad raised in Docker by the harness
 *   *.localnet.test.ts  vitest.localnet.config.ts  managed localnet + dev-server
 *   *.e2e.test.ts       vitest.e2e.config.ts
 *   *.anvil.test.ts     vitest.anvil.config.ts     local Anvil (native, or Docker with the pinned image present; no pulls)
 *   *.live.test.ts      vitest.l2-live.config.ts   read-only calls to public L2 endpoints (opt-in env)
 *   *.foundry.test.ts   vitest.foundry.config.ts   the pinned Foundry release assets on disk (offline)
 *   *.perf.test.ts      vitest.perf.config.ts      time limits that measure the disk as much as HardKAS (`pnpm test:perf`)
 *
 * The internal validation profile of the mainnet sends (vitest.mainnet-sends.config.ts, run only through
 * `node scripts/mainnet-sends-validation.mjs`) runs the tests this gate skips with `.runIf(MAINNET_TRANSACTIONS_ENABLED)`:
 * mainnet signing and sending are off in the release, so here those tests are skipped and the release's refusals are
 * tested instead (packages/sdk/test/mainnet-read-only-release.sdk.test.ts and its CLI counterpart).
 *
 * `@hardkas/*` imports resolve to workspace sources through each package's own
 * `exports` map (vitest.workspace-resolver.ts), so subpath exports are tested
 * exactly as consumers import them.
 */
export default defineConfig({
  plugins: [hardkasWorkspaceSources()],
  test: {
    fileParallelism: false,

    teardownTimeout: 120000,
    hookTimeout: 120000,
    // REMED-CLOSE: a run that leaves anything in the repository root's .hardkas fails, naming it
    globalSetup: ["./scripts/vitest-root-hygiene.global-setup.ts"],
    // L-06 (2026-11-07): the hermetic suites of examples/ and labs/ run here too. Their node/Docker/silverc suites keep
    // their own levels through the suffix exclusions below; the lab suites that write into their tracked directories,
    // need Docker or the win32-only native PSKT binary stay out (docs/status/limitations.md, "Test levels").
    include: [
      "packages/*/test/**/*.test.ts",
      "examples/*/test/**/*.test.ts",
      "labs/testnet-runner/test/**/*.test.ts"
    ],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/*.e2e.test.ts",
      "**/*.anvil.test.ts",
      "**/*.foundry.test.ts",
      "**/*.live.test.ts",
      "**/*.localnet.test.ts",
      "**/*.simnet.test.ts",
      "**/*.silverc.test.ts",
      "**/*.silver-runner.test.ts",
      "**/*.perf.test.ts"
    ],
    coverage: {
      provider: "v8",
      enabled: true,
      reporter: ["text", "json-summary", "lcov"],
      reportsDirectory: "./coverage/internal",
      include: ["packages/*/src/**/*.ts"],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/*.test.ts",
        "**/fixtures/**"
      ]
    }
  }
});
