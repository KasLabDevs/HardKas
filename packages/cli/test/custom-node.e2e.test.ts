import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { KASPAD_REFERENCE_DIGEST, KASPAD_REFERENCE_IMAGE } from "@hardkas/core";
import { cliDist, childEnv } from "./first-contact-helpers.js";

// CUSTOM-NODE-CI-1 (2026-12-16): a custom node build on the managed localnet (HARDKAS_KASPAD_IMAGE, `hardkas rpc call`),
// end to end with the built CLI and a real Docker engine. Until now it had been run by hand only (Windows, then Linux in
// an isolated engine, with a rusty-kaspa branch that adds one RPC method); no CI job started a custom node.
//
// The custom image is DERIVED from the pinned official image: the same node, plus one label, so it has an image id of
// its own and HardKAS must treat it as a custom node (`custom: true`), never as the official release. Building a real
// rusty-kaspa fork here would take most of the job; what this suite checks is HardKAS's side: the digest rule, the
// identity proof, `rpc call` allowed only on a verified custom node, and a payment on it. It calls no method a fork
// adds (the derived node has none).
//
// It starts, stops and resets the CANONICAL localnet of the Docker engine it reaches (container hardkas-kaspad-toccata-v2,
// its miner and the workspace's chain data), like node-programmatic.e2e.test.ts: run it only on a disposable engine.
// HARDKAS_TEST_E2E_CUSTOM_NODE=run runs it, =skip skips it explicitly (reported as skipped). Unset, the suite FAILS
// (E2E_CUSTOM_NODE_UNCONFIRMED); with Docker unreachable it FAILS (DOCKER_UNAVAILABLE); without a build it FAILS
// (CLI_NOT_BUILT): it never passes by omission. Its workspace is a temporary directory of its own (`hardkas init`).
const MODE = process.env.HARDKAS_TEST_E2E_CUSTOM_NODE ?? "";
const NODE_CONTAINER = "hardkas-kaspad-toccata-v2";
const DERIVED_TAG = "hardkas-e2e/kaspad-custom:derived";
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const START_MS = 420_000;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  json: any;
}

function docker(args: string[], input?: string): Run {
  const r = spawnSync("docker", args, { encoding: "utf8", input, timeout: 600_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", json: undefined };
}

function parseJson(text: string): any {
  const t = text.trim();
  if (!t.startsWith("{")) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Short view of a run, for failure messages (no keys are printed by these commands). */
function brief(r: Run): string {
  return `exit ${r.status}\nstdout: ${r.stdout.slice(0, 2500)}\nstderr: ${r.stderr.slice(0, 2500)}`;
}

describe.skipIf(MODE === "skip")("Custom node on the managed localnet (E2E, derived image)", () => {
  let workspace: string | undefined;
  let customId = "";
  let derivedBuilt = false;

  /** The built CLI in the workspace; `image` sets HARDKAS_KASPAD_IMAGE, otherwise it is removed. */
  const hk = (args: string[], image?: string, timeoutMs = 300_000): Run => {
    const env = childEnv();
    delete env.HARDKAS_KASPAD_IMAGE;
    if (image !== undefined) env.HARDKAS_KASPAD_IMAGE = image;
    const r = spawnSync(process.execPath, [cliDist, ...args], { cwd: workspace, encoding: "utf8", env, timeout: timeoutMs });
    const stdout = r.stdout ?? "";
    const stderr = r.stderr ?? "";
    return { status: r.status, stdout, stderr, json: parseJson(stdout) ?? parseJson(stderr) };
  };

  const runningNodeImage = (): string => docker(["ps", "--filter", `name=^/${NODE_CONTAINER}$`, "--format", "{{.Image}}"]).stdout.trim();

  beforeAll(() => {
    if (MODE !== "run") {
      throw new Error(
        "E2E_CUSTOM_NODE_UNCONFIRMED: this suite starts, stops and resets the canonical localnet of the Docker engine it " +
          "reaches. Set HARDKAS_TEST_E2E_CUSTOM_NODE=run on a disposable engine, or =skip to skip it explicitly."
      );
    }
    if (docker(["info"]).status !== 0) {
      throw new Error("DOCKER_UNAVAILABLE: the custom node E2E needs a reachable Docker engine (HARDKAS_TEST_E2E_CUSTOM_NODE=run).");
    }
    if (!fs.existsSync(cliDist)) throw new Error(`CLI_NOT_BUILT: ${cliDist} is missing; run pnpm build first.`);

    // The derived image: the pinned official node plus one label, built from stdin with no context.
    const dockerfile = `FROM ${KASPAD_REFERENCE_IMAGE}\nLABEL org.hardkas.e2e="custom-node: derived from the pinned official image"\n`;
    const built = docker(["build", "--quiet", "--tag", DERIVED_TAG, "-"], dockerfile);
    if (built.status !== 0) throw new Error(`DERIVED_IMAGE_BUILD_FAILED: ${brief(built)}`);
    derivedBuilt = true;
    customId = docker(["image", "inspect", DERIVED_TAG, "--format", "{{.Id}}"]).stdout.trim();
    if (!IMAGE_ID.test(customId)) throw new Error(`DERIVED_IMAGE_ID_UNREADABLE: '${customId}'`);
    if (customId === KASPAD_REFERENCE_DIGEST) throw new Error("DERIVED_IMAGE_IS_OFFICIAL: the derived image has the official digest");

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "hk-e2e-custom-node-"));
    const init = hk(["init", "."], undefined, 300_000);
    if (init.status !== 0) throw new Error(`INIT_FAILED: ${brief(init)}`);
    // nothing of an earlier run may answer for this one
    hk(["localnet", "reset", "--yes", "--json"]);
  }, 900_000);

  afterAll(() => {
    if (workspace) {
      const reset = hk(["localnet", "reset", "--yes", "--json"]);
      if (reset.status !== 0) console.warn(`localnet reset failed in afterAll:\n${brief(reset)}`);
      try {
        fs.rmSync(workspace, { recursive: true, force: true });
      } catch (e) {
        console.warn(`could not remove ${workspace}: ${String(e)}`);
      }
    }
    if (derivedBuilt) docker(["image", "rm", DERIVED_TAG]);
  }, 600_000);

  it("an image named by tag alone is refused before anything runs (NODE_IMAGE_DIGEST_REQUIRED)", () => {
    const r = hk(["localnet", "start", "--profile", "toccata-v2", "--json"], DERIVED_TAG);
    expect(r.status, brief(r)).not.toBe(0);
    expect(`${r.stdout}\n${r.stderr}`, brief(r)).toMatch(/NODE_IMAGE_DIGEST_REQUIRED/);
    expect(runningNodeImage(), "no node container runs").toBe("");
  }, START_MS);

  it("runs the derived image as the local node and proves it by its own digest, as a custom node", () => {
    const r = hk(["localnet", "start", "--profile", "toccata-v2", "--seed", "--seed-amount", "50", "--json"], customId, START_MS);
    expect(r.status, brief(r)).toBe(0);
    expect(r.json?.status, brief(r)).toBe("TOCCATA_NODE_READY");
    expect(r.json?.node?.image).toBe(customId);
    const identity = r.json?.identity;
    expect(identity?.verified, JSON.stringify(identity?.problems)).toBe(true);
    expect(identity?.kind).toBe("rusty-kaspad");
    expect(identity?.custom).toBe(true);
    expect(identity?.expected?.custom).toBe(true);
    expect(identity?.expected?.imageDigest).toBe(customId);
    expect(identity?.observedImageDigest).toBe(customId);
    expect(identity?.observed?.server?.networkId).toBe("simnet");
    const alice = (r.json?.seed?.accounts ?? []).find((a: any) => a.name === "alice");
    expect(alice?.afterBalanceSompi, JSON.stringify(r.json?.seed)).toBe("5000000000");
    expect(runningNodeImage()).not.toBe("");
  }, START_MS);

  it("rpc call reaches the custom node and says so", () => {
    const r = hk(["rpc", "call", "getServerInfo", "--params", "{}", "--json"], customId);
    expect(r.status, brief(r)).toBe(0);
    expect(r.json?.ok, brief(r)).toBe(true);
    expect(r.json?.custom).toBe(true);
    expect(r.json?.method).toBe("getServerInfo");
    expect(r.json?.url).toBe("ws://127.0.0.1:18210");
    expect(r.json?.result?.networkId).toBe("simnet");
  }, 120_000);

  it("a payment on the custom node confirms", () => {
    const r = hk(["tx", "send", "--network", "simnet", "--from", "alice", "--to", "bob", "--amount", "1", "--wait", "--json"], customId);
    expect(r.status, brief(r)).toBe(0);
    expect(r.json?.ok, brief(r)).toBe(true);
    expect(r.json?.outcome).toBe("submitted");
    expect(r.json?.wait?.state, JSON.stringify(r.json?.wait)).toBe("CONFIRMED");
  }, 300_000);

  it("on the official node, rpc call is refused and nothing is sent (RPC_CALL_CUSTOM_NODE_ONLY)", () => {
    const stop = hk(["localnet", "stop", "--json"]);
    expect(stop.status, brief(stop)).toBe(0);
    const start = hk(["localnet", "start", "--profile", "toccata-v2", "--json"], undefined, START_MS);
    expect(start.status, brief(start)).toBe(0);
    expect(start.json?.identity?.verified, JSON.stringify(start.json?.identity?.problems)).toBe(true);
    expect(start.json?.identity?.custom, "the official node is not a custom node").toBeUndefined();
    expect(start.json?.identity?.observedImageDigest).toBe(KASPAD_REFERENCE_DIGEST);

    const r = hk(["rpc", "call", "getServerInfo", "--params", "{}", "--json"]);
    expect(r.status, brief(r)).not.toBe(0);
    expect(r.json?.ok, brief(r)).toBe(false);
    expect(r.json?.code).toBe("RPC_CALL_CUSTOM_NODE_ONLY");
    expect(r.json?.message).toMatch(/Nothing was sent/);
  }, START_MS);

  it("naming the custom image while the official node runs: refused, not taken for the custom node (NODE_IDENTITY_UNVERIFIED)", () => {
    const r = hk(["rpc", "call", "getServerInfo", "--params", "{}", "--json"], customId);
    expect(r.status, brief(r)).not.toBe(0);
    expect(r.json?.ok, brief(r)).toBe(false);
    expect(r.json?.code).toBe("NODE_IDENTITY_UNVERIFIED");
    expect(r.json?.message).toContain(customId);
    expect(r.json?.message).toMatch(/Nothing was sent/);
  }, 120_000);
});
