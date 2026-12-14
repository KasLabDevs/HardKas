import path from "node:path";
import { fileURLToPath } from "node:url";
import { distSwitchState } from "./mainnet-sends-profile.mjs";

// The internal validation profile of the mainnet sends (vitest.mainnet-sends.config.ts) runs suites that spawn the built
// CLI or import a built package: those see the built switches, not the sources this profile turns on. A run whose built
// chunks of @hardkas/core and @hardkas/sdk are not on would test the published state under the profile's name, so it is
// refused here. `node scripts/mainnet-sends-validation.mjs` turns them on for the run and puts them back after.
const ROOT = fileURLToPath(new URL("..", import.meta.url));

export function setup(): void {
  const state = distSwitchState(ROOT);
  if (state !== "on") {
    throw new Error(
      `mainnet sends profile: the built switches of @hardkas/core and @hardkas/sdk are ${state} (${path.join(ROOT, "packages")}). ` +
        "Run this profile with `node scripts/mainnet-sends-validation.mjs`, which turns them on for the run and puts them back."
    );
  }
}
