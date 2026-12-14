import { defineConfig } from "vitest/config";
import { hardkasWorkspaceSources } from "./vitest.workspace-resolver.js";

/**
 * Performance level (`*.perf.test.ts`, `pnpm test:perf`): time limits that measure the machine as much as HardKAS (the
 * disk under the working directory, above all). Excluded from the canonical gate (vitest.config.ts), whose verdict must
 * not change with the disk it runs on; what these suites do is checked there too, without the clock (soak-longrun.test.ts
 * for soak-longrun.perf.test.ts). CI runs this level in the cross-platform job (.github/workflows/ci.yml).
 */
export default defineConfig({
  plugins: [hardkasWorkspaceSources()],
  test: {
    fileParallelism: false,
    include: ["packages/*/test/**/*.perf.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.*/**"],
    globalSetup: ["./scripts/vitest-root-hygiene.global-setup.ts"],
    coverage: { enabled: false }
  }
});
