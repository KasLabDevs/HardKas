import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JsonWrpcKaspaClient } from "@hardkas/kaspa-rpc";
import { Hardkas } from "../src/index.js";

describe("HardkasOptions.rpcUrl", () => {
  let ws: string;

  beforeEach(() => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-rpc-url-"));
  });

  afterEach(() => {
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it("uses explicit rpcUrl on testnet-10 (with allowPublic) and simnet without requiring config entry", async () => {
    const tn10 = await Hardkas.open({
      cwd: ws,
      autoBootstrap: true,
      network: "testnet-10",
      rpcUrl: "wss://vector-10.kaspa.green/kaspa/testnet-10/wrpc/json",
      policy: { allowPublic: true }
    });
    try {
      expect(tn10.rpc).toBeInstanceOf(JsonWrpcKaspaClient);
      expect((tn10.rpc as any).url).toBe("wss://vector-10.kaspa.green/kaspa/testnet-10/wrpc/json");
    } finally {
      await tn10.close();
    }

    const sim = await Hardkas.open({
      cwd: ws,
      autoBootstrap: true,
      network: "simnet",
      rpcUrl: "ws://127.0.0.1:19210"
    });
    try {
      expect(sim.rpc).toBeInstanceOf(JsonWrpcKaspaClient);
      expect((sim.rpc as any).url).toBe("ws://127.0.0.1:19210");
    } finally {
      await sim.close();
    }
  });

  it("opens mainnet read-only with explicit wss rpcUrl and enforces TLS (MB-06) while keeping signing refused in Phase 1", async () => {
    await expect(
      Hardkas.open({
        cwd: ws,
        autoBootstrap: true,
        network: "mainnet",
        rpcUrl: "ws://mainnet.example.invalid:16110",
        policy: { allowPublic: true }
      })
    ).rejects.toMatchObject({ code: "INSECURE_TRANSPORT_FORBIDDEN" });

    const main = await Hardkas.open({
      cwd: ws,
      autoBootstrap: true,
      network: "mainnet",
      rpcUrl: "wss://mainnet.example.invalid/wrpc",
      policy: { allowPublic: true }
    });
    try {
      expect(main.rpc).toBeInstanceOf(JsonWrpcKaspaClient);
      expect((main.rpc as any).url).toBe("wss://mainnet.example.invalid/wrpc");
      await expect(main.tx.sign({ schema: "hardkas.txPlan", networkId: "mainnet", mode: "rpc", inputs: [], outputs: [] } as any)).rejects.toMatchObject({
        code: "MAINNET_SIGNING_DISABLED"
      });
    } finally {
      await main.close();
    }
  });

  it("refuses malformed rpcUrl and explicit rpcUrl on simulated target", async () => {
    await expect(
      Hardkas.open({ cwd: ws, autoBootstrap: true, network: "simnet", rpcUrl: "not-a-valid-url" })
    ).rejects.toMatchObject({ code: "NETWORK_ENDPOINT_INVALID" });

    await expect(
      Hardkas.open({ cwd: ws, autoBootstrap: true, network: "simulated", rpcUrl: "ws://127.0.0.1:18210" })
    ).rejects.toMatchObject({ code: "ENDPOINT_ON_SIMULATOR" });
  });
});
