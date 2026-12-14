import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { officialTxIdOf } from "@hardkas/kaspa-rpc";

// MAINNET-ONE-DOOR-1 · the dev server's POST /api/tx/send on mainnet. The confirmation used to be `mainnetConfirmed: true`
// in the request body (a value whoever can POST sets), later a question the route asked itself. Now the route asks
// nothing: a mainnet send goes to sdk.tx.send in its terminal mode — `{ confirm: "terminal" }` and nothing else — where the
// SDK checks the plan, its authorship, the inputs at the node and their keys, then asks the person at the console of the
// computer the server runs on, and sends through the one door (packages/sdk/test/mainnet-one-door.sdk.test.ts proves
// that side). Here the SDK is a stand-in that records what the route hands it and answers as it is told: what is pinned is
// the route's part — what it passes, and what it does with each answer.

const server = vi.hoisted(() => ({
  cwd: "",
  network: "mainnet" as string,
  sdkConfig: undefined as any,
  sends: [] as Array<{ txId: string; options: unknown; optionKeys: string[] }>,
  simulations: 0,
  /** The error the SDK's send throws, when set: `code` undefined throws one with no code (a transport failure, say). */
  refuse: undefined as undefined | { code?: string; message: string },
  /** What the SDK's send returns: an accepted submission, or one whose outcome nobody knows. */
  result: "accepted" as "accepted" | "unknown"
}));

vi.mock("@hardkas/sdk", () => ({
  Hardkas: {
    create: vi.fn(async () => ({
      get cwd() {
        return server.cwd;
      },
      get workspace() {
        return { root: server.cwd };
      },
      get network() {
        return server.network;
      },
      get sdkConfig() {
        return server.sdkConfig;
      },
      tx: {
        simulate: vi.fn(async (signed: any) => {
          server.simulations++;
          return { receipt: { txId: signed.txId, mode: "simulator" } };
        }),
        send: vi.fn(async (signed: any, options: any) => {
          server.sends.push({ txId: signed.txId, options: structuredClone(options), optionKeys: Object.keys(options ?? {}) });
          if (server.refuse) {
            throw Object.assign(new Error(server.refuse.code ? `${server.refuse.code}: ${server.refuse.message}` : server.refuse.message), {
              ...(server.refuse.code ? { code: server.refuse.code } : {})
            });
          }
          const submitResult = server.result === "accepted" ? { accepted: true, transactionId: signed.txId } : { transactionId: signed.txId };
          const receipt = { schema: "hardkas.txSubmission.v1", txId: signed.txId, submitResult };
          return { receipt, submission: receipt, txId: signed.txId, submitted: true };
        })
      }
    }))
  }
}));

const { dappTxRoutes } = await import("../src/routes/dapp-tx.js");
const guard: any = await import("../src/routes/send-guard.js");

const app = new Hono();
app.route("/api/tx", dappTxRoutes);

async function send(body: Record<string, unknown>) {
  const res = await app.request(
    new Request("http://localhost/api/tx/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  );
  return (await res.json()) as any;
}

const P2PK = (byte: string) => `000020${byte.repeat(32)}ac`;
let distinct = 0;

/** A signed artifact as a page posts it: the payload is a transaction of its own (another input each time). */
function signedArtifact(networkId: string) {
  const byte = (++distinct).toString(16).padStart(2, "0");
  const tx = {
    version: 0,
    inputs: [{ previousOutpoint: { transactionId: byte.repeat(32), index: 0 }, signatureScript: `41${"00".repeat(65)}`, sequence: "0", sigOpCount: 1 }],
    outputs: [
      { value: "150000000", scriptPublicKey: P2PK("11") },
      { value: "250000000", scriptPublicKey: P2PK("22") }
    ],
    lockTime: "0",
    subnetworkId: "00".repeat(20),
    gas: "0",
    payload: "",
    storageMass: "0"
  };
  return { schema: "hardkas.signedTx.v1", networkId, txId: officialTxIdOf(tx), from: { address: "kaspa:the-sender" }, signedTransaction: { payload: JSON.stringify(tx) } };
}

beforeEach(() => {
  server.cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hk-dev-mainnet-door-"));
  server.network = "mainnet";
  server.sdkConfig = undefined;
  server.sends = [];
  server.simulations = 0;
  server.refuse = undefined;
  server.result = "accepted";
  guard.__resetSendGuardForTests?.();
});

afterEach(() => {
  guard.__resetSendGuardForTests?.();
  fs.rmSync(server.cwd, { recursive: true, force: true });
});

describe("MAINNET-ONE-DOOR-1 · dev server POST /api/tx/send on mainnet", () => {
  it("the route hands sdk.tx.send exactly { confirm: \"terminal\" }: no field of the request reaches the SDK (mainnetConfirmed, mainnetConfirmation, confirm, options)", async () => {
    const extras = [
      {},
      { mainnetConfirmed: true },
      { mainnetConfirmation: { kind: "hardkas.mainnetBroadcastConfirmation", txId: "ab".repeat(32), confirmedAt: "x" } },
      { confirm: "terminal" },
      { confirm: "yes", preflight: false, allowUnplanned: true },
      { options: { confirm: "yes", mainnetConfirmed: true } }
    ];
    for (const extra of extras) {
      const signedTx = signedArtifact("mainnet");
      const r = await send({ signedTx, ...extra });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(r.data?.outcome).toBe("accepted");
      const handed = server.sends.at(-1)!;
      expect(handed.txId).toBe(signedTx.txId);
      expect(handed.options).toEqual({ confirm: "terminal" });
      expect(handed.optionKeys).toEqual(["confirm"]);
    }
    expect(server.sends).toHaveLength(extras.length);
  });

  it("mainnet by an alias the config declares, by the artifact's own network and by its execution network on a server of another network: the same { confirm: \"terminal\" }", async () => {
    server.network = "prod";
    server.sdkConfig = { networks: { prod: { kind: "kaspa-rpc", network: "kaspa-mainnet", rpcUrl: "ws://127.0.0.1:1" } } };
    expect((await send({ signedTx: signedArtifact("prod") })).ok).toBe(true);
    server.network = "testnet-10";
    server.sdkConfig = undefined;
    expect((await send({ signedTx: signedArtifact("mainnet") })).ok).toBe(true);
    expect((await send({ signedTx: { ...signedArtifact("testnet-10"), execution: { network: "mainnet" } } })).ok).toBe(true);
    expect(server.sends.map((s) => s.options)).toEqual([{ confirm: "terminal" }, { confirm: "terminal" }, { confirm: "terminal" }]);
  });

  it("each of the SDK's not-sent refusals comes back with its own code (never an unknown outcome), and the same request can be made again with the same idempotency key", async () => {
    const refusals = [
      "MAINNET_CONFIRMATION_REQUIRED",
      "MAINNET_PREFLIGHT_REQUIRED",
      "MAINNET_FOREIGN_PLAN_REFUSED",
      "MAINNET_HARDKAS_KEY_REFUSED",
      "MAINNET_INPUTS_CHANGED",
      "MAINNET_V1_SEND_REFUSED",
      "MAINNET_REVIEW_UNREADABLE",
      "SEND_PLAN_UNRESOLVED",
      "SEND_OPTION_INVALID",
      "PAYMENT_OUTCOME_UNRESOLVED",
      "NODE_NETWORK_MISMATCH",
      "NODE_NOT_SYNCED"
    ];
    for (const [i, code] of refusals.entries()) {
      const signedTx = signedArtifact("mainnet");
      const key = `door-refusal-${i}`;
      server.refuse = { code, message: "refused before the door's submit. Nothing was sent." };
      const refused = await send({ signedTx, idempotencyKey: key });
      expect(refused.ok).toBe(false);
      expect(refused.error?.code, JSON.stringify(refused)).toBe(code);
      expect(refused.error?.message).toContain("Nothing was sent.");
      // nothing was sent, so the key is free: the same request goes out once it is answered
      server.refuse = undefined;
      const sent = await send({ signedTx, idempotencyKey: key });
      expect(sent.ok, JSON.stringify(sent)).toBe(true);
      expect(sent.data?.outcome).toBe("accepted");
    }
    expect(server.sends.every((s) => JSON.stringify(s.options) === JSON.stringify({ confirm: "terminal" }))).toBe(true);
  });

  it("a failure after the broadcast may have started that is not a not-sent refusal (a transport error, the door's TX_SUBMISSION_OUTCOME_UNKNOWN): TX_SEND_OUTCOME_UNKNOWN, recorded; the same key replays it and the SDK is not called again", async () => {
    for (const [i, refuse] of [
      { message: "socket hang up (the test's)" },
      { code: "TX_SUBMISSION_OUTCOME_UNKNOWN", message: "the node gave no answer; the outcome is unknown" }
    ].entries()) {
      const signedTx = signedArtifact("mainnet");
      const key = `door-unknown-${i}`;
      server.refuse = refuse;
      const first = await send({ signedTx, idempotencyKey: key });
      expect(first.ok).toBe(false);
      expect(first.error?.code).toBe("TX_SEND_OUTCOME_UNKNOWN");
      expect(first.error?.txId).toBe(signedTx.txId);
      expect(first.error?.message).toContain("Do not pay again");
      const calls = server.sends.length;
      server.refuse = undefined;
      const replayed = await send({ signedTx, idempotencyKey: key });
      expect(replayed).toEqual(first);
      expect(server.sends.length).toBe(calls);
    }
  });

  it("a submission the SDK records as unknown: outcome unknown, with the warning not to pay again", async () => {
    server.result = "unknown";
    const signedTx = signedArtifact("mainnet");
    const r = await send({ signedTx });
    expect(r.ok).toBe(true);
    expect(r.data?.outcome).toBe("unknown");
    expect(String(r.data?.warnings?.[0])).toContain(`The submit call for transaction ${signedTx.txId} got no answer`);
    expect(server.sends[0]!.options).toEqual({ confirm: "terminal" });
  });

  it("controls: a testnet send carries no option; the simulated ledger is simulated, never sent", async () => {
    server.network = "testnet-10";
    const tn = await send({ signedTx: signedArtifact("testnet-10"), mainnetConfirmed: true, confirm: "terminal" });
    expect(tn.ok).toBe(true);
    expect(server.sends).toHaveLength(1);
    expect(server.sends[0]!.options).toEqual({});

    server.network = "simulated";
    const sim = await send({ signedTx: signedArtifact("simulated") });
    expect(sim.ok).toBe(true);
    expect(server.simulations).toBe(1);
    expect(server.sends).toHaveLength(1);
  });
});
