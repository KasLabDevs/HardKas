import { describe, it, expect } from "vitest";
import { systemRuntimeContext, asNetworkId, finalityDepthFor } from "@hardkas/core";
import { calculateContentHash, CURRENT_HASH_VERSION } from "../src/canonical.js";
import { createTxObservationArtifact, deriveObserverId } from "../src/tx-observation.js";
import { deriveTxStatus, TX_STATUS_POLICY_HARDKAS_DEFAULT_V1 } from "../src/tx-status.js";

const ctx = { ...systemRuntimeContext, clock: { now: () => 1_700_000_000_000 } };
const TX = "a".repeat(64);
const SIGNED = "b".repeat(64);
const BLOCK = "c".repeat(64);
const OBS_A = deriveObserverId({ kind: "rpc", target: "mainnet", locator: "wss://node-a.example:443" });
const OBS_B = deriveObserverId({ kind: "rpc", target: "mainnet", locator: "wss://node-b.example:443" });

function submission(): any {
  const s: any = {
    schema: "hardkas.txSubmission.v1",
    hardkasVersion: "1.0.2",
    version: "1.0.0-alpha",
    hashVersion: CURRENT_HASH_VERSION,
    networkId: "mainnet",
    mode: "rpc",
    createdAt: "2026-12-02T00:00:00.000Z",
    signedArtifactId: SIGNED,
    txId: TX,
    submitResult: { accepted: true, transactionId: TX },
    submitPoint: { virtualDaaScore: "900", sinkHash: "e".repeat(64), sinkBlueScore: "4900" },
    workflowId: "wf_0000000000000000",
    assumptionLevel: "network-observed",
    lineage: { artifactId: "", parentArtifactId: SIGNED, lineageId: SIGNED, rootArtifactId: SIGNED, sequence: 3 }
  };
  s.contentHash = calculateContentHash(s, CURRENT_HASH_VERSION);
  s.lineage.artifactId = s.contentHash;
  return s;
}

function obs(
  observerId: string,
  finding: any,
  sinkBlue: bigint,
  extraObserver: { isSynced?: boolean; transport?: "tls" | "plaintext" } = {}
): any {
  return createTxObservationArtifact(
    {
      networkId: asNetworkId("mainnet") as any,
      mode: "rpc",
      subject: { txId: TX },
      observer: {
        observerId,
        kind: "rpc",
        networkId: asNetworkId("mainnet") as any,
        serverVersion: "2.1.0",
        capabilities: { reorgAware: true },
        description: `observer ${observerId.slice(0, 8)}`,
        ...extraObserver
      },
      point: { virtualDaaScore: sinkBlue.toString(), sinkHash: "f".repeat(64), sinkBlueScore: sinkBlue.toString() },
      finding,
      evidence: [{ method: "test", params: {}, responseDigest: "0".repeat(64) }]
    },
    { ...ctx, clock: { now: () => 1_700_000_000_000 + Number(sinkBlue) } }
  );
}

describe("Phase 1 · MB-05 observer sync & provenance in deriveTxStatus", () => {
  it("refuses to promote chain_accepted / finality_reached from an unsynced observer (isSynced: false)", () => {
    const unsynced = obs(
      OBS_A,
      { type: "chain_accepted", acceptingBlockHash: BLOCK, acceptingBlueScore: "4990", confirmationsBlue: "20" },
      5010n,
      { isSynced: false, transport: "tls" }
    );
    const derived = deriveTxStatus({ txId: TX, submission: submission(), observations: [unsynced] });
    expect(derived.status).toBe("SUBMITTED");
    expect(derived.trust?.unsyncedObservationsIgnored).toBe(1);
    expect(derived.trust?.scope).toBe("single-observer");
  });

  it("distinguishes single-observer vs multi-observer corroborated finality", () => {
    const depth = BigInt(finalityDepthFor("mainnet") ?? 432_000n);
    const finA = obs(
      OBS_A,
      { type: "finality_reached", acceptingBlockHash: BLOCK, acceptingBlueScore: "5000", confirmationsBlue: depth.toString(), finalityDepth: depth.toString() },
      5000n + depth,
      { isSynced: true, transport: "tls" }
    );
    const single = deriveTxStatus({ txId: TX, submission: submission(), observations: [finA] });
    expect(single.status).toBe("FINALIZED");
    expect(single.trust).toMatchObject({
      scope: "single-observer",
      observerCount: 1,
      corroboratedFinality: false,
      unsyncedObservationsIgnored: 0,
      transport: ["tls"]
    });

    const policyTwo = { ...TX_STATUS_POLICY_HARDKAS_DEFAULT_V1, minObserversForFinality: 2 };
    const requiresTwo = deriveTxStatus({ txId: TX, submission: submission(), observations: [finA], policy: policyTwo });
    expect(requiresTwo.status).toBe("CONFIRMED");
    expect(requiresTwo.trust?.corroboratedFinality).toBe(false);

    const finB = obs(
      OBS_B,
      { type: "finality_reached", acceptingBlockHash: BLOCK, acceptingBlueScore: "5000", confirmationsBlue: (depth + 1n).toString(), finalityDepth: depth.toString() },
      5001n + depth,
      { isSynced: true, transport: "tls" }
    );
    const corroborated = deriveTxStatus({ txId: TX, submission: submission(), observations: [finA, finB], policy: policyTwo });
    expect(corroborated.status).toBe("FINALIZED");
    expect(corroborated.trust).toMatchObject({
      scope: "multi-observer",
      observerCount: 2,
      corroboratedFinality: true,
      transport: ["tls"]
    });
  });

  it("R-5: two observers on the same block, only one of them at the finality depth, do not corroborate the finality", () => {
    const depth = BigInt(finalityDepthFor("mainnet") ?? 432_000n);
    const finA = obs(
      OBS_A,
      { type: "finality_reached", acceptingBlockHash: BLOCK, acceptingBlueScore: "5000", confirmationsBlue: depth.toString(), finalityDepth: depth.toString() },
      5000n + depth,
      { isSynced: true, transport: "tls" }
    );
    const acceptedB = obs(
      OBS_B,
      { type: "chain_accepted", acceptingBlockHash: BLOCK, acceptingBlueScore: "5000", confirmationsBlue: "20" },
      5020n,
      { isSynced: true, transport: "tls" }
    );
    const derived = deriveTxStatus({ txId: TX, submission: submission(), observations: [finA, acceptedB] });
    // the default policy asks one observer for FINALIZED; the trust block must not call it corroborated
    expect(derived.status).toBe("FINALIZED");
    expect(derived.trust).toMatchObject({ scope: "multi-observer", observerCount: 2, corroboratedFinality: false });
  });
});
