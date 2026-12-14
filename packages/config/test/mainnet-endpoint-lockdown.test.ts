import { describe, it, expect } from "vitest";
import { resolveNodeEndpoint, DEFAULT_HARDKAS_CONFIG } from "../src/index.js";

// MAINNET PHASE 1 + MB-06 · explicit mainnet endpoints (loopback ws:// or remote wss://) resolve for read-only use,
// remote plaintext ws:// is refused with INSECURE_TRANSPORT_FORBIDDEN unless allowInsecureTransport is explicit,
// and missing/invalid endpoints remain refused before any connection.

const code = (f: () => unknown) => {
  try {
    f();
    return "resolved";
  } catch (e: any) {
    return e?.code ?? String(e);
  }
};

describe("MAINNET PHASE 1 + MB-06 · resolveNodeEndpoint", () => {
  it("resolves explicit loopback and wss:// endpoints on mainnet while refusing remote plaintext ws://", () => {
    const localCfg: any = { networks: { mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: "ws://127.0.0.1:26499" } } };
    expect(resolveNodeEndpoint({ config: localCfg, networkId: "mainnet" })).toEqual({ url: "ws://127.0.0.1:26499", source: "declared" });
    expect(resolveNodeEndpoint({ config: localCfg, networkId: "mainnet", explicitUrl: "wss://node.example:443/wrpc" })).toEqual({
      url: "wss://node.example:443/wrpc",
      source: "explicit"
    });
    expect(code(() => resolveNodeEndpoint({ config: localCfg, networkId: "mainnet", explicitUrl: "ws://remote.example:16110" }))).toBe("INSECURE_TRANSPORT_FORBIDDEN");
    expect(resolveNodeEndpoint({ config: localCfg, networkId: "mainnet", explicitUrl: "ws://remote.example:16110", allowInsecureTransport: true })).toEqual({
      url: "ws://remote.example:16110",
      source: "explicit"
    });
  });

  it("handles aliases declaring mainnet (any spelling) with TLS enforcement", () => {
    for (const declared of ["mainnet", "kaspa", "mainnet-1", "kaspa-mainnet", "MAINNET"]) {
      const config: any = { networks: { prod: { kind: "kaspa-rpc", network: declared, rpcUrl: "wss://mainnet.example:443" } } };
      expect(resolveNodeEndpoint({ config, networkId: "prod" }), declared).toEqual({ url: "wss://mainnet.example:443", source: "declared" });
      expect(code(() => resolveNodeEndpoint({ config: { networks: {} } as any, networkId: declared, explicitUrl: "ws://remote.example:26496" })), declared).toBe(
        "INSECURE_TRANSPORT_FORBIDDEN"
      );
    }
  });

  it("refuses malformed URLs and missing mainnet endpoints before any network access", () => {
    const bad: any = { networks: { prod: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: "not a url" } } };
    expect(code(() => resolveNodeEndpoint({ config: bad, networkId: "prod" }))).toBe("NETWORK_ENDPOINT_INVALID");
    expect(code(() => resolveNodeEndpoint({ config: DEFAULT_HARDKAS_CONFIG as any, networkId: "mainnet" }))).toBe("NETWORK_ENDPOINT_REQUIRED");
  });

  it("controls: testnet-10 declared resolves; a public network without an endpoint stays NETWORK_ENDPOINT_REQUIRED", () => {
    const config: any = { networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "ws://127.0.0.1:26495" } } };
    expect(resolveNodeEndpoint({ config, networkId: "testnet-10" })).toEqual({ url: "ws://127.0.0.1:26495", source: "declared" });
    expect(code(() => resolveNodeEndpoint({ config: { networks: {} } as any, networkId: "testnet-11" }))).toBe("NETWORK_ENDPOINT_REQUIRED");
  });
});
