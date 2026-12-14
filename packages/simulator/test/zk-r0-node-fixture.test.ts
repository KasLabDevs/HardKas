import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { simMempoolTarget } from "./helpers/mempool-scenario.js";
import { runZkR0Scenario, r0Fixture } from "./helpers/zk-r0-scenario.js";
import { r0SuccinctVerifierAvailable, verifyR0Succinct } from "../src/script/r0-succinct.js";

/*
 * Hermetic OpZkPrecompile tag 0x21 (RISC Zero succinct receipt) parity with rusty-kaspad v2.1.0: the scenario of
 * helpers/zk-r0-scenario.ts runs on the simulator and its log must equal the log an isolated simnet node produced for
 * the same transactions, recorded in test/fixtures/rusty-kaspad-v2.1.0-simnet-zk-r0-succinct.json: 32 spends of a P2SH
 * lock whose redeem script is the opcode (3 accepted and paid: rusty-kaspa's own receipt, version 1 at the
 * script-unit boundary and version 0 at the sig-op boundary; 29 rejected with the node's exact text: metering, stack,
 * every parse error, the claim / image id / journal / control bindings, corrupted seals), the template and the mined
 * result. The verdicts come from the verifier module (wasm/risc0-succinct-verifier.wasm). The live twin is
 * zk-r0.simnet.test.ts.
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures", "rusty-kaspad-v2.1.0-simnet-zk-r0-succinct.json"), "utf8")
);

const hex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

describe("OpZkPrecompile 0x21 parity with a recorded rusty-kaspad v2.1.0 simnet node (hermetic)", () => {
  it("the verifier module is shipped and verifies rusty-kaspa's receipt", () => {
    expect(r0SuccinctVerifierAvailable()).toBe(true);
    const f = r0Fixture();
    const items = [f.claim, f.controlIndex, f.controlDigests, f.seal, f.journal, f.imageId, f.controlId, f.hashfn].map(hex);
    expect(verifyR0Succinct(items)).toEqual({ ok: true });
    items[5]![0]! ^= 1;
    expect(verifyR0Succinct(items)).toEqual({ ok: false, error: "Verification failed" });
  });

  it("without the module, a 0x21 spend fails closed", async () => {
    vi.resetModules();
    vi.doMock("node:fs", async (orig) => {
      const real = await orig<typeof import("node:fs")>();
      return { ...real, existsSync: (p: fs.PathLike) => (String(p).endsWith("risc0-succinct-verifier.wasm") ? false : real.existsSync(p)) };
    });
    try {
      const { verifyR0Succinct: verifyMissing } = await import("../src/script/r0-succinct.js");
      const { verifyZk, ZkPrecompileError, ZK_TAG_R0_SUCCINCT } = await import("../src/script/zk-precompile.js");
      expect(verifyMissing(new Array(8).fill(new Uint8Array()))).toEqual({ ok: false, unavailable: true });
      const f = r0Fixture();
      const items = [f.claim, f.controlIndex, f.controlDigests, f.seal, f.journal, f.imageId, f.controlId, f.hashfn].map(hex);
      const stack = { pop: () => items.pop()!, popRaw: (n: number) => items.splice(items.length - n, n), popI32s: () => [] };
      let caught: unknown;
      try {
        verifyZk(ZK_TAG_R0_SUCCINCT, stack, () => {}, () => undefined);
      } catch (e) {
        caught = e;
      }
      // the VM turns kind "unsupported" into SCRIPT_UNSUPPORTED_OPCODE: the spend is refused, never accepted
      expect(caught).toBeInstanceOf(ZkPrecompileError);
      expect((caught as InstanceType<typeof ZkPrecompileError>).kind).toBe("unsupported");
      expect((caught as Error).message).toContain("risc0-succinct-verifier.wasm is missing");
    } finally {
      vi.doUnmock("node:fs");
      vi.resetModules();
    }
  });

  it("the simulator's log equals the node's, record by record", async () => {
    const sim = simMempoolTarget(false);
    let log: unknown[];
    try {
      log = await runZkR0Scenario(sim);
    } finally {
      await sim.close();
    }
    const recorded: unknown[] = fixture.log;
    expect(recorded.length).toBeGreaterThan(35);
    expect(recorded.filter((r: any) => r.ok === true && r.tag !== "FUND").length).toBe(3);
    for (let i = 0; i < recorded.length; i++) expect(log[i]).toEqual(recorded[i]);
    expect(log.length).toBe(recorded.length);
  }, 120_000);
});
