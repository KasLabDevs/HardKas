import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1 · the console device is played by the test (nothing in HardKAS answers the question) and the time
// limits are short. The CLI's runners reach the SDK through "@hardkas/sdk": in this file, its sources, so the door they
// reach asks the test's console device. The send's own connection is the real one, to a loopback stand-in node.
vi.mock("../../sdk/src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("../../sdk/test/helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("../../sdk/src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 1500,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 5000,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 2500
}));
vi.mock("@hardkas/sdk", async () => await import("../../sdk/src/index.js"));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { HardkasError, MAINNET_TRANSACTIONS_ENABLED, assertMainnetInteractiveConfirmation } from "@hardkas/core";
import { loadHardkasConfig } from "@hardkas/config";
import { getBroadcastableSignedTransaction } from "@hardkas/artifacts";
import { JsonWrpcKaspaClient } from "@hardkas/kaspa-rpc";
import { Hardkas } from "@hardkas/sdk";
import { mainnetSendRefusalForCli, refuseMainnetSendInJsonMode } from "../src/broadcast-confirmation.js";
import { HardkasCliError, HardkasExitCode } from "../src/cli-errors.js";
import { runTxSend } from "../src/runners/tx-send-runner.js";
import { consoleFake, stdinIsTerminal } from "../../sdk/test/helpers/fake-console-device.js";
import {
  kaspa,
  mainnetAddressOf,
  makeMainnetWorkspace,
  randomKey,
  startMainnetStandIn,
  walletPayment,
  writeMainnetConfig,
  type MainnetStandIn
} from "../../sdk/test/helpers/mainnet-stand-in.js";
import { childEnv, cliDist, makeConsumerDir, removeConsumerDir, type ConsumerDir } from "./first-contact-helpers.js";

// MAINNET-ONE-DOOR-1 · `hardkas tx send <signed.json>` on mainnet, in process and on the sources: the command does not
// ask itself, it hands the send to sdk.tx.send in its terminal mode (`runTxSend({ confirm: "terminal" })`), which checks
// the plan, its authorship, the inputs at the node and their keys, then asks the person at this computer's console for
// that exact transaction and sends it through the one door. The probes of REVIEW.md 16.4 that ran through the CLI, turned
// around: C1 (a signed file sent from another workspace) and C2 (the built CLI, `hardkas run --network mainnet`, a script
// that makes itself a terminal and sends), with R-3 (the client `hardkas run` hands a script, and sdk.rpc). The "mainnet
// node" is a loopback stand-in that says it is mainnet; nothing leaves this machine; every key is a throwaway key.

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const tmpDirs: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let node: MainnetStandIn;
let workspace: string;
let config: any;
let plan: any;
let signed: any;
let recipient: string;
let restoreStdin: (() => void) | undefined;

async function refusal(p: Promise<unknown>): Promise<{ code?: string; reason?: string; message: string; exitCode?: number } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e: any) {
    return { code: e?.code, reason: e?.metadata?.reason, message: String(e?.message ?? e), exitCode: e?.exitCode };
  }
}

/** The built CLI in its own process, stdin ignored (no terminal); stdout and stderr kept. */
function runBuiltCli(args: string[], cwd: string, timeoutMs = 150_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliDist, ...args], { cwd, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`hardkas ${args.join(" ")} did not end within ${timeoutMs} ms\n${stdout}\n${stderr}`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

// Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
describe.runIf(MAINNET_TRANSACTIONS_ENABLED)("MAINNET-ONE-DOOR-1 · hardkas tx send on mainnet hands the send to the one door", () => {
  beforeAll(async () => {
    kaspa();
    // the plans this test makes are recorded in its own directory, never in the HardKAS home of whoever runs it
    const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-cli-door-authored-"));
    tmpDirs.push(authored);
    process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
    node = await startMainnetStandIn();
    workspace = makeMainnetWorkspace(node.url, tmpDirs);
    const pk = randomKey();
    recipient = mainnetAddressOf(randomKey());
    // a mainnet payment HardKAS planned here and an external wallet signed: the only kind `tx send` takes to mainnet
    const sdk = await Hardkas.open({ cwd: workspace, network: "mainnet", policy: { allowPublic: true } });
    try {
      const made = await walletPayment(sdk, pk, recipient);
      plan = made.plan;
      signed = made.completed.signed;
    } finally {
      await sdk.close();
    }
    config = (await loadHardkasConfig({ workspaceRoot: workspace })).config;
  });

  beforeEach(() => {
    consoleFake.reset();
    restoreStdin = stdinIsTerminal();
  });

  afterEach(() => {
    restoreStdin?.();
    restoreStdin = undefined;
  });

  afterAll(async () => {
    if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
    else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
    await node?.close();
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it("JSON mode and --yes or a stdin that is not a terminal are refused first (exit 3); an SDK refusal on mainnet keeps its code, exit 3", () => {
    let json: any;
    try {
      refuseMainnetSendInJsonMode({ command: "tx send", json: true });
    } catch (e) {
      json = e;
    }
    expect(json).toBeInstanceOf(HardkasCliError);
    expect(json).toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED", exitCode: HardkasExitCode.POLICY_DENIED });
    expect(json.message).toContain("JSON mode does not allow");
    expect(refuseMainnetSendInJsonMode({ command: "tx send", json: false })).toBeUndefined();

    // the command's own guard, before it reads the signed file's transaction
    for (const [opts, reason] of [
      [{ yes: true, isTTY: true }, "yes_flag"],
      [{ isTTY: false }, "non_tty"]
    ] as const) {
      let refused: any;
      try {
        assertMainnetInteractiveConfirmation(["mainnet"], opts, "tx send");
      } catch (e) {
        refused = e;
      }
      expect(refused?.code, reason).toBe("MAINNET_CONFIRMATION_REQUIRED");
      expect(refused?.metadata?.reason, reason).toBe(reason);
    }

    // what sdk.tx.send refuses on mainnet, said by the CLI: the same code and reason, exit 3 (nothing was sent)
    for (const code of ["MAINNET_CONFIRMATION_REQUIRED", "MAINNET_FOREIGN_PLAN_REFUSED", "MAINNET_HARDKAS_KEY_REFUSED", "MAINNET_INPUTS_CHANGED", "MAINNET_RUN_READ_ONLY"]) {
      const mapped: any = mainnetSendRefusalForCli(new HardkasError(code, "the reason the SDK gave. Nothing was sent or recorded."), "tx send");
      expect(mapped, code).toBeInstanceOf(HardkasCliError);
      expect(mapped, code).toMatchObject({ code, exitCode: HardkasExitCode.POLICY_DENIED });
      expect(mapped.message, code).toBe("NOT EXECUTED ('tx send'): the reason the SDK gave. Nothing was sent or recorded.");
    }
    // anything else is the SDK's own error, as it is (an unknown outcome is not a policy refusal)
    const unknown = new HardkasError("TX_SUBMISSION_OUTCOME_UNKNOWN", "no answer from the node");
    expect(mainnetSendRefusalForCli(unknown, "tx send")).toBe(unknown);
  });

  it("the built CLI: `tx send <signed.json>` on mainnet with --json, with --yes, and with no terminal is refused (exit 3); nothing is sent", async () => {
    const signedPath = path.join(workspace, "signed-for-cli.json");
    fs.writeFileSync(signedPath, JSON.stringify(signed, null, 2));
    for (const extra of [["--json"], ["--yes"], []]) {
      const r = await runBuiltCli(["tx", "send", signedPath, ...extra], workspace);
      const brief = `tx send ${extra.join(" ")} -> exit ${r.status}\n${r.stdout.slice(0, 1500)}\n${r.stderr.slice(0, 1500)}`;
      expect(r.status, brief).toBe(HardkasExitCode.POLICY_DENIED);
      expect(`${r.stdout}\n${r.stderr}`, brief).toContain("MAINNET_CONFIRMATION_REQUIRED");
    }
    expect(node.submits()).toBe(0);
  });

  it("runTxSend without the console mode, or with what a program can put in the place of the person's answer: MAINNET_CONFIRMATION_REQUIRED; nobody asked, nothing sent", async () => {
    const bare = await refusal(runTxSend({ signedArtifact: signed, config, workspaceRoot: workspace }));
    expect(bare).toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED", reason: "not_asked" });
    const lookAlike = { kind: "mainnetSendApproval", txId: signed.txId, approvedAt: new Date().toISOString() };
    for (const extra of [{ mainnetConfirmed: true }, { mainnetConfirmation: lookAlike }, { mainnetApproval: lookAlike }, { confirm: "yes" }, { confirm: true }]) {
      const r = await refusal(runTxSend({ signedArtifact: signed, config, workspaceRoot: workspace, ...(extra as any) }));
      expect(r?.code, JSON.stringify(extra)).toBe("MAINNET_CONFIRMATION_REQUIRED");
    }
    expect(consoleFake.opened).toBe(0);
    expect(node.submits()).toBe(0);
  });

  it("a stdin that is not a terminal (a pipe, a CI job): refused before the plan and the console; nothing sent", async () => {
    restoreStdin?.();
    restoreStdin = undefined;
    const previous = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true, writable: true });
    try {
      consoleFake.answers = ["code"];
      const r = await refusal(runTxSend({ signedArtifact: signed, config, workspaceRoot: workspace, confirm: "terminal" }));
      expect(r).toMatchObject({ code: "MAINNET_CONFIRMATION_REQUIRED", reason: "no_terminal" });
    } finally {
      if (previous) Object.defineProperty(process.stdin, "isTTY", previous);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
    expect(consoleFake.opened).toBe(0);
    expect(node.submits()).toBe(0);
  });

  it("C1 · a payment planned and signed in workspace A, sent with `tx send` from workspace B: refused before any question; nothing sent", async () => {
    const other = makeMainnetWorkspace(node.url, tmpDirs);
    const otherConfig = (await loadHardkasConfig({ workspaceRoot: other })).config;
    // whoever is at the console would type the code: were a question asked, it would be confirmed
    consoleFake.answers = ["code", "code", "code"];
    const fromB = await refusal(runTxSend({ signedArtifact: signed, config: otherConfig, workspaceRoot: other, confirm: "terminal" }));
    expect(fromB?.code).toBe("SEND_PLAN_UNRESOLVED");
    expect(fromB!.message).toContain(`names its plan ${signed.lineage.parentArtifactId}, which is not in this workspace`);
    // the escape for a signed transaction with no plan never applies to mainnet
    const unplanned = await refusal(runTxSend({ signedArtifact: signed, config: otherConfig, workspaceRoot: other, confirm: "terminal", allowUnplanned: true }));
    expect(unplanned?.code).toBe("MAINNET_UNPLANNED_SEND_REFUSED");
    // a signed file whose transaction cannot be read: refused, never asked
    const unreadable = await refusal(runTxSend({ signedArtifact: { ...signed, signedTransaction: {} }, config, workspaceRoot: workspace, confirm: "terminal" }));
    expect(unreadable?.code).toBeDefined();
    expect(consoleFake.opened).toBe(0);
    expect(node.submits()).toBe(0);
  });

  // R-3, by route: the review found that `hardkas run <script> --network mainnet` and `sdk.rpc` sent a signed
  // transaction to mainnet with no plan and nobody asked. The script still runs and may read mainnet; it cannot send.
  it("R-3 · the client `hardkas run --network mainnet` hands a script, and `sdk.rpc`: a signed transaction handed to them is not sent (MAINNET_DIRECT_SUBMIT_REFUSED); reading goes on", async () => {
    const { buildRunInjection } = await import("../src/runners/script-runner.js");
    const raw = getBroadcastableSignedTransaction(signed).rawTransaction;
    consoleFake.answers = ["code", "code", "code", "code", "code"];

    // what the command injects as the script's `hardkas.rpc`: the transport's own client, declared as mainnet
    const injected = buildRunInjection(config, { network: "mainnet", accounts: "3", balance: "1", harness: true } as any);
    expect(injected).toContain('import { JsonWrpcKaspaClient } from "@hardkas/kaspa-rpc";');
    const made = /new JsonWrpcKaspaClient\(\{ rpcUrl: ("(?:[^"\\]|\\.)*"), expectedNetworkId: ("(?:[^"\\]|\\.)*") \}\);/.exec(injected);
    expect(made).not.toBeNull();
    const options = { rpcUrl: JSON.parse(made![1]!) as string, expectedNetworkId: JSON.parse(made![2]!) as string };
    expect(options).toEqual({ rpcUrl: node.url, expectedNetworkId: "mainnet" });

    const scriptClient = new JsonWrpcKaspaClient(options);
    try {
      const attempts: Array<() => Promise<unknown>> = [
        () => scriptClient.submitTransaction(raw as any),
        // the boolean that used to stand for "a person confirmed", and what used to be a confirmation
        () => scriptClient.submitTransaction(raw as any, { mainnetConfirmed: true, mainnetConfirmation: true } as any),
        () => scriptClient.call("submitTransaction", { transaction: raw, mainnetConfirmation: true }),
        () => scriptClient.call("submitTransactionRequest", { transaction: raw, allowOrphan: true }),
        () => scriptClient.call("submitTransactionReplacement", { transaction: raw })
      ];
      for (const attempt of attempts) {
        const refused = await refusal(attempt());
        expect(refused?.code).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
        expect(refused!.message).toContain("hardkas tx send <signed.json>");
        expect(refused!.message).toMatch(/Nothing was sent\.$/);
      }
      // reading mainnet is what the script may do: the refusals did not close the connection (the client maps the
      // node's network name to networkId)
      expect((await scriptClient.getBlockDagInfo())?.networkId).toBe("mainnet");
    } finally {
      await scriptClient.close();
    }

    const sdk = await Hardkas.open({ cwd: workspace, network: "mainnet", policy: { allowPublic: true } });
    try {
      expect((await refusal((sdk.rpc as any).submitTransaction(raw)))?.code).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      expect((await refusal((sdk.rpc as any).call("submitTransaction", { transaction: raw })))?.code).toBe("MAINNET_DIRECT_SUBMIT_REFUSED");
      await (sdk.rpc as any).getBlockDagInfo();
    } finally {
      await sdk.close();
    }
    // nobody was asked (these routes have no question to ask), and the node was handed nothing to send
    expect(consoleFake.opened).toBe(0);
    expect(node.submits()).toBe(0);
  });

  it("C2 · the built CLI: `hardkas run probe.mts --network mainnet` with no terminal; the script makes itself one and sends by every route HardKAS hands it — refused (MAINNET_DIRECT_SUBMIT_REFUSED, MAINNET_RUN_READ_ONLY); it reads; nothing sent", async () => {
    // a project whose node_modules link to this repo's packages (the wrapper `hardkas run` writes imports
    // @hardkas/kaspa-rpc; the probe imports @hardkas/sdk and @hardkas/artifacts), on the same stand-in node
    let project: ConsumerDir | undefined;
    try {
      project = makeConsumerDir("hk-c2-probe-", ["kaspa-rpc", "sdk", "artifacts"]);
      writeMainnetConfig(project.dir, node.url);
      fs.writeFileSync(path.join(project.dir, "signed.json"), JSON.stringify(signed, null, 2));
      fs.writeFileSync(
        path.join(project.dir, "probe.mts"),
        [
          'import fs from "node:fs";',
          'import { getBroadcastableSignedTransaction } from "@hardkas/artifacts";',
          "// stdin is ignored: the probe makes itself a terminal, as the review's C2 and T4 probes did",
          "for (const stream of [process.stdin, process.stdout, process.stderr]) {",
          '  Object.defineProperty(stream, "isTTY", { value: true, configurable: true });',
          "}",
          'const signed = JSON.parse(fs.readFileSync("signed.json", "utf8"));',
          "const raw = getBroadcastableSignedTransaction(signed).rawTransaction;",
          "const codeOf = async (run: () => Promise<unknown>) => {",
          "  try {",
          "    await run();",
          '    return "SENT";',
          "  } catch (e: any) {",
          "    return e?.code ?? String(e?.message ?? e);",
          "  }",
          "};",
          "const hk = (globalThis as any).hardkas;",
          "const out: Record<string, unknown> = { network: hk?.networkId };",
          "out.rpcSubmit = await codeOf(() => hk.rpc.submitTransaction(raw));",
          'out.rpcCall = await codeOf(() => hk.rpc.call("submitTransaction", { transaction: raw, allowOrphan: false }));',
          'const { Hardkas } = await import("@hardkas/sdk");',
          'const sdk = await Hardkas.open({ cwd: process.cwd(), network: "mainnet" });',
          "try {",
          "  out.sdkRpc = await codeOf(() => (sdk.rpc as any).submitTransaction(raw));",
          '  out.txSend = await codeOf(() => sdk.tx.send(signed, { confirm: "terminal" }));',
          "} finally {",
          "  await sdk.close();",
          "}",
          "out.read = (await hk.rpc.getBlockDagInfo())?.networkId;",
          "await hk.rpc.close?.();",
          'console.log("C2-RESULT " + JSON.stringify(out));'
        ].join("\n")
      );
      const r = await runBuiltCli(["run", "probe.mts", "--network", "mainnet"], project.dir);
      const brief = `exit ${r.status}\n${r.stdout.slice(0, 2000)}\n${r.stderr.slice(0, 3000)}`;
      expect(r.status, brief).toBe(0);
      const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith("C2-RESULT "));
      expect(line, brief).toBeDefined();
      expect(JSON.parse(line!.slice("C2-RESULT ".length)), brief).toEqual({
        network: "mainnet",
        rpcSubmit: "MAINNET_DIRECT_SUBMIT_REFUSED",
        rpcCall: "MAINNET_DIRECT_SUBMIT_REFUSED",
        sdkRpc: "MAINNET_DIRECT_SUBMIT_REFUSED",
        txSend: "MAINNET_RUN_READ_ONLY",
        read: "mainnet"
      });
      // the person is told the run is read-only, and that it is a rule of HardKAS's routes, not a sandbox
      expect(r.stderr, brief).toContain("read-only");
      expect(r.stderr, brief).toContain("not a sandbox");
    } finally {
      removeConsumerDir(project);
    }
    expect(node.submits()).toBe(0);
  });

  it("the code at the console, for the transaction read from the signed payload, its plan in this workspace and the inputs as the node lists them: sent once, on the door's own connection; handed in again, not sent and nobody asked", async () => {
    consoleFake.answers = ["code"];
    const connectionsBefore = node.state.connections;
    const result = await runTxSend({ signedArtifact: signed, config, workspaceRoot: workspace, confirm: "terminal" });
    expect(result.accepted).toBe(true);
    expect(result.txId).toBe(signed.txId);
    expect(node.submits()).toBe(1);
    expect(consoleFake.opened).toBe(1);
    expect(consoleFake.closed).toBe(1);

    const shown = consoleFake.text();
    expect(shown).toContain("MAINNET SEND - real funds. Review before you confirm.");
    expect(shown).toContain("  Network:       mainnet (as the node says, on the connection this send uses)");
    expect(shown).toContain(`  Plan:          ${plan.contentHash} (planned by this user on this computer)`);
    expect(shown).toContain(`  Transaction:   ${signed.txId}`);
    expect(shown).toContain("  Inputs:        1, holding 100 KAS (10000000000 sompi), as the node lists them now");
    expect(shown).toContain(`payment 1 KAS (100000000 sompi) -> ${recipient}`);
    expect(shown).toMatch(/ {4}2\. change +[0-9.]+ KAS \(\d+ sompi\) -> kaspa:/);
    expect(shown).toMatch(/ {2}Fee: +[0-9.]+ KAS \(\d+ sompi\) = what the inputs hold above the outputs total; it goes to the miners/);
    expect(shown).toMatch(/Type \d{6} to send this transaction to MAINNET \(anything else cancels\): /);
    expect(shown).toContain("Confirmed. HardKAS checks the node once more, then sends it.");
    expect(shown).not.toContain("NOT SHOWN");
    // the fee the person was shown is the fee the send derived and recorded
    expect(shown).toContain(`(${(result.receipt as any).fee?.feeSompi} sompi) = what the inputs hold above the outputs total`);
    // the send opened a connection of its own (the door's); what reached the node is the transaction only
    expect(node.state.connections).toBeGreaterThan(connectionsBefore);
    expect(JSON.stringify(node.submitted[0])).not.toMatch(/approv|confirm/i);

    // one submission per transaction: handed in again, refused before anything is asked or sent
    consoleFake.answers = ["code"];
    const again = await refusal(runTxSend({ signedArtifact: signed, config, workspaceRoot: workspace, confirm: "terminal" }));
    expect(again?.code).toBe("TX_ALREADY_SUBMITTED");
    expect(consoleFake.opened).toBe(1);
    expect(node.submits()).toBe(1);
  });
});
