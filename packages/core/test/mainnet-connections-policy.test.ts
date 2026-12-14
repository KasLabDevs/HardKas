import { describe, it, expect } from "vitest";
import {
  MAINNET_CONNECTIONS_ENABLED,
  MAINNET_TRANSACTIONS_ENABLED,
  MAINNET_OWN_KEY_SIGNING_ENABLED,
  MAINNET_NODE_MANAGEMENT_ENABLED,
  MAINNET_CONNECTION_DISABLED,
  assertMainnetConnectionsDisabled,
  assertMainnetNodeManagementDisabled,
  assertNoHardkasKeyOnMainnet,
  assertMainnetTransactionsDisabled,
  isMainnetConnectionDisabledError,
  mainnetConnectionDisabledMessage
} from "../src/index.js";

// MAINNET PHASE 1 POLICY · read-only RPC connections enabled (TLS-enforced by MB-06), while transactions remain
// disabled and own-key signing + local node management are permanently banned across every mainnet spelling.

describe("MAINNET PHASE 2 POLICY · @hardkas/core policy", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("opens read connections and Phase 2 external-wallet paths while keeping own-key signing and node management permanently disabled", () => {
    expect(MAINNET_CONNECTIONS_ENABLED).toBe(true);
    expect(MAINNET_TRANSACTIONS_ENABLED).toBe(true);
    expect(MAINNET_OWN_KEY_SIGNING_ENABLED).toBe(false);
    expect(MAINNET_NODE_MANAGEMENT_ENABLED).toBe(false);
    expect(() => assertMainnetConnectionsDisabled(["testnet-10", "mainnet"], "unit-read")).not.toThrow();
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("every mainnet spelling, among the identities involved, is refused for node management and own-key signing", () => {
    for (const spelling of ["mainnet", "MAINNET", " Mainnet ", "mainnet-1", "mainnet-7", "kaspa", "KASPA", "kaspa-mainnet", "kaspa-mainnet-1"]) {
      let nodeErr: any;
      try {
        assertMainnetNodeManagementDisabled(["testnet-10", spelling], "unit");
      } catch (e) {
        nodeErr = e;
      }
      expect(nodeErr?.code, spelling).toBe(MAINNET_CONNECTION_DISABLED);
      expect(isMainnetConnectionDisabledError(nodeErr), spelling).toBe(true);
      expect(nodeErr?.metadata?.networks, spelling).toContain(spelling);
      expect(String(nodeErr?.message), spelling).toMatch(/Nothing was contacted/);

      let keyErr: any;
      try {
        assertNoHardkasKeyOnMainnet(["testnet-10", spelling], "unit");
      } catch (e) {
        keyErr = e;
      }
      expect(keyErr?.code, spelling).toBe("MAINNET_SIGNING_DISABLED");
      expect(keyErr?.metadata?.networks, spelling).toContain(spelling);

      expect(() => assertMainnetTransactionsDisabled("broadcast", ["testnet-10", spelling], "unit")).not.toThrow();
    }
  });

  it("non-mainnet networks, aliases that name no network type, and empty values pass", () => {
    expect(() => assertMainnetConnectionsDisabled(["simnet", "devnet", "testnet-10", "testnet-11", "simulated", "prod", "", undefined, null, 42])).not.toThrow();
    expect(() => assertMainnetNodeManagementDisabled(["simnet", "devnet", "testnet-10", "testnet-11", "simulated", "prod", "", undefined, null, 42])).not.toThrow();
    expect(() => assertNoHardkasKeyOnMainnet(["simnet", "devnet", "testnet-10", "testnet-11", "simulated", "prod", "", undefined, null, 42])).not.toThrow();
  });

  it("the message names no way to enable it, and says what the identity-only case did", () => {
    const m = mainnetConnectionDisabledMessage("ctx");
    expect(m).toMatch(/^MAINNET_CONNECTION_DISABLED: /);
    expect(m).toMatch(/No flag, option, environment variable or configuration enables them/);
    expect(m).toMatch(/allowPublic, experimental, allowMainnet, HARDKAS_\*/);
    expect(mainnetConnectionDisabledMessage("ctx", "identity-only")).toMatch(/answered only its identity \(getServerInfo\).*Nothing was sent\./);
  });

  it("no environment variable changes permanent bans (read nowhere)", () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { HARDKAS_ALLOW_MAINNET: "1", HARDKAS_MAINNET: "1", HARDKAS_MAINNET_ENABLED: "true", HARDKAS_MAINNET_CONNECTIONS: "1" });
      expect(() => assertMainnetNodeManagementDisabled(["mainnet"])).toThrow(/MAINNET_CONNECTION_DISABLED/);
      // the ban's text names the external signers only while they may sign; with mainnet read-only (this release) it
      // says no signer is asked either
      expect(() => assertNoHardkasKeyOnMainnet(["mainnet"])).toThrow(MAINNET_TRANSACTIONS_ENABLED ? /external wallets\/signers/ : /HardKAS never generates, imports, unlocks, or signs on mainnet.*no signer is asked/);
    } finally {
      for (const k of ["HARDKAS_ALLOW_MAINNET", "HARDKAS_MAINNET", "HARDKAS_MAINNET_ENABLED", "HARDKAS_MAINNET_CONNECTIONS"]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
