import { describe, it, expect } from "vitest";
import { OfficialRpcSession } from "../src/upstream/session.js";
import { JsonWrpcKaspaClient, RpcNotFoundError } from "../src/index.js";
import { fakeOfficialRpc } from "./helpers/fake-official-rpc.js";

describe("Phase 1 · MB-10(a) & MB-11 hardening", () => {
  it("MB-10(a): verifyBroadcastIdentity rejects and latches if getBlockDagInfo names mainnet even when getServerInfo named testnet-10", async () => {
    const fake = fakeOfficialRpc({
      getServerInfo: () => ({ rpcApiVersion: 1, serverVersion: "2.1.0", networkId: "testnet-10", hasUtxoIndex: true, isSynced: true, virtualDaaScore: 10n }),
      getBlockDagInfo: () => ({ network: "mainnet", virtualDaaScore: 10n, tipHashes: [] }),
      submitTransaction: () => ({ transactionId: "aa".repeat(32) })
    });
    const session = new (OfficialRpcSession as any)("ws://127.0.0.1:28210", 2000, fake.factory, undefined) as OfficialRpcSession;
    const tx = { version: 0, inputs: [], outputs: [], lockTime: "0", subnetworkId: "00".repeat(20), gas: "0", payload: "", storageMass: "0" };

    await expect(session.request("submitTransaction", { transaction: tx })).rejects.toMatchObject({ code: "MAINNET_BROADCAST_DISABLED" });
    expect(fake.calls.some((c) => c.method === "submitTransaction")).toBe(false);
    expect(session.current()).toBeNull();
  });

  it("MB-11: getMempoolEntry returns null on not-found and rethrows transport/server errors instead of masking them as absent", async () => {
    const notFoundFake = fakeOfficialRpc({
      getServerInfo: () => ({ rpcApiVersion: 1, serverVersion: "2.1.0", networkId: "testnet-10", hasUtxoIndex: true, isSynced: true, virtualDaaScore: 10n }),
      getMempoolEntry: () => {
        throw new Error("transaction abc does not exist in mempool");
      }
    });
    const clientA = new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28210", rpcFactory: notFoundFake.factory, expectedNetworkId: "testnet-10" } as any);
    expect(await clientA.getMempoolEntry("ab".repeat(32))).toBeNull();
    await clientA.close();

    const errorFake = fakeOfficialRpc({
      getServerInfo: () => ({ rpcApiVersion: 1, serverVersion: "2.1.0", networkId: "testnet-10", hasUtxoIndex: true, isSynced: true, virtualDaaScore: 10n }),
      getMempoolEntry: () => {
        throw new Error("internal mempool lock poisoned");
      }
    });
    const clientB = new JsonWrpcKaspaClient({ rpcUrl: "ws://127.0.0.1:28210", rpcFactory: errorFake.factory, expectedNetworkId: "testnet-10" } as any);
    await expect(clientB.getMempoolEntry("ab".repeat(32))).rejects.toThrow(/internal mempool lock poisoned/);
    expect(RpcNotFoundError).toBeDefined();
    await clientB.close();
  });
});
