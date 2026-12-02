import { describe, it, expect } from "vitest";
import { assertBroadcastNodeIdentity, decideBroadcastIdentity } from "../src/broadcast-identity.js";

// FINDINGS-CHECK 2026-12-02 · the order of decideBroadcastIdentity: the mainnet decision comes FIRST, as everywhere in the
// lockdown. A caller using the node as mainnet, or a node naming mainnet in either answer, is MAINNET_BROADCAST_DISABLED
// before the identity is judged unknown (an answer missing) or incoherent (two answers that disagree); it used to be
// NODE_NETWORK_UNKNOWN / NODE_NETWORK_MISMATCH there. Nothing was sent either way; the refusal now says why.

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
  it("BI-1 mainnet named anywhere is MAINNET_BROADCAST_DISABLED, whatever else is missing or incoherent", () => {
    const cases: Array<[string, Parameters<typeof decideBroadcastIdentity>[0]]> = [
      ["expected mainnet, no answers", { server: undefined, dag: undefined, expected: "mainnet", endpoint: E }],
      ["expected mainnet, testnet answers", { server: "testnet-10", dag: "testnet-10", expected: "mainnet", endpoint: E }],
      ["server mainnet, dag missing", { server: "mainnet", dag: undefined, endpoint: E }],
      ["dag mainnet, server missing", { server: undefined, dag: "kaspa-mainnet", expected: "testnet-10", endpoint: E }],
      ["server mainnet, dag testnet", { server: "mainnet", dag: "testnet-10", expected: "testnet-10", endpoint: E }],
      ["server testnet, dag mainnet", { server: "testnet-10", dag: "mainnet", endpoint: E }],
      ["both mainnet", { server: "mainnet", dag: "mainnet", expected: "testnet-10", endpoint: E }]
    ];
    for (const [name, answers] of cases) expect(codeOf(() => decideBroadcastIdentity(answers)), name).toBe("MAINNET_BROADCAST_DISABLED");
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

  it("BI-4 a node used as mainnet is refused before it is asked anything (no getServerInfo, no getBlockDagInfo)", async () => {
    const asked: string[] = [];
    const node = {
      getServerInfo: async () => (asked.push("getServerInfo"), { networkId: "testnet-10" }),
      getBlockDagInfo: async () => (asked.push("getBlockDagInfo"), { network: "testnet-10" })
    };
    await expect(assertBroadcastNodeIdentity(node, "mainnet", E)).rejects.toMatchObject({ code: "MAINNET_BROADCAST_DISABLED" });
    expect(asked).toEqual([]);
    // control: a testnet-10 node used as testnet-10 is asked both questions and passes
    await expect(assertBroadcastNodeIdentity(node, "testnet-10", E)).resolves.toBe("testnet-10");
    expect(asked).toEqual(["getServerInfo", "getBlockDagInfo"]);
  });
});
