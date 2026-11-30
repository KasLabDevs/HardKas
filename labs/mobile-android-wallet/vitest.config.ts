import { defineConfig } from "vitest/config";
import { hardkasWorkspaceSources } from "../../vitest.workspace-resolver.js";

export default defineConfig({
  plugins: [hardkasWorkspaceSources()],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000
  }
});
