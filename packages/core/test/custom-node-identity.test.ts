import { describe, it, expect } from "vitest";
import {
  CANONICAL_NODE_EXPECTATION,
  KASPAD_REFERENCE_DIGEST,
  KASPAD_REFERENCE_IMAGE,
  evaluateNodeIdentity,
  managedNodeExpectation,
  managedNodeImage,
  pinnedImageDigest,
  readNodeIdentityRecord,
  summarizeNodeIdentity,
  type ObservedNode
} from "../src/index.js";

// CUSTOM-NODE-1: the managed localnet may run a custom rusty-kaspa build (HARDKAS_KASPAD_IMAGE, pinned by digest). It is
// proven by its own digest, its version is recorded but not compared, and every record says `custom: true`.

const CUSTOM_DIGEST = `sha256:${"c".repeat(64)}`;
const CUSTOM_IMAGE = `ghcr.io/someone/kaspad:falcon@${CUSTOM_DIGEST}`;

function observed(digest: string, serverVersion: string): ObservedNode {
  return {
    container: {
      name: CANONICAL_NODE_EXPECTATION.containerName,
      id: "abc",
      running: true,
      imageId: digest,
      repoDigests: [],
      publishedPorts: [{ containerPort: `${CANONICAL_NODE_EXPECTATION.rpcPort}/tcp`, hostIp: "127.0.0.1", hostPort: CANONICAL_NODE_EXPECTATION.rpcPort }]
    },
    server: { url: "ws://127.0.0.1:18210", networkId: "simnet", serverVersion, isSynced: true },
    probeErrors: []
  };
}

describe("managedNodeExpectation", () => {
  it("is the official expectation when HARDKAS_KASPAD_IMAGE is unset, empty, or names the official bytes", () => {
    expect(managedNodeExpectation({})).toBe(CANONICAL_NODE_EXPECTATION);
    expect(managedNodeExpectation({ HARDKAS_KASPAD_IMAGE: "  " })).toBe(CANONICAL_NODE_EXPECTATION);
    expect(managedNodeExpectation({ HARDKAS_KASPAD_IMAGE: KASPAD_REFERENCE_IMAGE })).toBe(CANONICAL_NODE_EXPECTATION);
    expect(managedNodeImage({ HARDKAS_KASPAD_IMAGE: `other/name@${KASPAD_REFERENCE_DIGEST}` }).custom).toBe(false);
  });

  it("a custom image keeps container, ports and network, takes its own digest, compares no version and says custom", () => {
    const e = managedNodeExpectation({ HARDKAS_KASPAD_IMAGE: CUSTOM_IMAGE });
    expect(e).toMatchObject({ custom: true, image: CUSTOM_IMAGE, imageDigest: CUSTOM_DIGEST, serverVersion: "", network: "simnet" });
    expect(e.containerName).toBe(CANONICAL_NODE_EXPECTATION.containerName);
    expect(e.rpcPort).toBe(CANONICAL_NODE_EXPECTATION.rpcPort);
    expect(pinnedImageDigest(`sha256:${"d".repeat(64)}`)).toBe(`sha256:${"d".repeat(64)}`);
  });

  it("an unpinned custom image has no digest, so it can never verify", () => {
    const e = managedNodeExpectation({ HARDKAS_KASPAD_IMAGE: "someone/kaspad:falcon" });
    expect(e.imageDigest).toBe("");
    const r = evaluateNodeIdentity(e, observed(CUSTOM_DIGEST, "1.0.1"));
    expect(r.verified).toBe(false);
    expect(r.problems.join(" ")).toMatch(/not pinned by digest/);
  });
});

describe("evaluateNodeIdentity with a custom node", () => {
  const custom = managedNodeExpectation({ HARDKAS_KASPAD_IMAGE: CUSTOM_IMAGE });

  it("verifies the custom digest whatever version the build reports, and the record and summary say custom", () => {
    const r = evaluateNodeIdentity(custom, observed(CUSTOM_DIGEST, "1.0.1-falcon"));
    expect(r.verified).toBe(true);
    expect(r.kind).toBe("rusty-kaspad");
    expect(r.custom).toBe(true);
    const s = summarizeNodeIdentity(r);
    expect(s).toMatchObject({ custom: true, serverVersion: "1.0.1-falcon", expectedImageDigest: CUSTOM_DIGEST, imageDigest: CUSTOM_DIGEST });
    // re-read from storage: still custom, still verified
    expect(readNodeIdentityRecord(JSON.parse(JSON.stringify(r)))).toMatchObject({ verified: true, custom: true });
  });

  it("the official node is not the custom one, and the custom one is not the official one", () => {
    expect(evaluateNodeIdentity(custom, observed(KASPAD_REFERENCE_DIGEST, "2.1.0")).verified).toBe(false);
    const asOfficial = evaluateNodeIdentity(CANONICAL_NODE_EXPECTATION, observed(CUSTOM_DIGEST, "2.1.0"));
    expect(asOfficial.verified).toBe(false);
    expect(asOfficial.custom).toBeUndefined();
  });

  it("still refuses the wrong network and the simulator", () => {
    const o = observed(CUSTOM_DIGEST, "2.1.0");
    expect(evaluateNodeIdentity(custom, { ...o, server: { ...o.server!, networkId: "testnet-10" } }).verified).toBe(false);
    expect(evaluateNodeIdentity(custom, { ...o, server: { ...o.server!, serverVersion: "2.1.0-kaspa-simulator" } }).verified).toBe(false);
  });

  it("an official record carries no custom field (official output unchanged)", () => {
    const r = evaluateNodeIdentity(CANONICAL_NODE_EXPECTATION, observed(KASPAD_REFERENCE_DIGEST, "2.1.0"));
    expect(r.verified).toBe(true);
    expect("custom" in r).toBe(false);
    expect("custom" in summarizeNodeIdentity(r)).toBe(false);
  });
});
