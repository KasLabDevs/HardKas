import { describe, it, expect } from "vitest";
import {
  MAINNET_CONNECTIONS_ENABLED,
  MAINNET_WALLET_SIGNING_ENABLED,
  MAINNET_BROADCAST_ENABLED,
  MAINNET_OWN_KEY_SIGNING_ENABLED,
  MAINNET_NODE_MANAGEMENT_ENABLED,
  assertNoHardkasKeyOnMainnet,
  assertMainnetNodeManagementDisabled,
  assertSecureEndpointTransport,
  inspectNodeEndpoint,
  normalizeNodeEndpointKey,
  isPrunedCursorError
} from "../src/index.js";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";

describe("Phase 2 · mainnet policy split & permanent bans (MB-01, MA-04)", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("opens read connections and external-wallet Phase 2 while keeping own-key signing and node-management permanently disabled", () => {
    expect(MAINNET_CONNECTIONS_ENABLED).toBe(true);
    expect(MAINNET_WALLET_SIGNING_ENABLED).toBe(true);
    expect(MAINNET_BROADCAST_ENABLED).toBe(true);
    expect(MAINNET_OWN_KEY_SIGNING_ENABLED).toBe(false);
    expect(MAINNET_NODE_MANAGEMENT_ENABLED).toBe(false);
  });

  it("MA-04: permanently forbids HardKAS own-key operations on every mainnet spelling", () => {
    for (const net of ["mainnet", "MAINNET", "kaspa", "kaspa-mainnet", "mainnet-1"]) {
      let err: any;
      try {
        assertNoHardkasKeyOnMainnet([net], "test");
      } catch (e) {
        err = e;
      }
      expect(err?.code).toBe("MAINNET_SIGNING_DISABLED");
      // the text names the external signers only while they may sign; with mainnet read-only (this release) it says no
      // signer is asked either
      expect(String(err?.message)).toMatch(MAINNET_TRANSACTIONS_ENABLED ? /external wallets\/signers/ : /this release reads mainnet only, so no signer is asked/);
    }
    expect(() => assertNoHardkasKeyOnMainnet(["testnet-10", "simnet", "devnet"], "test")).not.toThrow();
  });

  it("MB-01: permanently forbids local node management on every mainnet spelling", () => {
    for (const net of ["mainnet", "kaspa", "kaspa-mainnet", "mainnet-2"]) {
      expect(() => assertMainnetNodeManagementDisabled([net], "node-runner")).toThrow(/MAINNET_CONNECTION_DISABLED/);
    }
    expect(() => assertMainnetNodeManagementDisabled(["simnet", "devnet", "testnet-10"], "node-runner")).not.toThrow();
  });
});

describe("MB-06 & MB-10(c) · public network TLS enforcement & canonical endpoint normalization", () => {
  it("refuses plaintext non-loopback endpoints on public networks before connecting", () => {
    for (const url of ["ws://node.example:16110", "http://node.example:16110", "node.example:16110"]) {
      expect(() => assertSecureEndpointTransport(url, { networkId: "mainnet" })).toThrow(/INSECURE_TRANSPORT_FORBIDDEN/);
      expect(() => assertSecureEndpointTransport(url, { networkId: "testnet-10" })).toThrow(/INSECURE_TRANSPORT_FORBIDDEN/);
    }
  });

  it("allows wss://, https://, loopback ws://, and explicit allowInsecureTransport opt-in", () => {
    expect(() => assertSecureEndpointTransport("wss://node.example:443/wrpc", { networkId: "mainnet" })).not.toThrow();
    expect(() => assertSecureEndpointTransport("https://node.example:443", { networkId: "mainnet" })).not.toThrow();
    expect(() => assertSecureEndpointTransport("ws://127.0.0.1:16110", { networkId: "mainnet" })).not.toThrow();
    expect(() => assertSecureEndpointTransport("ws://localhost:16110", { networkId: "mainnet" })).not.toThrow();
    expect(() => assertSecureEndpointTransport("ws://[::1]:16110", { networkId: "mainnet" })).not.toThrow();
    expect(() => assertSecureEndpointTransport("ws://node.example:16110", { networkId: "mainnet", allowInsecureTransport: true })).not.toThrow();
    expect(() => assertSecureEndpointTransport("ws://node.example:16110", { networkId: "simnet" })).not.toThrow();
  });

  it("classifies transport and normalizes default ports/hosts for MB-10(c)", () => {
    expect(inspectNodeEndpoint("wss://MAINNET.Example:443/").encrypted).toBe(true);
    expect(inspectNodeEndpoint("ws://MAINNET.Example:16110/").encrypted).toBe(false);
    expect(assertSecureEndpointTransport("wss://MAINNET.Example:443/", { networkId: "mainnet" })).toBe("tls");
    expect(assertSecureEndpointTransport("ws://MAINNET.Example:16110/", { networkId: "mainnet", allowInsecureTransport: true })).toBe("plaintext");
    expect(normalizeNodeEndpointKey("wss://MAINNET.Example:443/")).toBe(normalizeNodeEndpointKey("wss://mainnet.example/"));
  });
});

describe("MB-07 · shared pruned-cursor classifier", () => {
  it("recognizes 2.0 and rusty-kaspa 2.1.0 pruned/missing block cursor messages", () => {
    expect(isPrunedCursorError(new Error("block is below the pruning point"))).toBe(true);
    expect(isPrunedCursorError(new Error("startHash is not in the selected parent chain"))).toBe(true);
    expect(isPrunedCursorError(new Error("cannot find header abcd"))).toBe(true);
    expect(isPrunedCursorError(new Error("header has been pruned"))).toBe(true);
    expect(isPrunedCursorError(new Error("connection reset by peer"))).toBe(false);
  });
});
