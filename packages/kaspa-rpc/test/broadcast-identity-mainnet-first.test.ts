import { describe, it, expect } from "vitest";
import { MAINNET_BROADCAST_ENABLED } from "@hardkas/core";
import { assertBroadcastNodeIdentity, decideBroadcastIdentity } from "../src/broadcast-identity.js";

// FINDINGS-CHECK 2026-12-02 · the order of decideBroadcastIdentity: an unbound or non-mainnet caller seeing mainnet
// in either answer is ALWAYS MAINNET_BROADCAST_DISABLED before unknown/mismatch; in Phase 2 (MAINNET_BROADCAST_ENABLED),
// an explicit expected: "mainnet" requires both answers to agree on that exact mainnet (else UNKNOWN / MISMATCH).

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (e: any) {
    return e?.code;
  }
};
const E = "ws://127.0.0.1:9";

describe("FINDINGS-CHECK 2026-12-02 · decideBroadcastIdentity decides mainnet first", () => {
  it("BI-1 mainnet named without matching mainnet expectation is MAINNET_BROADCAST_DISABLED; explicit expected mainnet requires strict node agreement in Phase 2", () => {
    const cases: Array<[string, Parameters<typeof decideBroadcastIdentity>[0]]> = [
      ["server mainnet, dag missing", { server: "mainnet", dag: undefined, endpoint: E }],
      ["dag mainnet, server missing", { server: undefined, dag: "kaspa-mainnet", expected: "testnet-10", endpoint: E }],
      ["server mainnet, dag testnet", { server: "mainnet", dag: "testnet-10", expected: "testnet-10", endpoint: E }],
      ["server testnet, dag mainnet", { server: "testnet-10", dag: "mainnet", endpoint: E }],
      ["both mainnet, expected testnet", { server: "mainnet", dag: "mainnet", expected: "testnet-10", endpoint: E }]
    ];
    for (const [name, answers] of cases) expect(codeOf(() => decideBroadcastIdentity(answers)), name).toBe("MAINNET_BROADCAST_DISABLED");

    if (MAINNET_BROADCAST_ENABLED) {
      expect(codeOf(() => decideBroadcastIdentity({ server: undefined, dag: undefined, expected: "mainnet", endpoint: E }))).toBe("NODE_NETWORK_UNKNOWN");
      expect(codeOf(() => decideBroadcastIdentity({ server: "testnet-10", dag: "testnet-10", expected: "mainnet", endpoint: E }))).toBe("NODE_NETWORK_MISMATCH");
      expect(decideBroadcastIdentity({ server: "mainnet", dag: "mainnet", expected: "mainnet", endpoint: E })).toBe("mainnet");
    } else {
      expect(codeOf(() => decideBroadcastIdentity({ server: undefined, dag: undefined, expected: "mainnet", endpoint: E }))).toBe("MAINNET_BROADCAST_DISABLED");
      expect(codeOf(() => decideBroadcastIdentity({ server: "testnet-10", dag: "testnet-10", expected: "mainnet", endpoint: E }))).toBe("MAINNET_BROADCAST_DISABLED");
    }
  });

  it("BI-2 the data names the mainnet answer; two disagreeing answers are both named in the message", () => {
    let err: any;
    try {
      decideBroadcastIdentity({ server: "testnet-10", dag: "mainnet", expected: "testnet-10", endpoint: E });
    } catch (e) {
      err = e;
    }
    expect(err?.data).toMatchObject({ expected: "testnet-10", observed: "mainnet", endpoint: E });
    expect(String(err?.message)).toMatch(/names two networks \(getServerInfo: testnet-10, getBlockDagInfo: mainnet\)/);
    // the shape of a plain mainnet node is unchanged (node-network-identity.test.ts pins it)
    try {
      decideBroadcastIdentity({ server: "mainnet", dag: "mainnet", expected: "testnet-10", endpoint: E });
    } catch (e: any) {
      expect(e.data).toMatchObject({ expected: "testnet-10", observed: "mainnet" });
    }
  });

  it("BI-3 control: without mainnet the order and codes are as before", () => {
    expect(codeOf(() => decideBroadcastIdentity({ server: undefined, dag: "testnet-10", endpoint: E }))).toBe("NODE_NETWORK_UNKNOWN");
    expect(codeOf(() => decideBroadcastIdentity({ server: "testnet-10", dag: "testnet-11", endpoint: E }))).toBe("NODE_NETWORK_MISMATCH");
    expect(codeOf(() => decideBroadcastIdentity({ server: "testnet-11", dag: "testnet-11", expected: "testnet-10", endpoint: E }))).toBe("NODE_NETWORK_MISMATCH");
    expect(decideBroadcastIdentity({ server: "testnet-10", dag: "kaspa-testnet-10", expected: "testnet-10", endpoint: E })).toBe("testnet-10");
    expect(decideBroadcastIdentity({ server: "simnet", dag: "simnet", expected: "simulated", endpoint: E })).toBe("simnet");
  });

  it("BI-4 assertBroadcastNodeIdentity checks Phase 1 block or Phase 2 strict mainnet agreement", async () => {
    const asked: string[] = [];
    const node = {
      getServerInfo: async () => (asked.push("getServerInfo"), { networkId: "testnet-10" }),
      getBlockDagInfo: async () => (asked.push("getBlockDagInfo"), { network: "testnet-10" })
    };
    if (MAINNET_BROADCAST_ENABLED) {
      await expect(assertBroadcastNodeIdentity(node, "mainnet", E)).rejects.toMatchObject({ code: "NODE_NETWORK_MISMATCH" });
      expect(asked).toEqual(["getServerInfo", "getBlockDagInfo"]);
      const mainnetNode = {
        getServerInfo: async () => ({ networkId: "mainnet" }),
        getBlockDagInfo: async () => ({ network: "mainnet" })
      };
      await expect(assertBroadcastNodeIdentity(mainnetNode, "mainnet", E)).resolves.toBe("mainnet");
      asked.length = 0;
    } else {
      await expect(assertBroadcastNodeIdentity(node, "mainnet", E)).rejects.toMatchObject({ code: "MAINNET_BROADCAST_DISABLED" });
      expect(asked).toEqual([]);
    }
    // control: a testnet-10 node used as testnet-10 is asked both questions and passes
    await expect(assertBroadcastNodeIdentity(node, "testnet-10", E)).resolves.toBe("testnet-10");
    expect(asked).toEqual(["getServerInfo", "getBlockDagInfo"]);
  });
});
