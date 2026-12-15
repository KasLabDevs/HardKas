import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildKaspadArgs, startKaspaNode } from "../src/index";
import { kaspadNetworkFlags } from "../src/orchestrator/args";
import type { KaspaNodeConfig, KaspaNodeRuntimeConfig } from "../src/orchestrator/types";

// MAINNET-PATH-AUDIT MB-01 (2026-12-02): rusty-kaspad without a network flag runs MAINNET. The exported native launcher
// used to pass no flag for simnet, every mainnet spelling and any unknown name; it now names the network explicitly or
// refuses before anything is created or spawned.

const MAINNET_SPELLINGS = ["mainnet", "Mainnet", "MAINNET", "mainnet-1", "kaspa", "kaspa-mainnet", " mainnet "];
const UNKNOWN_NAMES = ["", "foo", "simnet2", "testnet-x", "testnet-10-x", "local", "simulated", "devnet-1"];

let tmp = "";
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hk-native-kaspad-guard-"));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const runtimeFor = (network: string): KaspaNodeRuntimeConfig => ({
  network: network as any,
  binaryPath: "kaspad",
  dataDir: path.join(tmp, "data"),
  pidFile: path.join(tmp, "data", "kaspad.pid"),
  logFile: path.join(tmp, "data", "kaspad.log"),
  configFile: path.join(tmp, "data", "hardkas-node.json"),
  rpcListen: "127.0.0.1:1",
  rpcUrl: "ws://127.0.0.1:1",
  args: []
});

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (e: any) {
    return e?.code;
  }
};

describe("MB-01 · native kaspad network flags", () => {
  it("names every supported network explicitly", () => {
    expect(kaspadNetworkFlags("simnet")).toEqual(["--simnet"]);
    expect(kaspadNetworkFlags("devnet")).toEqual(["--devnet"]);
    expect(kaspadNetworkFlags("testnet-10")).toEqual(["--testnet", "--netsuffix=10"]);
    expect(kaspadNetworkFlags("testnet-11")).toEqual(["--testnet", "--netsuffix=11"]);
    expect(kaspadNetworkFlags("testnet")).toEqual(["--testnet"]);
  });

  it("puts the network flag into buildKaspadArgs (simnet no longer runs flagless, i.e. mainnet)", () => {
    const args = buildKaspadArgs({ network: "simnet" } as KaspaNodeConfig, runtimeFor("simnet"));
    expect(args).toContain("--simnet");
    expect(args.some((a) => a === "--testnet" || a === "--devnet")).toBe(false);
  });

  it.each(MAINNET_SPELLINGS)("refuses the mainnet spelling %j with MAINNET_CONNECTION_DISABLED", (network) => {
    expect(codeOf(() => kaspadNetworkFlags(network))).toBe("MAINNET_CONNECTION_DISABLED");
    expect(codeOf(() => buildKaspadArgs({ network } as any, runtimeFor(network)))).toBe("MAINNET_CONNECTION_DISABLED");
  });

  it.each(UNKNOWN_NAMES)("refuses the unknown network %j with NODE_NETWORK_UNSUPPORTED", (network) => {
    expect(codeOf(() => kaspadNetworkFlags(network))).toBe("NODE_NETWORK_UNSUPPORTED");
  });

  it("refuses a missing or non-string network", () => {
    expect(codeOf(() => kaspadNetworkFlags(undefined))).toBe("NODE_NETWORK_UNSUPPORTED");
    expect(codeOf(() => kaspadNetworkFlags(10 as any))).toBe("NODE_NETWORK_UNSUPPORTED");
  });
});

describe("MB-01 · startKaspaNode refuses before anything is created or spawned", () => {
  it.each([
    ["mainnet", "MAINNET_CONNECTION_DISABLED"],
    ["kaspa-mainnet", "MAINNET_CONNECTION_DISABLED"],
    ["foo", "NODE_NETWORK_UNSUPPORTED"]
  ])("network %j → %s, no data directory", async (network, code) => {
    const dataDir = path.join(tmp, `start-${network}`);
    await expect(
      startKaspaNode({ network: network as any, dataDir, binaryPath: path.join(tmp, "no-such-kaspad") })
    ).rejects.toMatchObject({ code });
    expect(fs.existsSync(dataDir)).toBe(false);
  });
});
