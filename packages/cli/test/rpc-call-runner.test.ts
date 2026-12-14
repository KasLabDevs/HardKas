import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// RPC-RAW-CALL-1 · `hardkas rpc call <method>`: only the managed localnet, and only while it runs a verified CUSTOM
// node (HARDKAS_KASPAD_IMAGE). Docker and the node are stand-ins here: the identity verdict and the raw call are mocked,
// so the test proves the runner's own rules: what it refuses, in which order, and that a refusal sends nothing.

const h = vi.hoisted(() => ({
  identity: { verified: true, problems: [] as string[] },
  identityCalls: [] as any[],
  rawCalls: [] as Array<{ url: string; method: string; params: unknown; timeoutMs: number }>,
  rawAnswer: (): unknown => ({ ok: 1 })
}));

vi.mock("@hardkas/node-runner", () => ({
  verifyNodeIdentity: vi.fn(async (args: any) => {
    h.identityCalls.push(args);
    return h.identity;
  })
}));

vi.mock("@hardkas/kaspa-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@hardkas/kaspa-rpc")>();
  return {
    ...actual,
    rawWrpcJsonCall: vi.fn(async (url: string, method: string, params: unknown, timeoutMs: number) => {
      h.rawCalls.push({ url, method, params, timeoutMs });
      return { method, result: h.rawAnswer() };
    })
  };
});

import { RawWrpcCallError } from "@hardkas/kaspa-rpc";
import { CANONICAL_NODE_EXPECTATION, KASPAD_REFERENCE_IMAGE } from "@hardkas/core";
import { runRpcCall } from "../src/runners/rpc-call-runner.js";
import { HardkasCliError, HardkasExitCode } from "../src/cli-errors.js";

const CUSTOM_DIGEST = `sha256:${"c".repeat(64)}`;
const CUSTOM_IMAGE = `ghcr.io/someone/kaspad:falcon@${CUSTOM_DIGEST}`;
const LOCAL_URL = `ws://${CANONICAL_NODE_EXPECTATION.host}:${CANONICAL_NODE_EXPECTATION.rpcPort}`;

let savedImage: string | undefined;
let dir: string;

async function refusal(call: Promise<unknown>): Promise<HardkasCliError> {
  const error = await call.then(
    () => undefined,
    (e) => e
  );
  expect(error).toBeInstanceOf(HardkasCliError);
  return error as HardkasCliError;
}

beforeEach(() => {
  savedImage = process.env.HARDKAS_KASPAD_IMAGE;
  process.env.HARDKAS_KASPAD_IMAGE = CUSTOM_IMAGE;
  h.identity = { verified: true, problems: [] };
  h.identityCalls.length = 0;
  h.rawCalls.length = 0;
  h.rawAnswer = () => ({ ok: 1 });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-rpc-call-"));
});

afterEach(() => {
  if (savedImage === undefined) delete process.env.HARDKAS_KASPAD_IMAGE;
  else process.env.HARDKAS_KASPAD_IMAGE = savedImage;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("rpc call · a verified custom node", () => {
  it("sends the method and the params to the local node and returns its answer", async () => {
    h.rawAnswer = () => ({ falcon: "yes" });
    const res = await runRpcCall({ method: "getFalconThing", params: '{"address":"kaspasim:x"}' });
    expect(res).toEqual({ url: LOCAL_URL, method: "getFalconThing", result: { falcon: "yes" } });
    expect(h.rawCalls).toEqual([{ url: LOCAL_URL, method: "getFalconThing", params: { address: "kaspasim:x" }, timeoutMs: 15_000 }]);
    // the node it must be is the custom one: its own digest, marked custom
    expect(h.identityCalls).toHaveLength(1);
    expect(h.identityCalls[0].expected.custom).toBe(true);
    expect(h.identityCalls[0].expected.image).toBe(CUSTOM_IMAGE);
  });

  it("no params means `{}`; --timeout is passed on", async () => {
    await runRpcCall({ method: "getServerInfo", timeoutMs: 400 });
    expect(h.rawCalls).toEqual([{ url: LOCAL_URL, method: "getServerInfo", params: {}, timeoutMs: 400 }]);
  });

  it("--params-file is read as the params, a UTF-8 byte order mark included", async () => {
    const file = path.join(dir, "params.json");
    fs.writeFileSync(file, '﻿{"includeOrphanPool":true}', "utf8");
    await runRpcCall({ method: "getMempoolEntries", paramsFile: file });
    expect(h.rawCalls[0]?.params).toEqual({ includeOrphanPool: true });
  });

  it("a failed call keeps the raw call's code and message", async () => {
    h.rawAnswer = () => {
      throw new RawWrpcCallError("noSuchMethod: the node closed the connection without answering", "RPC_RAW_CALL_UNKNOWN_METHOD");
    };
    const e = await refusal(runRpcCall({ method: "noSuchMethod" }));
    expect(e.code).toBe("RPC_RAW_CALL_UNKNOWN_METHOD");
    expect(e.message).toContain("closed the connection");
    expect(e.exitCode).toBe(1);
  });
});

describe("rpc call · refusals send nothing", () => {
  it("the official node: RPC_CALL_CUSTOM_NODE_ONLY, and Docker is not even asked", async () => {
    for (const image of [undefined, "  ", KASPAD_REFERENCE_IMAGE]) {
      if (image === undefined) delete process.env.HARDKAS_KASPAD_IMAGE;
      else process.env.HARDKAS_KASPAD_IMAGE = image;
      const e = await refusal(runRpcCall({ method: "getServerInfo" }));
      expect(e.code).toBe("RPC_CALL_CUSTOM_NODE_ONLY");
      expect(e.exitCode).toBe(1);
      expect(e.message).toContain("Nothing was sent");
    }
    expect(h.identityCalls).toEqual([]);
    expect(h.rawCalls).toEqual([]);
  });

  it("a custom image that the running node does not prove: NODE_IDENTITY_UNVERIFIED with the reasons", async () => {
    h.identity = { verified: false, problems: ["the container is not running", "digest mismatch"] };
    const e = await refusal(runRpcCall({ method: "getServerInfo" }));
    expect(e.code).toBe("NODE_IDENTITY_UNVERIFIED");
    expect(e.message).toContain("the container is not running; digest mismatch");
    expect(e.message).toContain(CUSTOM_IMAGE);
    expect(h.rawCalls).toEqual([]);
  });

  it("bad input is a usage error, said before the node is looked at", async () => {
    const missing = path.join(dir, "missing.json");
    const cases: Array<[Parameters<typeof runRpcCall>[0], string]> = [
      [{ method: "GetServerInfo" }, "RPC_CALL_METHOD_INVALID"],
      [{ method: "get-server-info" }, "RPC_CALL_METHOD_INVALID"],
      [{ method: "getServerInfo", params: "{}", paramsFile: missing }, "RPC_CALL_PARAMS_INVALID"],
      [{ method: "getServerInfo", paramsFile: missing }, "RPC_CALL_PARAMS_INVALID"],
      [{ method: "getServerInfo", params: "{not json" }, "RPC_CALL_PARAMS_INVALID"],
      [{ method: "getServerInfo", params: "[1,2]" }, "RPC_CALL_PARAMS_INVALID"],
      [{ method: "getServerInfo", params: '"text"' }, "RPC_CALL_PARAMS_INVALID"],
      [{ method: "getServerInfo", params: "null" }, "RPC_CALL_PARAMS_INVALID"],
      [{ method: "getServerInfo", timeoutMs: 0 }, "RPC_CALL_TIMEOUT_INVALID"],
      [{ method: "getServerInfo", timeoutMs: -5 }, "RPC_CALL_TIMEOUT_INVALID"],
      [{ method: "getServerInfo", timeoutMs: Number.NaN }, "RPC_CALL_TIMEOUT_INVALID"]
    ];
    for (const [options, code] of cases) {
      const e = await refusal(runRpcCall(options));
      expect(e.code, JSON.stringify(options)).toBe(code);
      expect(e.exitCode).toBe(HardkasExitCode.USAGE_ERROR);
      expect(e.message).toContain("Nothing was sent");
    }
    expect(h.identityCalls).toEqual([]);
    expect(h.rawCalls).toEqual([]);
  });
});
