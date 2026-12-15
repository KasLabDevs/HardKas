import { HardkasCliError, HardkasExitCode } from "./cli-errors.js";

/**
 * MAINNET-PATH-AUDIT 2026-12-02 MA-01 · a Kaspa signature commits to no network, and HardKAS derives keys as rusty-kaspa
 * does (coin type 111111 on every network). A key or recovery phrase imported "for testnet" therefore also controls its
 * mainnet addresses, and a transaction HardKAS signs with it under a testnet label can be valid on mainnet (it takes a
 * supplied plan or a lying node, but the signature is real). `accounts real import` and `wallet hd import` say so and
 * require an explicit acknowledgement, checked before the key or phrase is read; a fixture import (keys HardKAS
 * publishes for tests) needs none.
 */
export const KEY_REUSE_ACK_HELP =
  "Confirm that what you import holds no mainnet funds: the same key controls its mainnet address, and a Kaspa signature does not name its network (required; nothing is read without it)";

export function requireKeyReuseAcknowledgement(acknowledged: boolean | undefined, what: "private key" | "recovery phrase"): void {
  if (acknowledged === true) return;
  throw new HardkasCliError(
    "KEY_REUSE_ACK_REQUIRED",
    `This ${what} also controls its addresses on mainnet: a Kaspa signature does not name its network, so a transaction HardKAS signs with it on a test network can be valid on mainnet too. Import only a ${what} that holds no mainnet funds, and confirm that with --acknowledge-key-reuse. Nothing was read or imported.`,
    {
      exitCode: HardkasExitCode.USAGE_ERROR,
      suggestion: `To test, make a fresh one instead: ${what === "private key" ? "hardkas accounts real generate" : "hardkas wallet hd create"}.`
    }
  );
}
