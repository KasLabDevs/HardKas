import { fileURLToPath } from "node:url";
import { Hardkas } from "@hardkas/sdk";

// The ZK corpus surface is experimental: it lives under `hardkas.experimental`. The corpus is the HardKAS repository's
// fixtures/toccata-v2/zk (`hardkas create` does not ship it): run this template from a HardKAS checkout.
const CORPUS = fileURLToPath(new URL("../../../fixtures/toccata-v2/zk", import.meta.url));

export async function main() {
  const hardkas = await Hardkas.create({ network: "simulated", autoBootstrap: true });
  return hardkas.experimental.zk.corpus.verify(CORPUS);
}

console.log(JSON.stringify(await main(), null, 2));
