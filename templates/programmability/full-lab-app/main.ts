import { fileURLToPath } from "node:url";
import { Hardkas } from "@hardkas/sdk";

// The programmability surfaces are experimental: they live under `hardkas.experimental`. The corpus is the HardKAS
// repository's fixtures/toccata-v2 (`hardkas create` does not ship it): run this template from a HardKAS checkout.
const CORPUS = fileURLToPath(new URL("../../../fixtures/toccata-v2", import.meta.url));

export async function main() {
  const hardkas = await Hardkas.create({ network: "simulated", autoBootstrap: true });
  const capabilities = await hardkas.experimental.programmability.capabilities();
  const corpus = await hardkas.experimental.programmability.corpus.verify({ path: CORPUS });
  const plan = hardkas.experimental.programmability.app.plan({ kind: "full-lab" });
  return { capabilities, corpus, plan };
}

console.log(JSON.stringify(await main(), null, 2));
