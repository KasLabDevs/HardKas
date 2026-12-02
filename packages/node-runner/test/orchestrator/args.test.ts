import { describe, it, expect } from "vitest";
import { CANONICAL_LOCALNET, defaultRpcListen } from "@hardkas/core";
import { buildKaspadArgs } from "../../src/orchestrator/args";
import { resolveRuntimeConfig } from "../../src/orchestrator/paths";
import type { KaspaNodeConfig } from "../../src/orchestrator/types";

describe("node-orchestrator args", () => {
  it("should add --devnet for devnet network", () => {
    const config: KaspaNodeConfig = { network: "devnet" };
    const runtime = resolveRuntimeConfig(config);
    const args = buildKaspadArgs(config, runtime);
    expect(args).toContain("--devnet");
    expect(args).not.toContain("--testnet");
  });

  it("should add --testnet and --netsuffix for testnet-10", () => {
    const config: KaspaNodeConfig = { network: "testnet-10" };
    const runtime = resolveRuntimeConfig(config);
    const args = buildKaspadArgs(config, runtime);
    expect(args).toContain("--testnet");
    expect(args).toContain("--netsuffix=10");
  });

  it("should add --testnet and --netsuffix for testnet-12", () => {
    const config: KaspaNodeConfig = { network: "testnet-12" };
    const runtime = resolveRuntimeConfig(config);
    const args = buildKaspadArgs(config, runtime);
    expect(args).toContain("--testnet");
    expect(args).toContain("--netsuffix=12");
  });

  // MAINNET-PATH-AUDIT MB-01: kaspad without a network flag runs mainnet. This case used to pin exactly that (no flag
  // for mainnet); a mainnet node is now refused before any argument is built, and simnet names its own flag.
  it("refuses mainnet (MAINNET_CONNECTION_DISABLED) instead of building flagless (= mainnet) arguments", () => {
    const config: KaspaNodeConfig = { network: "mainnet" };
    const runtime = resolveRuntimeConfig(config);
    expect(() => buildKaspadArgs(config, runtime)).toThrow(expect.objectContaining({ code: "MAINNET_CONNECTION_DISABLED" }));
  });

  it("should add --simnet for simnet", () => {
    const config: KaspaNodeConfig = { network: "simnet" };
    const runtime = resolveRuntimeConfig(config);
    const args = buildKaspadArgs(config, runtime);
    expect(args).toContain("--simnet");
    expect(args).not.toContain("--testnet");
    expect(args).not.toContain("--devnet");
  });

  it("should add --utxoindex if enabled", () => {
    const config: KaspaNodeConfig = { network: "devnet", enableUtxoIndex: true };
    const runtime = resolveRuntimeConfig(config);
    const args = buildKaspadArgs(config, runtime);
    expect(args).toContain("--utxoindex");
  });

  it("should reflect custom rpcListen in args", () => {
    const config: KaspaNodeConfig = { network: "devnet", rpcListen: "0.0.0.0:1234" };
    const runtime = resolveRuntimeConfig(config);
    const args = buildKaspadArgs(config, runtime);
    expect(args).toContain("--rpclisten-json=0.0.0.0:1234");
  });

  it("defaults the RPC listen address to the SDK's port (the canonical localnet for simnet)", () => {
    // The former table sent devnet to 18310; the SDK's devnet default is 18610.
    expect(resolveRuntimeConfig({ network: "devnet" }).rpcListen).toBe(defaultRpcListen("devnet"));
    expect(resolveRuntimeConfig({ network: "mainnet" }).rpcListen).toBe("127.0.0.1:18110");
    expect(resolveRuntimeConfig({ network: "simnet" }).rpcUrl).toBe(`ws://${CANONICAL_LOCALNET.host}:${CANONICAL_LOCALNET.ports.jsonRpc}`);
  });
});
