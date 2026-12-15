import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1 · `hardkas tx plan` on mainnet goes to the SDK's planner (the one that records a plan as authored
// here). The CLI's runner reaches the SDK through "@hardkas/sdk": in this file, its sources. Nothing here sends; the
// console device is the test's all the same, so a regression that reached the question could never ask a person.
vi.mock("../../sdk/src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("../../sdk/test/helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("@hardkas/sdk", async () => await import("../../sdk/src/index.js"));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { loadHardkasConfig } from "@hardkas/config";
import { isAuthoredPlan } from "@hardkas/sdk";
import { runTxPlan } from "../src/runners/tx-plan-runner.js";
import { mainnetAddressOf, makeMainnetWorkspace, randomKey, startMainnetStandIn, type MainnetStandIn } from "../../sdk/test/helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// The CLI's own refusals around a mainnet plan, decided before anything connects: `--provider simulated` (a mainnet plan
// reads mainnet's node), `--assumption-level` (the planner records the network it reads), a `--change` other than the
// payer (a mainnet send refuses one: TX_CHANGE_NOT_PAYER), and a payer or recipient of another network. Then the control:
// the same payment without them is planned by the SDK's planner on the stand-in node, recorded as authored here. The
// "mainnet node" is a loopback stand-in that says it is mainnet; nothing leaves this machine, nothing is funded.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let node: MainnetStandIn;
let workspace: string;
let config: any;
let payer: string;
let recipient: string;

beforeAll(async () => {
  loadManagedKaspaWasmSync();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-mainnet-plan-authored-"));
  tmpDirs.push(authored);
  // the plans this test makes are recorded in its own directory, never in the HardKAS home of whoever runs it
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
  node = await startMainnetStandIn();
  workspace = makeMainnetWorkspace(node.url, tmpDirs);
  config = (await loadHardkasConfig({ workspaceRoot: workspace })).config;
  payer = mainnetAddressOf(randomKey());
  recipient = mainnetAddressOf(randomKey());
});

afterAll(async () => {
  await node?.close();
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const plan = (extra: Record<string, unknown> = {}) =>
  runTxPlan({ from: payer, to: recipient, amount: "1", networkId: "mainnet", provider: "auto", config, workspaceRoot: workspace, ...extra } as any);

async function refusalOf(p: Promise<unknown>): Promise<{ code?: string; exitCode?: number; message: string } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e: any) {
    return { code: e?.code, exitCode: e?.exitCode, message: String(e?.message ?? e) };
  }
}

describe("MAINNET-ONE-DOOR-1 · hardkas tx plan on mainnet: the CLI's own refusals, before anything connects", () => {
  it("--provider simulated, --assumption-level, a --change other than the payer, a payer or a recipient of another network: refused; nothing connected, nothing planned", async () => {
    const testnetAddress = String(new (loadManagedKaspaWasmSync() as any).PrivateKey(randomKey()).toAddress("testnet-10").toString());
    const other = mainnetAddressOf(randomKey());
    const before = { connections: node.state.connections, methods: node.methods.length };
    const cases: Array<[string, Record<string, unknown>, string, RegExp]> = [
      ["--provider simulated", { provider: "simulated" }, "PROVIDER_CONFLICT", /^A mainnet plan reads mainnet's node: --provider simulated cannot plan it\. Nothing was planned\.$/],
      ["--assumption-level", { assumptionLevel: "simnet" }, "TX_PLAN_USAGE", /--assumption-level is not available for a mainnet plan.*Nothing was planned\.$/],
      ["--change elsewhere", { changeAddress: other }, "TX_CHANGE_NOT_PAYER", new RegExp(`--change ${other} \\(${other}\\) is not the payer's address \\(${payer}\\).*Omit --change\\. Nothing was planned\\.$`)],
      // an address of another network is refused by the account resolver itself, before any account check
      ["a testnet payer", { from: testnetAddress }, "NETWORK_ADDRESS_MISMATCH", /does not match the expected prefix 'kaspa:' for network 'mainnet'/],
      ["a testnet recipient", { to: testnetAddress }, "NETWORK_ADDRESS_MISMATCH", /does not match the expected prefix 'kaspa:' for network 'mainnet'/],
      ["a testnet change address", { changeAddress: testnetAddress }, "NETWORK_ADDRESS_MISMATCH", /does not match the expected prefix 'kaspa:' for network 'mainnet'/]
    ];
    for (const [label, extra, code, message] of cases) {
      const refused = await refusalOf(plan(extra));
      expect(refused?.code, `${label}: ${refused?.message}`).toBe(code);
      expect(refused!.message, label).toMatch(message);
    }
    // the usage refusals keep the CLI's usage exit code
    expect((await refusalOf(plan({ provider: "simulated" })))?.exitCode).toBe(2);
    expect((await refusalOf(plan({ assumptionLevel: "simnet" })))?.exitCode).toBe(2);
    expect({ connections: node.state.connections, methods: node.methods.length }).toEqual(before);
    expect(fs.existsSync(path.join(workspace, ".hardkas", "artifacts"))).toBe(false);
  });

  it("control: the same payment without them is planned by the SDK's planner on the node, recorded as authored on this computer; the change goes back to the payer, also when --change names the payer", async () => {
    const made: any = await plan();
    expect(made.networkId).toBe("mainnet");
    expect(made.from.address).toBe(payer);
    expect(made.change?.address).toBe(payer);
    expect(made.outputs.map((o: any) => [o.address, String(o.amountSompi)])).toEqual([[recipient, "100000000"]]);
    expect(isAuthoredPlan(made)).toBe(true);
    expect(node.state.connections).toBeGreaterThan(0);
    const named: any = await plan({ changeAddress: payer });
    expect(named.change?.address).toBe(payer);
    expect(isAuthoredPlan(named)).toBe(true);
    expect(node.submits()).toBe(0);
  });
});
