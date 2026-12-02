import { fileURLToPath } from "node:url";
import { Hardkas } from "@hardkas/sdk";

// vProgs inspection is experimental: it lives under `hardkas.experimental`. The artifact is the HardKAS repository's
// fixtures/toccata-v2 (`hardkas create` does not ship it): run this template from a HardKAS checkout.
const ARTIFACT = fileURLToPath(new URL("../../../fixtures/toccata-v2/vprogs/inspect-only-artifact.json", import.meta.url));

export async function main() {
  const hardkas = await Hardkas.create({ network: "simulated", autoBootstrap: true });
  return hardkas.experimental.vprogs.inspect(ARTIFACT);
}

console.log(JSON.stringify(await main(), null, 2));
