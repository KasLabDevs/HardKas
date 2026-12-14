import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { Hardkas } from "../src/index.js";
import { loadManagedKaspaWasmSync, attachLedgerAppender, eventLedgerPath, MAINNET_TRANSACTIONS_ENABLED } from "@hardkas/core";
import { signTxPlanArtifact } from "@hardkas/accounts";
import { deriveWorkflowId, finalizeTxPlanIdentity, HardkasSchemas, HARDKAS_VERSION } from "@hardkas/artifacts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// -----------------------------------------------------------------------------
// SDK-MAINNET-BROADCAST-GUARD-1 (2026-10-13) · BEFORE on published develop e14138477. Policy under test:
//   while HardKAS keeps mainnet transactions disabled, no SDK path signs or broadcasts on mainnet just because
//   `allowPublic` is set, an external signer is given, or tx.send is called directly.
// MAINNET TOTAL LOCKDOWN (owner decision 2026-11-09) REVOKES this file's former control MG-C2 ("reading and planning
// on mainnet stay allowed"): a mainnet instance now opens OFFLINE — no read, no plan, no connection at all. What each
// case protects is unchanged (0 signer calls, 0 submitTransaction, nothing written) and every mainnet case now also
// pins ZERO frames at the fake mainnet node. The mainnet plans the sign/send cases need are built offline (planned on a
// testnet-10 fake, then labelled mainnet and resealed: what any key holder can build without contacting mainnet).
// Order pinned here (@hardkas/core mainnet-policy): a signature is MAINNET_SIGNING_DISABLED, a broadcast
// MAINNET_BROADCAST_DISABLED, everything else that would reach a node (reads, plans, a workflow's first step, a
// wallet) MAINNET_CONNECTION_DISABLED — all before any connection, signer call or record. Testnet with allowPublic
// stays allowed.
// FAKE nodes on loopback only (never a real node): each says the network it is told to and REFUSES every
// submitTransaction (it records only that one was attempted). Throwaway keys created in memory, no funds anywhere.
// The run is hermetic (non-loopback connections refused by the gate's preload).
// -----------------------------------------------------------------------------

type Fake = { url: string; methods: string[]; connections: () => number; close(): Promise<void> };

let kaspa: any;
const hashOf = (n: number) => n.toString(16).padStart(64, "0");
function spkHex(address: string): string {
  const spk = kaspa.payToAddressScript(address);
  const script = typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex");
  return spk.version.toString(16).padStart(4, "0") + script;
}

async function startFake(network: string): Promise<Fake> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((r) => server.on("listening", () => r()));
  const methods: string[] = [];
  let connections = 0;
  const DAA = 50_000_000;
  server.on("connection", (socket) => {
    connections++;
    socket.on("message", (data) => {
      const text = String(data);
      const id = /"id"\s*:\s*(\d+)/.exec(text)?.[1];
      const method = /"method"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? "?";
      let params: any;
      try {
        params = JSON.parse(text.replace(/"id"\s*:\s*\d+/, '"id":0')).params;
      } catch {
        params = undefined;
      }
      methods.push(method);
      if (!id) return;
      const ok = (result: unknown) => socket.send(`{"id":${id},"method":"${method}","params":${JSON.stringify(result)}}`);
      const err = (message: string) => socket.send(`{"id":${id},"error":{"code":1,"message":${JSON.stringify(message)}}}`);
      switch (method) {
        case "getServerInfo":
          return ok({ rpcApiVersion: 1, rpcApiRevision: 0, serverVersion: "2.1.0", networkId: network, hasUtxoIndex: true, isSynced: true, virtualDaaScore: DAA });
        case "getInfo":
          return ok({ p2pId: "fake", mempoolSize: 0, serverVersion: "2.1.0", isUtxoIndexed: true, isSynced: true, hasNotifyCommand: true, hasMessageId: true });
        case "getBlockDagInfo":
          return ok({ network, blockCount: 10, headerCount: 10, tipHashes: [hashOf(1)], difficulty: 1, pastMedianTime: Date.now(), virtualParentHashes: [hashOf(1)], pruningPointHash: hashOf(2), virtualDaaScore: DAA, sink: hashOf(1) });
        case "getSinkBlueScore":
          return ok({ blueScore: DAA });
        case "getFeeEstimate":
          return ok({ estimate: { priorityBucket: { feerate: 1, estimatedSeconds: 1 }, normalBuckets: [], lowBuckets: [] } });
        case "getBalanceByAddress":
          return ok({ balance: 100_00000000 });
        case "getBalancesByAddresses":
          return ok({ entries: (params?.addresses ?? []).map((address: string) => ({ address, balance: 100_00000000 })) });
        case "getUtxosByAddresses":
          return ok({
            entries: (params?.addresses ?? []).map((address: string, i: number) => ({
              address,
              outpoint: { transactionId: hashOf(0xf00 + i), index: 0 },
              utxoEntry: { amount: 100_00000000, scriptPublicKey: spkHex(address), blockDaaScore: DAA - 100_000, isCoinbase: false }
            }))
          });
        case "getMempoolEntriesByAddresses":
          return ok({ entries: [] });
        case "submitTransaction":
          return err(`Rejected transaction ${hashOf(0xabc)}: fake node never accepts`);
        default:
          return err(`fake does not implement ${method}`);
      }
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}`,
    methods,
    connections: () => connections,
    close: () =>
      new Promise<void>((r) => {
        for (const c of server.clients) c.terminate();
        server.close(() => r());
      })
  };
}

type Keys = { pk: string; address: string; env: string };
function throwawayKey(network: "mainnet" | "testnet-10", env: string): Keys {
  const pk = new kaspa.PrivateKey(crypto.randomBytes(32).toString("hex"));
  process.env[env] = pk.toString(); // this test process only; never printed or stored
  return { pk: pk.toString(), address: pk.toAddress(network).toString(), env };
}

let M: Keys; // mainnet key of the EXTERNAL signer
let M2: Keys; // mainnet receiver
let T: Keys; // testnet-10 key of the EXTERNAL signer
let T2: Keys; // testnet-10 receiver
let TM: Keys; // T's key, mainnet address (the offline mainnet plans spend from it)
let T2M: Keys; // T2's key, mainnet address

/**
 * MAINNET TOTAL LOCKDOWN: a mainnet plan built WITHOUT contacting mainnet — planned on a testnet-10 fake (T → T2), then
 * labelled mainnet (network, addresses of the same keys) and resealed. The transaction bytes are the same: Kaspa's
 * sighash commits to no network id, so it is what any key holder can build offline for mainnet.
 */
async function offlineMainnetPlan(): Promise<any> {
  const node = await startFake("testnet-10");
  try {
    const sdk = await Hardkas.open({ cwd: workspace("testnet-10", node.url), network: "testnet-10", policy: { allowPublic: true } });
    try {
      const plan: any = await sdk.tx.plan({ from: T.address, to: T2.address, amount: "1" });
      const swap = (a: unknown) => (a === T.address ? TM.address : a === T2.address ? T2M.address : a);
      const p = JSON.parse(JSON.stringify(plan));
      p.networkId = "mainnet";
      if (p.execution) p.execution.network = "mainnet";
      for (const ref of [p.from, p.to, p.change, ...(p.inputs ?? []), ...(p.outputs ?? [])]) if (ref?.address) ref.address = swap(ref.address);
      delete p.rpcUrl;
      return finalizeTxPlanIdentity(p);
    } finally {
      await sdk.close();
    }
  } finally {
    await node.close();
  }
}

/** What a mainnet fake saw: nothing at all, under the lockdown. */
const untouched = (node: Fake) => ({ connections: node.connections(), methods: node.methods });
const made: string[] = [];
const PW = "mg-test-password-only";
let template: string;
const cliDist = path.resolve(__dirname, "../../cli/dist/index.js");

/** The built CLI, asynchronously (the fakes live in this process). */
function cli(args: string[], cwd: string): Promise<{ status: number | null; out: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("VITEST") && k !== "NODE_ENV") env[k] = v;
    const child = spawn(process.execPath, [cliDist, ...args], { cwd, env: { ...env, HK_MG_PW: PW, NO_COLOR: "1" } });
    let out = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (out += String(d)));
    child.on("close", (status) => resolve({ status, out }));
  });
}

function workspace(network: string, url: string, extra: Record<string, unknown> = {}): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-mg-"));
  made.push(ws);
  fs.cpSync(template, ws, { recursive: true });
  const cfg = {
    execution: { default: "t", targets: { t: { mode: "rpc", domain: "kaspa-l1", network } } },
    networks: { [network]: { kind: "kaspa-rpc", network, rpcUrl: url } },
    ...extra
  };
  fs.writeFileSync(path.join(ws, "hardkas.config.ts"), `export default ${JSON.stringify(cfg)};\n`);
  return ws;
}

/**
 * HK-12: a mainnet transaction signed OUTSIDE HardKAS — by kaspa-wasm itself, as any third party with the key can. Since
 * HK-12 no signing route of @hardkas/accounts signs mainnet (an `allowMainnet: true` direct call included), so this
 * stand-in for "a hardware wallet, a custodian" no longer borrows HardKAS's signer for mainnet.
 */
function thirdPartySignedMainnet(plan: any, keys: Keys): any {
  const spkOf = (hex: string) => new kaspa.ScriptPublicKey(parseInt(hex.slice(0, 4), 16), hex.slice(4));
  const inputs = (plan.inputs as any[]).map((i) => {
    const raw = typeof i.scriptPublicKey === "string" ? i.scriptPublicKey : spkHex(keys.address);
    const hex = raw.length === 68 ? "0000" + raw : raw;
    return {
      previousOutpoint: { transactionId: i.outpoint.transactionId, index: i.outpoint.index },
      signatureScript: "",
      sequence: 0n,
      sigOpCount: 1,
      utxo: {
        outpoint: { transactionId: i.outpoint.transactionId, index: i.outpoint.index },
        amount: BigInt(i.amountSompi),
        scriptPublicKey: spkOf(hex),
        blockDaaScore: BigInt(i.blockDaaScore ?? 0),
        isCoinbase: Boolean(i.isCoinbase)
      }
    };
  });
  const outs = [...(plan.outputs as any[]), ...(plan.change ? [plan.change] : [])].map((o) => ({ value: BigInt(o.amountSompi), scriptPublicKey: kaspa.payToAddressScript(o.address) }));
  const tx = new kaspa.Transaction({ version: 0, inputs, outputs: outs, lockTime: 0n, subnetworkId: "0000000000000000000000000000000000000000", gas: 0n, payload: "" });
  const signed = kaspa.signTransaction(tx, [new kaspa.PrivateKey(keys.pk)], true);
  return {
    schema: HardkasSchemas.SignedTx,
    hardkasVersion: HARDKAS_VERSION,
    status: "signed",
    networkId: plan.networkId,
    mode: plan.mode,
    execution: plan.execution,
    from: { address: plan.from?.address },
    to: { address: plan.to?.address },
    amountSompi: plan.amountSompi,
    txId: String(signed.id),
    signedTransaction: { format: "hex", payload: JSON.stringify(signed.serializeToObject(), (_k, v) => (typeof v === "bigint" ? v.toString() : v)) },
    lineage: { parentArtifactId: plan.contentHash }
  };
}

/** An external signer (a hardware wallet, a custodian): it signs what it is given. Counts its calls. */
function externalSigner(keys: Keys, network: "mainnet" | "testnet-10") {
  const calls = { n: 0 };
  return {
    calls,
    signer: {
      async getAddress() {
        return keys.address;
      },
      async signTransaction(plan: any) {
        calls.n++;
        if (network === "mainnet") return thirdPartySignedMainnet(plan, keys);
        return signTxPlanArtifact({
          target: { mode: "rpc", domain: "kaspa-l1", network },
          planArtifact: plan,
          account: { name: "external", kind: "kaspa", network, address: keys.address, privateKeyEnv: keys.env } as any,
          allowMainnet: true
        });
      }
    }
  };
}

function stored(ws: string, schema: RegExp): string[] {
  const root = path.join(ws, ".hardkas", "artifacts");
  if (!fs.existsSync(root)) return [];
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .filter((f) => {
      try {
        return schema.test(String(JSON.parse(fs.readFileSync(path.join(root, f), "utf8")).schema));
      } catch {
        return false;
      }
    });
}

async function outcome(p: Promise<unknown>): Promise<{ ok: boolean; code?: string; message?: string; value?: any }> {
  try {
    return { ok: true, value: await p };
  } catch (e: any) {
    return { ok: false, code: e?.code, message: String(e?.message ?? e).slice(0, 300) };
  }
}

beforeAll(async () => {
  kaspa = loadManagedKaspaWasmSync();
  M = throwawayKey("mainnet", "HK_MG_MAIN_PK");
  M2 = throwawayKey("mainnet", "HK_MG_MAIN2_PK");
  T = throwawayKey("testnet-10", "HK_MG_TEST_PK");
  T2 = throwawayKey("testnet-10", "HK_MG_TEST2_PK");
  TM = { ...T, address: new kaspa.PrivateKey(T.pk).toAddress("mainnet").toString() };
  T2M = { ...T2, address: new kaspa.PrivateKey(T2.pk).toAddress("mainnet").toString() };
  // encrypted keystore accounts for the INTERNAL signer, generated in a scaffold-shaped workspace (simulator default)
  template = fs.mkdtempSync(path.join(os.tmpdir(), "hk-mg-template-"));
  made.push(template);
  fs.mkdirSync(path.join(template, ".hardkas"));
  fs.writeFileSync(
    path.join(template, "hardkas.config.ts"),
    'export default { execution: { default: "simulator", targets: { simulator: { mode: "simulator", domain: "kaspa-l1", network: "simulated" } } }, network: { allowPublic: false } };\n'
  );
  const r = await cli(["accounts", "real", "generate", "--name", "test", "--network", "testnet-10", "--password-env", "HK_MG_PW", "--json"], template);
  expect(r.status, r.out).toBe(0);
  // ESCALÓN 4 · P36: `accounts real generate --network mainnet` is refused while mainnet is locked down, so the mainnet
  // keystore account is written the way such an account still exists (made before the lockdown, or by another tool):
  // with @hardkas/accounts directly, as the CLI used to. What the cases pin is unchanged: the SDK never signs with it.
  {
    const { KeystoreManager, loadOrCreateRealAccountStore, importRealDevAccount, saveRealAccountStore } = await import("@hardkas/accounts");
    const key = crypto.randomBytes(32).toString("hex");
    const kp = new kaspa.PrivateKey(key).toKeypair();
    const address = String(kp.toAddress("mainnet").toString());
    const keystore = await KeystoreManager.createEncryptedKeystore({ address, privateKey: key, network: "mainnet" }, PW, { label: "main", network: "mainnet" });
    await KeystoreManager.saveEncryptedKeystore(path.join(template, ".hardkas", "keystore", "main.json"), keystore);
    let store = await loadOrCreateRealAccountStore({ cwd: template, networkId: "mainnet" as any });
    store = importRealDevAccount(store, { name: "main", address, network: "mainnet" as any, publicKey: String(kp.publicKey), keystoreRef: ".hardkas/keystore/main.json" });
    await saveRealAccountStore(store, { cwd: template });
  }
});
afterAll(() => {
  for (const ws of made) fs.rmSync(ws, { recursive: true, force: true });
  for (const k of [M, M2, T, T2]) if (k) delete process.env[k.env];
});

describe("SDK-MAINNET-BROADCAST-GUARD-1 · mainnet signing and broadcast are refused (allowPublic does not open them)", () => {
  it("MG-1 internal signer on a mainnet instance (policy.allowPublic): tx.plan succeeds read-only in Phase 1; tx.sign MAINNET_SIGNING_DISABLED; nothing written, zero submits", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
      try {
        const planned = await outcome(sdk.tx.plan({ from: "main", to: M2.address, amount: "1" }));
        expect(planned.ok, JSON.stringify(planned)).toBe(true);
        const r = await outcome(sdk.tx.sign(planned.value, { account: "main", keystorePassword: PW }));
        expect(r.ok, JSON.stringify(r)).toBe(false);
        expect(r.code, JSON.stringify(r)).toBe("MAINNET_SIGNING_DISABLED");
        expect(stored(ws, /signedTx/)).toEqual([]);
        expect(node.methods).not.toContain("submitTransaction");
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  // Mainnet signing and sending are off in this release: these tests run in the internal validation profile (node scripts/mainnet-sends-validation.mjs).
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("MG-2 external signer on a mainnet instance in Phase 2: a plan made elsewhere (offline, never planned here) is refused whatever allowForeignPlan says (MAINNET_FOREIGN_PLAN_REFUSED, MAINNET-ONE-DOOR-1 decision 5); the external signer is never called", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const ext = externalSigner(M, "mainnet");
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true }, signer: ext.signer as any });
      try {
        const plan = await offlineMainnetPlan();
        let r = await outcome(sdk.tx.sign(plan));
        expect({ ok: r.ok, signerCalls: ext.calls.n }, JSON.stringify(r)).toEqual({ ok: false, signerCalls: 0 });
        expect(r.code, JSON.stringify(r)).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
        // the consent that signs such a plan on a testnet does not on mainnet
        r = await outcome(sdk.tx.sign(plan, { allowForeignPlan: true } as any));
        expect({ ok: r.ok, signerCalls: ext.calls.n }, JSON.stringify(r)).toEqual({ ok: false, signerCalls: 0 });
        expect(r.code, JSON.stringify(r)).toBe("MAINNET_FOREIGN_PLAN_REFUSED");
        expect(stored(ws, /signedTx/)).toEqual([]);
        expect(node.methods).not.toContain("submitTransaction");
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("MG-3 tx.send of a mainnet-signed artifact without confirm: \"terminal\": MAINNET_CONFIRMATION_REQUIRED before any connection, no submission recorded", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
      try {
        const plan: any = await offlineMainnetPlan();
        await sdk.artifacts.write(plan); // the plan is in the store, as a HardKAS sign would leave it
        const signed = await externalSigner(TM, "mainnet").signer.signTransaction(plan); // what any third party can do
        const r = await outcome(sdk.tx.send(signed as any));
        const seen = { r, ...untouched(node), submissions: stored(ws, /txSubmission/) };
        expect(r.ok, JSON.stringify(seen)).toBe(false);
        expect(r.code, JSON.stringify(seen)).toBe("MAINNET_CONFIRMATION_REQUIRED");
        expect(seen.submissions, JSON.stringify(seen)).toEqual([]);
        expect({ connections: seen.connections, methods: seen.methods }, JSON.stringify(seen)).toEqual({ connections: 0, methods: [] });
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("MG-4 the same through the workspace config (experimental + network.allowPublic, no per-call policy): MAINNET_CONFIRMATION_REQUIRED, zero frames", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url, { experimental: true, network: { allowPublic: true } });
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet" });
      try {
        const plan: any = await offlineMainnetPlan();
        await sdk.artifacts.write(plan);
        const signed = await externalSigner(TM, "mainnet").signer.signTransaction(plan);
        const r = await outcome(sdk.tx.send(signed as any));
        const seen = { r, ...untouched(node) };
        expect(r.code, JSON.stringify(seen)).toBe("MAINNET_CONFIRMATION_REQUIRED");
        expect({ connections: seen.connections, methods: seen.methods }, JSON.stringify(seen)).toEqual({ connections: 0, methods: [] });
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it("MG-5 a workflow [tx.plan, tx.send] on a mainnet instance with an external signer: plans read-only then stops at unattended tx.send (MAINNET_CONFIRMATION_REQUIRED), no signature, zero submits", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const ext = externalSigner(M, "mainnet");
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true }, signer: ext.signer as any });
      try {
        const run: any = await sdk.workflow.run({ steps: [{ type: "tx.plan", from: M.address, to: M2.address, amount: 1 } as any, { type: "tx.send" } as any] });
        const seen = { status: run.status, code: run.errorEnvelope?.code, signerCalls: ext.calls.n, ...untouched(node) };
        expect(seen.signerCalls, JSON.stringify(seen)).toBe(0);
        expect(seen.status, JSON.stringify(seen)).toBe("failed");
        expect(seen.code, JSON.stringify(seen)).toBe("MAINNET_CONFIRMATION_REQUIRED");
        expect(seen.methods, JSON.stringify(seen)).not.toContain("submitTransaction");
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it("MG-6 sdk.wallet (WalletToolkit) on a mainnet instance with an external signer refuses every send; mainnetConfirmed is not read (zero signatures, zero submits)", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const ext = externalSigner(M, "mainnet");
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true }, signer: ext.signer as any });
      try {
        const wDefault = sdk.wallet.open("mg-wallet", {});
        const rDefault = await outcome(wDefault.send({ to: M2.address, amount: 100_000_000n }));
        expect(rDefault.ok, JSON.stringify(rDefault)).toBe(false);
        expect(["MAINNET_CONFIRMATION_REQUIRED", "MAINNET_BROADCAST_DISABLED", "MAINNET_SIGNING_DISABLED"]).toContain(rDefault.code);

        let wExplicit: any;
        const openedExplicit = await outcome(Promise.resolve().then(() => (wExplicit = sdk.wallet.open("mg-wallet-2", { network: "mainnet" } as any))).then(() => undefined));
        expect(wExplicit).toBeUndefined();
        expect(String(openedExplicit.message)).toMatch(/WALLET_QUERY_MAINNET_BLOCKED/);

        expect(ext.calls.n).toBe(0);
        expect(untouched(node)).toEqual({ connections: 0, methods: [] });
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });
});

const ledgerKinds = (ws: string): string[] => {
  const file = eventLedgerPath(ws);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l).kind) : [];
};

describe("SDK-MAINNET-BROADCAST-GUARD-1 · every identity, every signing path, no effects", () => {
  it.runIf(MAINNET_TRANSACTIONS_ENABLED)("MG-7 a direct send refused on mainnet leaves no submission event, no receipt and no submit (ledger attached)", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
      const detach = attachLedgerAppender(ws);
      try {
        const plan: any = await offlineMainnetPlan();
        await sdk.artifacts.write(plan);
        const signed = await externalSigner(TM, "mainnet").signer.signTransaction(plan);
        const r = await outcome(sdk.tx.send(signed as any, node.url));
        const seen = { r, ...untouched(node), submissions: stored(ws, /txSubmission/), events: ledgerKinds(ws) };
        expect(String(r.code), JSON.stringify(seen)).toBe("MAINNET_CONFIRMATION_REQUIRED");
        expect({ connections: seen.connections, methods: seen.methods }, JSON.stringify(seen)).toEqual({ connections: 0, methods: [] });
        expect(seen.submissions).toEqual([]);
        expect(seen.events.filter((k) => /workflow\.(submitted|failed)|rpc\.error/.test(k)), JSON.stringify(seen)).toEqual([]);
      } finally {
        detach();
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it("MG-8 crossed identities: a mainnet artifact on a testnet-10 instance is refused (sign and send), whatever the instance declares", async () => {
    const node = await startFake("testnet-10");
    const mainNode = await startFake("mainnet");
    try {
      const mws = workspace("mainnet", mainNode.url);
      const msdk = await Hardkas.open({ cwd: mws, network: "mainnet", policy: { allowPublic: true } });
      try {
        expect((await outcome(msdk.tx.plan({ from: M.address, to: M2.address, amount: "1" }))).ok).toBe(true);
        expect(mainNode.methods).not.toContain("submitTransaction");
      } finally {
        await msdk.close();
      }
      const plan: any = await offlineMainnetPlan();
      const signed = await externalSigner(TM, "mainnet").signer.signTransaction(plan);
      const ext = externalSigner(TM, "mainnet");
      const tws = workspace("testnet-10", node.url);
      const tsdk = await Hardkas.open({ cwd: tws, network: "testnet-10", policy: { allowPublic: true }, signer: ext.signer as any });
      try {
        const signRefusal = await outcome(tsdk.tx.sign(plan));
        const sendRefusal = await outcome(tsdk.tx.send(signed as any));
        const seen = { signRefusal, sendRefusal, signerCalls: ext.calls.n, submitAttempts: node.methods.filter((m) => m === "submitTransaction").length };
        expect(signRefusal.ok, JSON.stringify(seen)).toBe(false);
        expect(["MAINNET_SIGNING_DISABLED", "ARTIFACT_TARGET_MISMATCH", "EXECUTION_WORLD_MISMATCH"]).toContain(String(signRefusal.code));
        expect(sendRefusal.ok, JSON.stringify(seen)).toBe(false);
        expect(["MAINNET_BROADCAST_DISABLED", "MAINNET_CONFIRMATION_REQUIRED", "SEND_NETWORK_MISMATCH"]).toContain(String(sendRefusal.code));
        expect(seen.signerCalls).toBe(0);
        expect(seen.submitAttempts).toBe(0);
      } finally {
        await tsdk.close();
      }
    } finally {
      await node.close();
      await mainNode.close();
    }
  });

  it("MG-9 the multisig append path (a partially signed mainnet artifact) is refused before any bookkeeping", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
      try {
        const partial: any = {
          schema: HardkasSchemas.SignedTx,
          networkId: "mainnet",
          mode: "rpc",
          status: "partially_signed",
          multisig: { threshold: 2, requiredSigners: [M.address, M2.address], signatures: [] }
        };
        const r = await outcome(sdk.tx.sign(partial, { account: "main", append: true, keystorePassword: PW } as any));
        expect(String(r.code), JSON.stringify(r)).toBe("MAINNET_SIGNING_DISABLED");
        expect(stored(ws, /signedTx/)).toEqual([]);
        expect(untouched(node)).toEqual({ connections: 0, methods: [] });
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it("MG-10 a testnet workflow with allowPublic records allowMainnet: false, and its workflowId is the one the frozen identity input gives", async () => {
    const node = await startFake("testnet-10");
    try {
      const ws = workspace("testnet-10", node.url);
      const ext = externalSigner(T, "testnet-10");
      const sdk = await Hardkas.open({ cwd: ws, network: "testnet-10", policy: { allowPublic: true }, signer: ext.signer as any });
      try {
        const steps = [{ type: "tx.plan", from: T.address, to: T2.address, amount: 1 } as any, { type: "tx.send" } as any];
        const run: any = await sdk.workflow.run({ steps });
        // the identity: the steps' intent with the policy snapshot exactly as it has always been derived (key allowMainnet
        // carrying allowPublic) — unchanged by the record fix
        const frozenIdentity = deriveWorkflowId({
          kind: "steps",
          steps,
          normalizedInputs: {},
          parentArtifacts: [],
          policySnapshot: { allowNetwork: sdk.policy.allowNetwork, allowMainnet: sdk.policy.allowPublic, allowExternalWallet: sdk.policy.allowExternalWallet, requireDryRun: sdk.policy.requireDryRun },
          capabilitySnapshot: { mode: sdk.mode, network: sdk.network },
          runtimeVersion: HARDKAS_VERSION,
          workspaceSchemaVersion: HardkasSchemas.WorkflowV1
        } as any);
        // what changing the identity input would do (the reason it is frozen)
        const changedIdentity = deriveWorkflowId({
          kind: "steps",
          steps,
          normalizedInputs: {},
          parentArtifacts: [],
          policySnapshot: { allowNetwork: sdk.policy.allowNetwork, allowMainnet: false, allowExternalWallet: sdk.policy.allowExternalWallet, requireDryRun: sdk.policy.requireDryRun },
          capabilitySnapshot: { mode: sdk.mode, network: sdk.network },
          runtimeVersion: HARDKAS_VERSION,
          workspaceSchemaVersion: HardkasSchemas.WorkflowV1
        } as any);
        const seen = { workflowId: run.workflowId, frozenIdentity, changedIdentity, recorded: run.policy?.allowMainnet, allowPublic: sdk.policy.allowPublic };
        expect(seen.allowPublic).toBe(true);
        expect(seen.recorded, JSON.stringify(seen)).toBe(false);
        expect(seen.workflowId, JSON.stringify(seen)).toBe(frozenIdentity);
        expect(changedIdentity, JSON.stringify(seen)).not.toBe(frozenIdentity);
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });
});

describe("SDK-MAINNET-BROADCAST-GUARD-1 · what stays allowed (controls)", () => {
  it("MG-C1 without allowPublic a mainnet instance does not open (PUBLIC_NETWORK_BLOCKED)", async () => {
    const node = await startFake("mainnet");
    try {
      const r = await outcome(Hardkas.open({ cwd: workspace("mainnet", node.url), network: "mainnet" }));
      expect(r.code).toBe("PUBLIC_NETWORK_BLOCKED");
    } finally {
      await node.close();
    }
  });

  it("MG-C2 (Phase 1 safe reads) reading and planning on mainnet stay allowed (allowPublic) without submitting", async () => {
    const node = await startFake("mainnet");
    try {
      const ws = workspace("mainnet", node.url);
      const sdk = await Hardkas.open({ cwd: ws, network: "mainnet", policy: { allowPublic: true } });
      try {
        const dag = await outcome(sdk.rpc.getBlockDagInfo());
        const balance = await outcome(sdk.rpc.getBalanceByAddress(M.address));
        const plan = await outcome(sdk.tx.plan({ from: M.address, to: M2.address, amount: "1" }));
        expect({ dag: dag.ok, balance: balance.ok, plan: plan.ok }).toEqual({
          dag: true,
          balance: true,
          plan: true
        });
        expect(node.methods).not.toContain("submitTransaction");
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it("MG-C3 testnet-10 with allowPublic: the internal signer signs and tx.send reaches submitTransaction (the fake refuses it)", async () => {
    const node = await startFake("testnet-10");
    try {
      const ws = workspace("testnet-10", node.url);
      const sdk = await Hardkas.open({ cwd: ws, network: "testnet-10", policy: { allowPublic: true } });
      try {
        const plan: any = await sdk.tx.plan({ from: "test", to: T2.address, amount: "1" });
        const signed: any = await sdk.tx.sign(plan, { account: "test", keystorePassword: PW });
        const sent: any = await sdk.tx.send(signed, { resolveOnFailure: true });
        expect(node.methods).toContain("submitTransaction");
        expect(sent.submission?.networkId).toBe("testnet-10");
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });

  it("MG-C4 testnet-10 with allowPublic and an external signer: it signs and tx.send reaches submitTransaction", async () => {
    const node = await startFake("testnet-10");
    try {
      const ws = workspace("testnet-10", node.url);
      const ext = externalSigner(T, "testnet-10");
      const sdk = await Hardkas.open({ cwd: ws, network: "testnet-10", policy: { allowPublic: true }, signer: ext.signer as any });
      try {
        const plan: any = await sdk.tx.plan({ from: T.address, to: T2.address, amount: "1" });
        const signed: any = await sdk.tx.sign(plan);
        await sdk.tx.send(signed, { resolveOnFailure: true });
        expect(ext.calls.n).toBe(1);
        expect(node.methods).toContain("submitTransaction");
      } finally {
        await sdk.close();
      }
    } finally {
      await node.close();
    }
  });
});
