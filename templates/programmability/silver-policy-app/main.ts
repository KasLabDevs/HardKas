import { fileURLToPath } from "node:url";
import { Hardkas } from "@hardkas/sdk";

// The SilverScript golden corpus: every case recompiled by the managed silverc
// v1.0.0 and checked against evidence from the verified rusty-kaspad node. The
// corpus is the HardKAS repository's fixtures/toccata-v2/silver (`hardkas create`
// does not ship it): run this template from a HardKAS checkout.
const CORPUS = fileURLToPath(new URL("../../../fixtures/toccata-v2/silver", import.meta.url));

export async function main() {
  const hardkas = await Hardkas.create({ network: "simulated", autoBootstrap: true });
  return hardkas.experimental.silver.verifyCorpus(CORPUS);
}

console.log(JSON.stringify(await main(), null, 2));
