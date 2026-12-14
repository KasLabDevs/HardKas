import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const scriptPath = path.resolve(import.meta.dirname, "../../../scripts/live-mainnet-phase1-check.mjs");

describe("scripts/live-mainnet-phase1-check.mjs (fail-closed validation)", () => {
  it("prints usage and exits 0 on --help", () => {
    const r = spawnSync(process.execPath, [scriptPath, "--help"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--url wss://<node>");
  });

  it("refuses missing --url with MAINNET_URL_REQUIRED", () => {
    const r = spawnSync(process.execPath, [scriptPath, "--json"], {
      encoding: "utf8",
      env: { ...process.env, HARDKAS_MAINNET_RPC_URL: "" }
    });
    expect(r.status).toBe(2);
    const body = JSON.parse(r.stdout);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("MAINNET_URL_REQUIRED");
  });

  it("refuses plaintext ws:// on remote hosts with PLAINTEXT_MAINNET_FORBIDDEN", () => {
    const r = spawnSync(process.execPath, [scriptPath, "--url", "ws://public.example.com:16110", "--json"], {
      encoding: "utf8"
    });
    expect(r.status).toBe(2);
    const body = JSON.parse(r.stdout);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("PLAINTEXT_MAINNET_FORBIDDEN");
  });

  it("refuses non-mainnet --address prefix with MAINNET_ADDRESS_INVALID", () => {
    const r = spawnSync(
      process.execPath,
      [
        scriptPath,
        "--url",
        "wss://public.example.com",
        "--address",
        "kaspatest:qpzpfcd2x7dk5e0j96z4c0j50n6q8s4q30q3x02q0p",
        "--json"
      ],
      { encoding: "utf8" }
    );
    expect(r.status).toBe(2);
    const body = JSON.parse(r.stdout);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("MAINNET_ADDRESS_INVALID");
  });
});
