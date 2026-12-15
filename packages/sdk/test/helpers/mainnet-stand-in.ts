import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { finalizeTxPlanIdentity, planRelayMinimum, recomputeMass } from "@hardkas/artifacts";
import { officialTxIdOf } from "@hardkas/kaspa-rpc";
import { completeWalletPayment, connectBrowserWallet, prepareWalletPayment } from "../../src/index.js";

/*
 * MAINNET-ONE-DOOR-1 · test scaffolding for the mainnet send. No node and no network: a loopback WebSocket stand-in that
 * says it serves mainnet and answers what HardKAS asks (the instance's client and the send's own connection both reach
 * it), a workspace configured for it, a stand-in for the KasWare extension that signs with a throwaway key, and the
 * careful alteration of a plan from the review (REVIEW.md 16.4, R14). Every key is a throwaway key the test makes.
 */

export const DAA = 50_000_000;

let wasm: any;
/** The pinned kaspa-wasm (HardKAS's managed copy). */
export function kaspa(): any {
  wasm ??= loadManagedKaspaWasmSync();
  return wasm;
}

/** The script an address pays to, as the node writes it: 2-byte version, then the script. */
export function spkHex(address: string): string {
  const spk = kaspa().payToAddressScript(address);
  const script = typeof spk.script === "string" ? spk.script : Buffer.from(spk.script).toString("hex");
  return spk.version.toString(16).padStart(4, "0") + script;
}

export const randomKey = (): string => crypto.randomBytes(32).toString("hex");
export const mainnetAddressOf = (pk: string): string => String(new (kaspa().PrivateKey)(pk).toAddress("mainnet").toString());

/** The one UTXO the stand-in lists for an address: its transaction id is derived from the address. */
export function standInOutpointOf(address: string): { transactionId: string; index: number } {
  return { transactionId: crypto.createHash("sha256").update(`stand-in utxo ${address}`).digest("hex"), index: 0 };
}

/** What the stand-in does with a submitTransaction. */
export type StandInSubmit =
  | "accept"
  /** the node's rejection */
  | "reject"
  /** no answer at all: the outcome is unknown */
  | "silent"
  /** the connection goes away once the request arrived: the outcome is unknown */
  | "drop"
  /** an answer that names another transaction */
  | "other-txid";

export interface MainnetStandIn {
  readonly url: string;
  /** What it says and does; a test may change it between calls. */
  readonly state: {
    network: string;
    synced: boolean;
    submit: StandInSubmit;
    utxoAmountSompi: number;
    connections: number;
    /** The ids of the transactions its mempool holds (getMempoolEntry answers for these; none by default). */
    mempool: string[];
  };
  /** Every method asked, in order, on every connection. */
  readonly methods: string[];
  /** Every transaction handed to submitTransaction. */
  readonly submitted: any[];
  submits(): number;
  close(): Promise<void>;
}

export async function startMainnetStandIn(options: Partial<Pick<MainnetStandIn["state"], "network" | "synced" | "submit" | "utxoAmountSompi">> = {}): Promise<MainnetStandIn> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));
  const state = {
    network: options.network ?? "mainnet",
    synced: options.synced ?? true,
    submit: options.submit ?? ("accept" as StandInSubmit),
    utxoAmountSompi: options.utxoAmountSompi ?? 100_00000000,
    connections: 0,
    mempool: [] as string[]
  };
  const methods: string[] = [];
  const submitted: any[] = [];
  server.on("connection", (socket) => {
    state.connections++;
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
          return ok({ rpcApiVersion: 1, rpcApiRevision: 0, networkId: state.network, isSynced: state.synced, isUtxoIndexed: true, hasUtxoIndex: true, serverVersion: "2.1.0", virtualDaaScore: DAA });
        case "getBlockDagInfo":
          return ok({
            network: state.network,
            networkName: state.network,
            blockCount: 10,
            headerCount: 10,
            tipHashes: ["00".repeat(32)],
            difficulty: 1,
            pastMedianTime: Date.now(),
            virtualParentHashes: ["00".repeat(32)],
            virtualDaaScore: DAA,
            sink: "00".repeat(32),
            pruningPointHash: "11".repeat(32)
          });
        case "getSinkBlueScore":
          return ok({ blueScore: DAA });
        case "getFeeEstimate":
          return ok({ estimate: { priorityBucket: { feerate: 1, estimatedSeconds: 1 }, normalBuckets: [], lowBuckets: [] } });
        case "getBalanceByAddress":
          return ok({ balance: state.utxoAmountSompi });
        case "getBalancesByAddresses":
          return ok({ entries: (params?.addresses ?? []).map((address: string) => ({ address, balance: state.utxoAmountSompi })) });
        case "getUtxosByAddresses":
          return ok({
            entries: (params?.addresses ?? []).map((address: string) => ({
              address,
              outpoint: standInOutpointOf(address),
              utxoEntry: { amount: state.utxoAmountSompi, scriptPublicKey: spkHex(address), blockDaaScore: DAA - 100_000, isCoinbase: false }
            }))
          });
        case "getMempoolEntriesByAddresses":
          return ok({ entries: [] });
        case "getMempoolEntry":
          if (state.mempool.includes(String(params?.transactionId ?? "").toLowerCase())) {
            const held = String(params.transactionId).toLowerCase();
            // the whole entry, in the node's own spelling (`is_orphan`): the official client reads every field of it
            return ok({
              mempoolEntry: {
                fee: 2000,
                is_orphan: false,
                transaction: {
                  version: 0,
                  inputs: [],
                  outputs: [],
                  lockTime: 0,
                  subnetworkId: "0".repeat(40),
                  gas: 0,
                  payload: "",
                  mass: 0,
                  verboseData: { transactionId: held, hash: held, computeMass: 0, blockHash: "0".repeat(64), blockTime: 0 }
                }
              }
            });
          }
          return err("transaction does not exist in mempool");
        case "submitTransaction":
          submitted.push(params?.transaction);
          switch (state.submit) {
            case "reject":
              return err("Rejected transaction: the stand-in refuses it");
            case "silent":
              return;
            case "drop":
              socket.terminate();
              return;
            case "other-txid":
              return ok({ transactionId: "ee".repeat(32) });
            default:
              return ok({ transactionId: officialTxIdOf(params?.transaction) });
          }
        default:
          return err(`stand-in does not implement ${method}`);
      }
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}`,
    state,
    methods,
    submitted,
    submits: () => methods.filter((m) => /^submitTransaction/.test(m)).length,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      })
  };
}

/** A workspace whose `mainnet` network is the stand-in (allowPublic, as a real mainnet workspace needs). */
export function writeMainnetConfig(dir: string, rpcUrl: string, extra = ""): void {
  fs.writeFileSync(
    path.join(dir, "hardkas.config.ts"),
    `export default {
      experimental: true,
      networks: { mainnet: { kind: "kaspa-rpc", network: "mainnet", rpcUrl: ${JSON.stringify(rpcUrl)}, allowMainnet: true${extra} } },
      execution: { default: "mainnet", targets: { mainnet: { mode: "rpc", domain: "kaspa-l1", network: "mainnet", networkConfig: "mainnet" } } },
      network: { allowPublic: true }
    };\n`
  );
}

export function makeMainnetWorkspace(rpcUrl: string, made: string[], extra = "", parent = os.tmpdir()): string {
  const dir = fs.mkdtempSync(path.join(parent, "hk-door-"));
  made.push(dir);
  fs.mkdirSync(path.join(dir, ".hardkas"), { recursive: true });
  writeMainnetConfig(dir, rpcUrl, extra);
  return dir;
}

/** The KasWare extension, signing with a throwaway key (what `connectBrowserWallet("kasware")` drives). */
export function fakeKaswareWindow(privHex: string, address: string) {
  return {
    kasware: {
      async requestAccounts() {
        return [address];
      },
      async getAccounts() {
        return [address];
      },
      async getNetwork() {
        return "kaspa_mainnet";
      },
      async getPublicKey() {
        return String(new (kaspa().PrivateKey)(privHex).toPublicKey().toString());
      },
      on() {},
      removeListener() {},
      async signPskt(arg: any) {
        const tx = kaspa().Transaction.deserializeFromSafeJSON(arg.txJsonString);
        return kaspa().signTransaction(tx, [new (kaspa().PrivateKey)(privHex)], true).serializeToSafeJSON();
      }
    }
  };
}

/** A payment planned, handed to the stand-in KasWare, signed and verified (the browser wallet route). */
export async function walletPayment(sdk: any, pk: string, to: string, amount = "1") {
  const sender = mainnetAddressOf(pk);
  const { plan, request } = await prepareWalletPayment(sdk, { address: sender, to, amount });
  const session = await connectBrowserWallet("kasware", { networkId: "mainnet", window: fakeKaswareWindow(pk, sender) });
  const walletSigned = await session.signTransaction(request);
  const completed = await completeWalletPayment(sdk, { plan, request, returned: walletSigned.returned });
  return { plan, request, completed };
}

/**
 * An input authorizer that is not one of HardKAS's classes: it signs with the key it holds (what any program, or a
 * wallet bridge, can hand `tx.sign` or the accounts signer).
 */
export function keyAuthorizer(pk: string) {
  return {
    authorize: () => ({
      kind: "wasm-signer" as const,
      signer: {
        signInput: (ctx: any) => {
          const signedTx = ctx.wasm.signTransaction(ctx.wasmTransaction, [new ctx.wasm.PrivateKey(pk)], false);
          const script = (signedTx.inputs as any[])[ctx.inputIndex].signatureScript;
          return typeof script === "string" ? script : Buffer.from(script).toString("hex");
        }
      }
    })
  };
}

/**
 * What a careful attacker does with a plan file (REVIEW.md 16.4, R14): one more output to `attacker`, taken from the
 * change, the header (to, amountSompi) untouched, mass and fee recomputed with HardKAS's own exported helpers at the
 * plan's fee rate, and the identity sealed again. No key and no secret is needed.
 */
export function alterPlanCarefully(plan: any, attacker: string, diverted: bigint): any {
  const altered: any = JSON.parse(JSON.stringify(plan));
  const template = altered.outputs[0];
  const extra: any = { ...template, address: attacker, amountSompi: diverted.toString() };
  if (typeof template.scriptPublicKey === "string") extra.scriptPublicKey = spkHex(attacker);
  altered.outputs = [...altered.outputs, extra];
  const inputs: bigint = altered.inputs.reduce((s: bigint, i: any) => s + BigInt(i.amountSompi), 0n);
  const paid = (): bigint => altered.outputs.reduce((s: bigint, o: any) => s + BigInt(o.amountSompi), 0n);
  const rate = BigInt(plan.estimatedFeeSompi) / (BigInt(plan.estimatedMass || 0) || 1n);
  let fee = BigInt(plan.estimatedFeeSompi);
  for (let round = 0; round < 6; round++) {
    altered.change = { ...altered.change, amountSompi: (inputs - paid() - fee).toString() };
    altered.estimatedFeeSompi = fee.toString();
    const mass = recomputeMass(altered);
    altered.estimatedMass = typeof plan.estimatedMass === "number" ? Number(mass) : mass.toString();
    const relay = planRelayMinimum(altered)?.relayFeeSompi ?? 0n;
    const next = mass * rate > relay ? mass * rate : relay;
    if (next === fee) break;
    fee = next;
  }
  delete altered.contentHash;
  finalizeTxPlanIdentity(altered);
  return altered;
}

/** Every file under `dir`, relative, sorted. */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).replace(/\\/g, "/"));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

/** The code a refusal carries (synchronous or not); undefined when nothing was thrown. */
export async function codeOf(run: () => unknown): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (e: any) {
    return typeof e?.code === "string" ? e.code : `(no code) ${String(e?.message ?? e)}`;
  }
}
