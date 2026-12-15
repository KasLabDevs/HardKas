import { describe, it, expect } from "vitest";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { assertBroadcastNetworkAllowed } from "../src/broadcast-guard.js";

describe("assertBroadcastNetworkAllowed", () => {
  it("should allow same non-mainnet network", () => {
    expect(() =>
      assertBroadcastNetworkAllowed({
        artifactNetworkId: "simnet",
        selectedNetwork: "simnet"
      })
    ).not.toThrow();
  });

  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("should allow same mainnet network when Phase 2 external-wallet broadcast is enabled", () => {
    expect(() =>
      assertBroadcastNetworkAllowed({
        artifactNetworkId: "mainnet",
        selectedNetwork: "mainnet"
      })
    ).not.toThrow();
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("should reject cross-network broadcast when artifact is mainnet and selected is devnet", () => {
    expect(() =>
      assertBroadcastNetworkAllowed({
        artifactNetworkId: "kaspa",
        selectedNetwork: "devnet"
      })
    ).toThrow(/Network mismatch/);
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("should allow matching mainnet aliases when Phase 2 external-wallet broadcast is enabled", () => {
    expect(() =>
      assertBroadcastNetworkAllowed({
        artifactNetworkId: "kaspa-mainnet",
        selectedNetwork: "kaspa-mainnet"
      })
    ).not.toThrow();
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("should accept canonical mainnet and kaspa-mainnet alias equivalence", () => {
    expect(() =>
      assertBroadcastNetworkAllowed({ artifactNetworkId: "kaspa-mainnet", selectedNetwork: "mainnet" })
    ).not.toThrow();
  });

  it("should fail on network mismatch", () => {
    expect(() =>
      assertBroadcastNetworkAllowed({
        artifactNetworkId: "simnet",
        selectedNetwork: "testnet-10"
      })
    ).toThrow(/Network mismatch/);
  });
});
