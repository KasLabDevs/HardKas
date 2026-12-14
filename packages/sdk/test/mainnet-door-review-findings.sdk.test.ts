import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

// MAINNET-ONE-DOOR-1: the console device is played by the test (nothing in HardKAS answers the question), and the time
// limits are short. The send's own connection is the real one (kaspa-wasm's RpcClient), to a loopback stand-in node.
vi.mock("../src/mainnet-door/console-device.js", async (importOriginal) => {
  const { fakeConsoleDeviceModule } = await import("./helpers/fake-console-device.js");
  return fakeConsoleDeviceModule(await importOriginal());
});
vi.mock("../src/mainnet-door/limits.js", () => ({
  MAINNET_QUESTION_TIMEOUT_MS: 1500,
  MAINNET_DOOR_CONNECT_TIMEOUT_MS: 5000,
  MAINNET_DOOR_REQUEST_TIMEOUT_MS: 2500
}));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { finalizeTxPlanIdentity } from "@hardkas/artifacts";
import { signTxPlanArtifact } from "@hardkas/accounts";
import {
  Hardkas,
  completeWalletPayment,
  connectBrowserWallet,
  isAuthoredPlan,
  prepareWalletPayment,
  recordAuthoredPlan,
  walletPaymentRequestOf
} from "../src/index.js";
import { isPlannerAuthoredPlan, plannerRecordedAt, recordPlanAuthoredHere } from "../src/plan-authorship.js";
import { consoleFake, stdinIsTerminal } from "./helpers/fake-console-device.js";
import {
  alterPlanCarefully,
  codeOf,
  fakeKaswareWindow,
  filesUnder,
  kaspa,
  keyAuthorizer,
  mainnetAddressOf,
  makeMainnetWorkspace,
  randomKey,
  startMainnetStandIn,
  walletPayment
} from "./helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// The review of MAINNET-ONE-DOOR-1 (2026-12-06), as permanent regression tests:
//  R1-2 · the mainnet send's double-payment rule asked when a plan was made from the plan's own `createdAt`, which is
//         not part of its identity: moved later (in the instance's memo of the plan, or in the file), a plan made before
//         another plan of the same payment went out with an unknown outcome was sent as one made after it.
//  R1-4 · a record written through the public `recordAuthoredPlan` counted on mainnet when the object handed to it did
//         not look like a mainnet plan (only the contentHash of one); and a plan whose network is mainnet could name an
//         address of another network.
// No node and no network: a loopback stand-in that says it serves mainnet; every key is a throwaway key made here.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const made: string[] = [];
const previousPlansDir = process.env.HARDKAS_AUTHORED_PLANS_DIR;
let restoreStdin: (() => void) | undefined;

beforeAll(() => {
  kaspa();
  const authored = fs.mkdtempSync(path.join(os.tmpdir(), "hk-door-authored-"));
  made.push(authored);
  process.env.HARDKAS_AUTHORED_PLANS_DIR = authored;
});
beforeEach(() => {
  consoleFake.reset();
  restoreStdin = stdinIsTerminal();
});
afterEach(() => {
  restoreStdin?.();
  restoreStdin = undefined;
});
afterAll(() => {
  if (previousPlansDir === undefined) delete process.env.HARDKAS_AUTHORED_PLANS_DIR;
  else process.env.HARDKAS_AUTHORED_PLANS_DIR = previousPlansDir;
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const openMainnet = (cwd: string) => Hardkas.open({ cwd, network: "mainnet", policy: { allowPublic: true } });

/** A payment plan's request, signed by the stand-in KasWare with `pk`, completed by HardKAS (the browser wallet route). */
async function signedByTheWallet(sdk: any, pk: string, plan: any, request: any) {
  const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: fakeKaswareWindow(pk, mainnetAddressOf(pk)) });
  const walletSigned = await session.signTransaction(request);
  return completeWalletPayment(sdk, { plan, request, returned: walletSigned.returned });
}

/** The files of the workspace's store that hold the plan with this contentHash. */
function planFilesOf(ws: string, contentHash: string): string[] {
  const root = path.join(ws, ".hardkas");
  return filesUnder(root)
    .map((f) => path.join(root, f))
    .filter((f) => {
      if (!f.endsWith(".json")) return false;
      try {
        const a = JSON.parse(fs.readFileSync(f, "utf8"));
        return a?.contentHash === contentHash && typeof a?.schema === "string" && /plan/i.test(a.schema);
      } catch {
        return false;
      }
    });
}

describe("R1-2 · on mainnet the send asks when HardKAS's planner recorded the plan, never the plan's own createdAt", () => {
  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("a plan made before another plan of the same payment went out with an unknown outcome stays refused (PAYMENT_OUTCOME_UNRESOLVED) with its createdAt moved later, in the instance's memo or in the file; a plan made after it, with the explicit statement, reaches the node", async () => {
    const node = await startMainnetStandIn({ submit: "silent" });
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const recipient = mainnetAddressOf(randomKey());
    let sdk: any = await openMainnet(ws);
    try {
      // two plans of one payment, both made now: A, and B at another fee rate (another transaction; below 100 sompi/g a
      // plan pays the relay minimum, so the rate is above it)
      const a = await walletPayment(sdk, pk, recipient);
      const plannedB = await prepareWalletPayment(sdk, { address: sender, to: recipient, amount: "1", feeRate: 150n });
      const b: any = await signedByTheWallet(sdk, pk, plannedB.plan, plannedB.request);
      expect(b.txId).not.toBe(a.completed.txId);
      const planB = (plannedB.plan as any).contentHash as string;

      // A goes out; the stand-in never answers: its outcome is unknown, and recorded
      consoleFake.answers = ["code"];
      expect(await codeOf(() => sdk.tx.send(a.completed.signed, { confirm: "terminal" }))).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
      expect([node.submits(), consoleFake.opened]).toEqual([1, 1]);

      // B was planned before A went out: the same payment, maybe paid already → refused before anything is asked
      expect(await codeOf(() => sdk.tx.send(b.signed, { confirm: "terminal" }))).toBe("PAYMENT_OUTCOME_UNRESOLVED");

      // B's createdAt moved later in the instance's memo of the plan (createdAt is not part of the plan's identity)
      const later = new Date(Date.now() + 3_600_000).toISOString();
      const memo: any = await sdk.artifacts.read({ artifact: planB });
      expect(Reflect.set(memo, "createdAt", later)).toBe(true);
      expect((await sdk.artifacts.read({ artifact: planB })).createdAt).toBe(later);
      expect(await codeOf(() => sdk.tx.send(b.signed, { confirm: "terminal" }))).toBe("PAYMENT_OUTCOME_UNRESOLVED");

      // and in the file, read by a new instance: the plan still verifies under its contentHash, and is still refused
      await sdk.close();
      const files = planFilesOf(ws, planB);
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        fs.chmodSync(f, 0o644);
        fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), createdAt: later }, null, 2));
      }
      sdk = await openMainnet(ws);
      expect((await sdk.artifacts.read({ artifact: planB })).createdAt).toBe(later);
      expect(await codeOf(() => sdk.tx.send(b.signed, { confirm: "terminal" }))).toBe("PAYMENT_OUTCOME_UNRESOLVED");
      expect([node.submits(), consoleFake.opened]).toEqual([1, 1]);

      // control: the time the rule reads is the planner's record (with none, every open outcome would refuse the send).
      // A plan of the same payment made after A went out, with the caller's explicit statement, passes the rule, is
      // asked about and reaches the node (which again never answers)
      const planC: any = await sdk.tx.plan({ from: sender, to: recipient, amount: "1", feeRate: 200n, allowNewPaymentAfterUnknown: true } as any);
      expect(Date.parse(plannerRecordedAt(planC)!)).toBeGreaterThan(Date.parse(plannerRecordedAt(plannedB.plan)!));
      await sdk.artifacts.write(planC);
      const { request } = await walletPaymentRequestOf(sdk, planC);
      const c: any = await signedByTheWallet(sdk, pk, planC, request);
      expect(new Set([a.completed.txId, b.txId, c.txId]).size).toBe(3);
      consoleFake.answers = ["code"];
      expect(await codeOf(() => sdk.tx.send(c.signed, { confirm: "terminal" }))).toBe("TX_SUBMISSION_OUTCOME_UNKNOWN");
      expect([node.submits(), consoleFake.opened]).toEqual([2, 2]);
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});

describe("R1-4 · on mainnet only HardKAS's planner's record counts, and a plan names mainnet addresses only", () => {
  it("records: a caller's (recordAuthoredPlan) is this user's but never the planner's; a record whose origin was changed or removed is neither; the planner's carries the time it was made", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-authorship-origin-"));
    made.push(dir);
    const fileOf = (hash: string) => path.join(dir, hash.slice(0, 2), hash);
    const rewrite = (hash: string, edit: (r: any) => any) => fs.writeFileSync(fileOf(hash), JSON.stringify(edit(JSON.parse(fs.readFileSync(fileOf(hash), "utf8")))));
    const state = (p: unknown) => [isAuthoredPlan(p, dir), isPlannerAuthoredPlan(p, dir), plannerRecordedAt(p, dir)];

    const theirs = { contentHash: "12".repeat(32), planId: "plan-a", networkId: "testnet-10" };
    recordAuthoredPlan(theirs, dir);
    expect(state(theirs)).toEqual([true, false, undefined]);
    // relabelled as the planner's: the MAC covers the origin
    rewrite(theirs.contentHash, (r) => ({ ...r, origin: "hardkas-planner" }));
    expect(state(theirs)).toEqual([false, false, undefined]);

    const planned = { contentHash: "34".repeat(32), planId: "plan-b", networkId: "mainnet" };
    const before = Date.now();
    recordPlanAuthoredHere(planned, dir);
    const [authored, byPlanner, at] = state(planned);
    expect([authored, byPlanner]).toEqual([true, true]);
    expect(Date.parse(String(at))).toBeGreaterThanOrEqual(before - 1);
    expect(Date.parse(String(at))).toBeLessThanOrEqual(Date.now() + 1);
    // its origin removed, or not a string: neither
    const original = fs.readFileSync(fileOf(planned.contentHash), "utf8");
    rewrite(planned.contentHash, (r) => {
      delete r.origin;
      return r;
    });
    expect(state(planned)).toEqual([false, false, undefined]);
    fs.writeFileSync(fileOf(planned.contentHash), original);
    expect(state(planned).slice(0, 2)).toEqual([true, true]);
    rewrite(planned.contentHash, (r) => ({ ...r, origin: ["hardkas-planner"] }));
    expect(state(planned)).toEqual([false, false, undefined]);
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("a record made through the public recordAuthoredPlan for an altered mainnet plan (a decoy object carrying only its contentHash) is not the planner's: sign, the wallet route and the send refuse the plan (MAINNET_FOREIGN_PLAN_REFUSED), before any question", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const sdk: any = await openMainnet(ws);
    try {
      const { plan } = await prepareWalletPayment(sdk, { address: sender, to: mainnetAddressOf(randomKey()), amount: "1" });
      const altered = alterPlanCarefully(plan, mainnetAddressOf(randomKey()), 25_00000000n);
      expect(await codeOf(() => recordAuthoredPlan(altered))).toBe("MAINNET_PLAN_AUTHORSHIP_REFUSED");
      // the decoy: nothing in it looks like mainnet, and the record is keyed by the contentHash alone
      recordAuthoredPlan({ contentHash: altered.contentHash, planId: altered.planId, networkId: "testnet-10" });
      expect([isAuthoredPlan(altered), isPlannerAuthoredPlan(altered), plannerRecordedAt(altered)]).toEqual([true, false, undefined]);

      const signer = { 0: { authorize: () => ({ kind: "signature-script" as const, signatureScript: `41${"00".repeat(65)}` }) } };
      expect(await codeOf(() => sdk.tx.sign(altered, { authorizers: signer } as any))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      await sdk.artifacts.write(altered);
      expect(await codeOf(() => sdk.tx.checkMainnetWalletPlan(altered.contentHash))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      expect(await codeOf(() => walletPaymentRequestOf(sdk, altered))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      // signed elsewhere with the payer's own key, then sent
      const signed: any = await signTxPlanArtifact({
        target: altered.execution,
        planArtifact: altered,
        authorizers: Object.fromEntries((altered.inputs as unknown[]).map((_, i) => [i, keyAuthorizer(pk)])),
        config: sdk.config.config,
        allowMainnet: true
      } as any);
      consoleFake.answers = ["code"];
      expect(await codeOf(() => sdk.tx.send(signed, { confirm: "terminal" }))).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
      expect([consoleFake.opened, node.submits()]).toEqual([0, 0]);
      // control: the plan HardKAS's planner made is the planner's
      expect([isAuthoredPlan(plan), isPlannerAuthoredPlan(plan)]).toEqual([true, true]);
    } finally {
      await sdk.close();
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("a plan whose network is mainnet but that names an address of another network is refused on the wallet route (PSKT_NETWORK_MISMATCH), even with the planner's record", async () => {
    const node = await startMainnetStandIn();
    const ws = makeMainnetWorkspace(node.url, made);
    const pk = randomKey();
    const sender = mainnetAddressOf(pk);
    const destKey = randomKey();
    const dest = mainnetAddressOf(destKey);
    const destTestnet = String(new (kaspa().PrivateKey)(destKey).toAddress("testnet-10").toString());
    expect(destTestnet.startsWith("kaspatest:")).toBe(true);
    const sdk: any = await openMainnet(ws);
    try {
      const { plan } = await prepareWalletPayment(sdk, { address: sender, to: dest, amount: "1" });
      // the same payment, its recipient written with the testnet prefix (the same key, the same script)
      const other: any = JSON.parse(JSON.stringify(plan).split(dest).join(destTestnet));
      delete other.contentHash;
      finalizeTxPlanIdentity(other);
      expect([other.networkId, other.to?.address]).toEqual([(plan as any).networkId, destTestnet]);
      await sdk.artifacts.write(other);
      // as if HardKAS's planner had made it: only the address check is left to refuse it
      recordPlanAuthoredHere(other);
      expect(isPlannerAuthoredPlan(other)).toBe(true);
      const refusal = await sdk.tx.checkMainnetWalletPlan(other.contentHash).then(
        () => undefined,
        (e: any) => [e?.code, String(e?.message)]
      );
      expect(refusal).toEqual(["PSKT_NETWORK_MISMATCH", expect.stringContaining(`"${destTestnet}", which is not a mainnet address`)]);
      expect(await codeOf(() => walletPaymentRequestOf(sdk, other))).toBe("PSKT_NETWORK_MISMATCH");
      expect(node.submits()).toBe(0);
    } finally {
      await sdk.close();
      await node.close();
    }
  });
});
