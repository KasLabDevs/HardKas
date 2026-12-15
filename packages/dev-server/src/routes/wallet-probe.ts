import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  HardkasSchemas,
  MAINNET_WALLET_SIGNING_ENABLED,
  compileSilverScript,
  declaredNetworkIdOf,
  getSilContract,
  isMainnetNetworkId,
  silContractBytecodeHex,
  silverP2shAddress,
  silverP2shLock,
  type SilArtifactValue
} from "@hardkas/core";
import { ARTIFACT_VERSION, CURRENT_HASH_VERSION, HARDKAS_VERSION, calculateContentHash, decodeKaspaAddress } from "@hardkas/artifacts";
import { finalizeSilverSpend, prepareSilverSpend, type SilverDraftArg } from "@hardkas/accounts";
import {
  Hardkas,
  completeWalletPayment,
  formatWalletSignSummary,
  prepareWalletPayment,
  silverSpendSignatureFromWallet,
  silverSpendWalletRequest,
  verifyWalletMessage,
  type WalletSignRequest
} from "@hardkas/sdk";
import { isMainnetDevServerNetwork } from "./dev-autosign.js";
import { AMOUNT_SOMPI_RULE, exactSompiOf } from "./sompi.js";

/*
 * R3-C · the wallet probe: a page the owner opens with his real browser wallet (KasWare, Kaspire, Kastle) to check what
 * each one does on simnet or Testnet-10 (run on Testnet-10 on 21-nov-2026 with all three; Kastle's payment path, its
 * signTx, is new since and waits for the next run). It shows the exact call the session makes (walletSignCallOf).
 * LOOPBACK ONLY (a request from any other address is refused, whatever
 * the server's host settings). Nothing is sent unless the owner presses the separate send button, which goes through
 * HardKAS's own send route (POST /api/tx/send: send guard, one submission per txId, the records).
 *
 *   GET  /wallet-probe                 the page (no secret in it; the API needs the token of .hardkas/dev-server-token)
 *   GET  /wallet-probe/sdk/<file>.js   the SDK's browser entry (@hardkas/sdk/client: the browser wallet signer) and its
 *                                      chunks, read from the installed package's dist; nothing else is served
 *   GET  /api/wallet-probe/network     the network this server's workspace runs on (mainnet: refused while
 *                                      MAINNET_WALLET_SIGNING_ENABLED is off, as in this release)
 *   POST /api/wallet-probe/payment     { address, to, amountSompi }: HardKAS plans a P2PK payment from the wallet's
 *                                      address (prepareWalletPayment) and answers the request the wallet signs
 *   POST /api/wallet-probe/complete    { txId, returned }: HardKAS checks what the wallet returned in full (every
 *                                      signature against the address's key over its own signature hash) and signs the
 *                                      plan with it (completeWalletPayment; the signed artifact stored). Nothing is sent.
 *   POST /api/wallet-probe/verify-message  { address, message, returned }: the wallet's signMessage answer (any of the
 *                                      three shapes of the notes) verified with kaspa-wasm against the address.
 */

export interface WalletProbeRoutesOptions {
  /** Where the SDK's browser entry is (default: the dist directory of the installed @hardkas/sdk). */
  readonly sdkDistDir?: string | undefined;
  /** The SDK instance for a request (default: the workspace's, HARDKAS_ROOT or the working directory). */
  readonly openSdk?: (() => Promise<Hardkas>) | undefined;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const SERVED_FILE = /^(?:client|chunk-[A-Za-z0-9_-]+)\.js$/;
const MAX_PENDING = 16;

/** The peer of a request (@hono/node-server's socket), or undefined when the runtime does not say. */
function remoteAddressOf(c: any): string | undefined {
  const a = c?.env?.incoming?.socket?.remoteAddress;
  return typeof a === "string" ? a : undefined;
}

function defaultSdkDistDir(): string | undefined {
  try {
    return path.dirname(createRequire(import.meta.url).resolve("@hardkas/sdk/client"));
  } catch {
    return undefined;
  }
}

const errorBody = (code: string, message: string) => ({ ok: false, error: { code, message } });
const codeOf = (e: unknown) => (typeof (e as any)?.code === "string" ? (e as any).code : "HARDKAS_DEV_ERROR");
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export function createWalletProbeRoutes(options: WalletProbeRoutesOptions = {}) {
  const routes = new Hono();
  const pending = new Map<string, { plan: any; request: WalletSignRequest }>();
  const pendingContracts = new Map<string, any>();
  const verifiedContracts = new Map<string, any>();
  const openSdk = options.openSdk ?? (() => Hardkas.create({ cwd: process.env.HARDKAS_ROOT || process.cwd() }));

  // loopback only, decided on the peer's address (fail closed when the runtime does not name one)
  routes.use("/wallet-probe/*", async (c, next) => {
    const peer = remoteAddressOf(c);
    if (peer === undefined || !LOOPBACK.has(peer)) return c.json(errorBody("WALLET_PROBE_LOOPBACK_ONLY", "The wallet probe answers loopback requests only."), 403);
    await next();
  });
  routes.use("/wallet-probe", async (c, next) => {
    const peer = remoteAddressOf(c);
    if (peer === undefined || !LOOPBACK.has(peer)) return c.json(errorBody("WALLET_PROBE_LOOPBACK_ONLY", "The wallet probe answers loopback requests only."), 403);
    await next();
  });
  routes.use("/api/wallet-probe/*", async (c, next) => {
    const peer = remoteAddressOf(c);
    if (peer === undefined || !LOOPBACK.has(peer)) return c.json(errorBody("WALLET_PROBE_LOOPBACK_ONLY", "The wallet probe answers loopback requests only."), 403);
    await next();
  });

  routes.get("/wallet-probe", (c) => c.html(PROBE_PAGE));

  routes.get("/wallet-probe/sdk/:file", (c) => {
    const file = c.req.param("file");
    const dir = options.sdkDistDir ?? defaultSdkDistDir();
    if (!SERVED_FILE.test(file) || dir === undefined) return c.text("not found", 404);
    const full = path.join(dir, file);
    if (path.dirname(full) !== path.resolve(dir) || !fs.existsSync(full)) return c.text("not found", 404);
    const body = fs.readFileSync(full, "utf8");
    if (file === "client.js" && !body.includes("connectBrowserWallet")) {
      return c.text("// this @hardkas/sdk build has no browser wallet signer (connectBrowserWallet): rebuild @hardkas/sdk", 503);
    }
    return c.body(body, 200, { "Content-Type": "text/javascript; charset=utf-8" });
  });

  /** The SDK of this request; refuses mainnet when external-wallet signing is disabled in policy. */
  async function withSdk<T>(f: (sdk: Hardkas, networkId: string, isMainnet: boolean) => Promise<T>): Promise<T> {
    const sdk = await openSdk();
    try {
      const network = String(sdk.network);
      const isMainnet = isMainnetDevServerNetwork(network, (sdk as any).sdkConfig ?? sdk.config?.config);
      if (isMainnet && !MAINNET_WALLET_SIGNING_ENABLED) {
        throw Object.assign(new Error("The wallet probe never plans, signs or sends on mainnet. Nothing was planned."), { code: "MAINNET_SIGNING_DISABLED" });
      }
      return await f(sdk, declaredNetworkIdOf(sdk.config.config, network) ?? network, isMainnet);
    } finally {
      await sdk.close?.();
    }
  }

  const PROBE_SILVER_SOURCE = [
    "pragma silverscript ^0.1.0;",
    "contract TransferWithTimeout(pubkey sender, pubkey recipient, int period) {",
    "    entry transfer(sig recipientSig) { require(checkSig(recipientSig, recipient)); }",
    "    entry reclaim(sig senderSig) { require(checkSig(senderSig, sender)); require(this.ageDaa >= period); }",
    "}"
  ].join("\n");

  const probeErr = (c: any, e: unknown, status: 400 | 403 | 500 = 400) => {
    const err = e as any;
    const code = typeof err?.code === "string" && err.code.length > 0 ? err.code : "WALLET_PROBE_ERROR";
    const message = err instanceof Error ? err.message : String(e);
    return c.json({ ok: false, error: { code, message } }, status);
  };

  const assertContractProbeAllowed = (isMainnet: boolean, declaredNetwork: string, ...addresses: Array<string | undefined>) => {
    if (isMainnet || isMainnetNetworkId(declaredNetwork)) {
      throw Object.assign(
        new Error("Mainnet contract and SilverScript signing is disabled in this HardKAS release (every path refuses it). Nothing was planned or asked."),
        { code: "MAINNET_SIGNING_DISABLED" }
      );
    }
    for (const addr of addresses) {
      if (!addr) continue;
      const decoded = decodeKaspaAddress(addr);
      if (decoded?.prefix === "kaspa") {
        throw Object.assign(
          new Error(`Mainnet address '${addr}' is refused for contract and SilverScript probes. Nothing was planned or asked.`),
          { code: "MAINNET_SIGNING_DISABLED" }
        );
      }
    }
  };

  const walletPubkeyFromAddress = (address: string) => {
    const decoded = typeof address === "string" ? decodeKaspaAddress(address) : undefined;
    if (!decoded || decoded.version !== 0 || decoded.payload.length !== 32) {
      throw Object.assign(
        new Error(`${String(address)} is not a Schnorr P2PK address: cannot derive TransferWithTimeout keys.`),
        { code: "WALLET_ADDRESS_UNSUPPORTED" }
      );
    }
    return { bytes: Array.from(decoded.payload), hex: Buffer.from(decoded.payload).toString("hex") };
  };

  const buildProbeContract = async (declaredNetwork: string, address: string) => {
    const { bytes: pubkeyBytes, hex: pubkeyHex } = walletPubkeyFromAddress(address);
    const silArgs: SilArtifactValue[] = [
      { kind: "bytes", value: Uint8Array.from(pubkeyBytes) },
      { kind: "bytes", value: Uint8Array.from(pubkeyBytes) },
      { kind: "int", value: 1n }
    ];
    const v1ConstructorArgs = [
      { kind: "bytes" as const, value: pubkeyBytes },
      { kind: "bytes" as const, value: pubkeyBytes },
      { kind: "int" as const, value: "1" }
    ];
    const compiled = await compileSilverScript({ source: PROBE_SILVER_SOURCE, constructorArgs: silArgs });
    const { contract } = getSilContract(compiled.artifact, "TransferWithTimeout");
    const bytecodeHex = silContractBytecodeHex(contract);
    const lockingScript = silverP2shLock(bytecodeHex);
    const contractAddress = silverP2shAddress(bytecodeHex, declaredNetwork);
    const draft: Record<string, unknown> = {
      schema: HardkasSchemas.SilverCompileV1,
      version: ARTIFACT_VERSION,
      mode: "rpc",
      hashVersion: CURRENT_HASH_VERSION,
      hardkasVersion: HARDKAS_VERSION,
      createdAt: new Date().toISOString(),
      networkId: declaredNetwork,
      capability: "silver.compile.v1",
      source: {
        path: "wallet-probe/TransferWithTimeout.sil",
        sha256: compiled.provenance.sourceSha256,
        text: PROBE_SILVER_SOURCE
      },
      provenance: compiled.provenance,
      artifactJson: Buffer.from(compiled.artifactBytes).toString("utf8"),
      contracts: [
        {
          name: "TransferWithTimeout",
          entries: Object.fromEntries(Object.entries(contract.entries).map(([e, v]) => [e, v.dispatch_tag])),
          lockingScript,
          address: contractAddress
        }
      ]
    };
    const contentHash = calculateContentHash(draft, CURRENT_HASH_VERSION);
    const compileRecord = { ...draft, contentHash };
    return { pubkeyHex, compiled, contractAddress, lockingScript, v1ConstructorArgs, compileRecord };
  };

  const parseOutpoint = (raw: unknown): { transactionId: string; index: number } | undefined => {
    if (raw === undefined || raw === null || raw === "") return undefined;
    if (typeof raw === "string") {
      const m = /^([0-9a-fA-F]{64}):(\d+)$/.exec(raw.trim());
      if (!m) throw Object.assign(new Error("Outpoint must be <64-hex-txid>:<index>."), { code: "INVALID_OUTPOINT" });
      return { transactionId: m[1]!.toLowerCase(), index: Number(m[2]) };
    }
    if (typeof raw === "object" && typeof (raw as any).transactionId === "string" && Number.isInteger((raw as any).index)) {
      const txId = (raw as any).transactionId.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(txId) || (raw as any).index < 0) {
        throw Object.assign(new Error("Invalid outpoint object."), { code: "INVALID_OUTPOINT" });
      }
      return { transactionId: txId, index: (raw as any).index };
    }
    throw Object.assign(new Error("Outpoint must be <64-hex-txid>:<index> or { transactionId, index }."), { code: "INVALID_OUTPOINT" });
  };

  routes.post("/api/wallet-probe/contract-status", async (c) => {
    try {
      const body = await c.req.json();
      const address = String(body?.address ?? "").trim();
      if (!address) return c.json({ ok: false, error: { code: "INVALID_ADDRESS", message: "address is required" } }, 400);
      return await withSdk(async (sdk, declaredNetwork, isMainnet) => {
        assertContractProbeAllowed(isMainnet, declaredNetwork, address);
        const built = await buildProbeContract(declaredNetwork, address);
        const listed = (await sdk.rpc.getUtxosByAddress(built.contractAddress)) as any[];
        return c.json({
          ok: true,
          data: {
            contractName: "TransferWithTimeout",
            contractAddress: built.contractAddress,
            compileDigest: String(built.compileRecord.contentHash),
            utxos: listed.map((u) => ({
              outpoint: `${String(u.outpoint?.transactionId ?? "").toLowerCase()}:${Number(u.outpoint?.index ?? 0)}`,
              amountSompi: String(u.amountSompi ?? "0"),
              blockDaaScore: String(u.blockDaaScore ?? "0"),
              isCoinbase: Boolean(u.isCoinbase)
            }))
          }
        });
      });
    } catch (e) {
      return probeErr(c, e);
    }
  });

  routes.post("/api/wallet-probe/silver-fund", async (c) => {
    try {
      const body = await c.req.json();
      const address = String(body?.address ?? "").trim();
      const amountSompi = exactSompiOf(body?.amountSompi);
      if (!address) return c.json({ ok: false, error: { code: "INVALID_ADDRESS", message: "address is required" } }, 400);
      if (amountSompi === undefined || amountSompi <= 0n) {
        return c.json({ ok: false, error: { code: "INVALID_AMOUNT", message: AMOUNT_SOMPI_RULE } }, 400);
      }
      return await withSdk(async (sdk, declaredNetwork, isMainnet) => {
        assertContractProbeAllowed(isMainnet, declaredNetwork, address);
        const built = await buildProbeContract(declaredNetwork, address);
        const { plan, request } = await prepareWalletPayment(sdk, {
          address,
          to: built.contractAddress,
          amount: amountSompi
        });
        pending.set(request.txId, { plan, request });
        const outIndex = Array.isArray((plan as any).outputs)
          ? Math.max(0, (plan as any).outputs.findIndex((o: any) => String(o.address) === built.contractAddress))
          : 0;
        return c.json({
          ok: true,
          data: {
            contractAddress: built.contractAddress,
            expectedOutpoint: `${request.txId}:${outIndex}`,
            request,
            summary: {
              txId: request.txId,
              from: address,
              to: built.contractAddress,
              amountSompi: String(amountSompi),
              feeSompi: String((plan as any).estimatedFeeSompi ?? "")
            },
            formattedSummary: request.summary ? formatWalletSignSummary(request.summary) : undefined
          }
        });
      });
    } catch (e) {
      return probeErr(c, e);
    }
  });

  routes.post("/api/wallet-probe/contract-spend", async (c) => {
    try {
      const body = await c.req.json();
      const address = String(body?.address ?? "").trim();
      const to = String(body?.to ?? address).trim();
      const txVersion = body?.txVersion === "v0" ? "v0" : "v1";
      const requestedOutpoint = parseOutpoint(body?.outpoint);
      if (!address) return c.json({ ok: false, error: { code: "INVALID_ADDRESS", message: "address is required" } }, 400);
      return await withSdk(async (sdk, declaredNetwork, isMainnet) => {
        assertContractProbeAllowed(isMainnet, declaredNetwork, address, to);
        const built = await buildProbeContract(declaredNetwork, address);
        const listed = (await sdk.rpc.getUtxosByAddress(built.contractAddress)) as any[];
        const picked = requestedOutpoint
          ? listed.find(
              (u) =>
                String(u.outpoint?.transactionId ?? "").toLowerCase() === requestedOutpoint.transactionId &&
                Number(u.outpoint?.index) === requestedOutpoint.index
            )
          : listed[0];
        if (!picked) {
          throw Object.assign(
            new Error(
              requestedOutpoint
                ? `Outpoint ${requestedOutpoint.transactionId}:${requestedOutpoint.index} is not unspent at ${built.contractAddress}.`
                : `No unspent UTXO found at ${built.contractAddress}. Fund the contract first and wait for confirmation.`
            ),
            { code: "CONTRACT_UTXO_NOT_FOUND" }
          );
        }
        const outpoint = {
          transactionId: String(picked.outpoint.transactionId).toLowerCase(),
          index: Number(picked.outpoint.index)
        };

        if (txVersion === "v0") {
          const amountSompi = BigInt(picked.amountSompi);
          const utxo = {
            outpoint,
            amountSompi,
            scriptPublicKey: built.lockingScript,
            blockDaaScore: BigInt(picked.blockDaaScore ?? 0),
            isCoinbase: Boolean(picked.isCoinbase ?? false)
          };
          const args: SilverDraftArg[] = [{ kind: "signer", signer: address }];
          let fee = 10_000n;
          if (amountSompi <= fee) fee = 2_000n;
          const makeDraft = (f: bigint) => {
            if (amountSompi <= f) {
              throw Object.assign(new Error(`Contract UTXO (${amountSompi} sompi) cannot cover minimum fee (${f} sompi).`), {
                code: "INSUFFICIENT_FUNDS"
              });
            }
            return prepareSilverSpend({
              artifact: built.compiled.artifact,
              contractName: "TransferWithTimeout",
              entry: "transfer",
              args,
              utxo,
              outputs: [{ address: to, amountSompi: amountSompi - f }],
              networkId: declaredNetwork
            });
          };
          let draft: ReturnType<typeof prepareSilverSpend>;
          for (let attempt = 0; ; attempt++) {
            try {
              draft = makeDraft(fee);
              break;
            } catch (e: any) {
              const minFee = e?.minimumFeeSompi ?? e?.metadata?.minimumFeeSompi;
              if (attempt < 3 && e?.code === "FEE_BELOW_NETWORK_MINIMUM" && minFee !== undefined) {
                fee = BigInt(minFee);
                continue;
              }
              throw e;
            }
          }
          const request = silverSpendWalletRequest(draft, address);
          pendingContracts.set(request.txId, {
            mode: "v0",
            declaredNetwork,
            draft,
            artifact: built.compiled.artifact,
            args,
            request
          });
          return c.json({
            ok: true,
            data: {
              txVersion: "v0",
              contractAddress: built.contractAddress,
              outpoint: `${outpoint.transactionId}:${outpoint.index}`,
              request,
              summary: {
                txId: request.txId,
                purpose: request.purpose,
                autoFinalized: request.autoFinalized,
                from: built.contractAddress,
                to,
                inputSompi: String(amountSompi),
                feeSompi: draft.feeSompi
              }
            }
          });
        }

        const compileRecords = [built.compileRecord];
        const plan = await sdk.covenants.planContractSpend(
          {
            outpoint,
            contract: {
              compileRecord: {
                contentHash: String(built.compileRecord.contentHash),
                artifactSha256: built.compiled.provenance.artifactSha256
              },
              contract: "TransferWithTimeout",
              constructorArgs: built.v1ConstructorArgs,
              entry: "transfer",
              args: [{ kind: "signer", signer: address }]
            },
            payments: [],
            sweepTo: to,
            computeBudget: "estimate"
          },
          { compileRecords }
        );
        const draft = await sdk.covenants.prepareDraft(plan, {
          compileRecords,
          keys: {
            publicKeyOf: (signer: string) => (signer === address ? built.pubkeyHex : undefined),
            privateKeyOf: () => {
              throw Object.assign(new Error("Browser wallet signs externally"), { code: "WALLET_KEY_EXTERNAL" });
            }
          }
        });
        const request = await sdk.covenants.walletDraftRequest(draft, plan, address);
        pendingContracts.set(request.txId, {
          mode: "v1",
          declaredNetwork,
          plan,
          draft,
          request,
          compileRecord: built.compileRecord
        });
        return c.json({
          ok: true,
          data: {
            txVersion: "v1",
            contractAddress: built.contractAddress,
            outpoint: `${outpoint.transactionId}:${outpoint.index}`,
            request,
            summary: {
              txId: request.txId,
              purpose: request.purpose,
              autoFinalized: request.autoFinalized,
              from: built.contractAddress,
              to,
              feeSompi: String(plan?.estimatedFeeSompi ?? plan?.body?.estimatedFeeSompi ?? ""),
              computeBudget: plan?.body?.inputs?.[0]?.computeBudget ?? null
            }
          }
        });
      });
    } catch (e) {
      return probeErr(c, e);
    }
  });

  routes.post("/api/wallet-probe/contract-complete", async (c) => {
    try {
      const body = await c.req.json();
      const txId = String(body?.txId ?? "");
      return await withSdk(async (sdk, declaredNetwork, isMainnet) => {
        assertContractProbeAllowed(isMainnet, declaredNetwork);
        const entry = pendingContracts.get(txId);
        if (!entry) {
          return c.json({ ok: false, error: { code: "WALLET_REQUEST_UNKNOWN", message: `no pending contract spend for ${txId}` } }, 400);
        }
        assertContractProbeAllowed(isMainnet, declaredNetwork, entry.request?.address);
        if (entry.mode === "v0") {
          const sig = silverSpendSignatureFromWallet(entry.draft, entry.request, body?.returned);
          const finalized = finalizeSilverSpend(entry.draft, entry.artifact, entry.args, { [entry.request.address]: sig });
          pendingContracts.delete(txId);
          verifiedContracts.set(finalized.txId, { mode: "v0", finalized, sentResult: undefined });
          return c.json({
            ok: true,
            data: {
              verdict: "VERIFIED",
              txVersion: "v0",
              txId: finalized.txId,
              signatureScriptHex: finalized.signatureScriptHex
            }
          });
        }
        const filled = await sdk.covenants.fillDraftFromWallet(entry.draft, entry.plan, entry.request, body?.returned);
        const finalized = await sdk.covenants.finalizeDraft(filled, entry.plan, { compileRecords: [entry.compileRecord] });
        pendingContracts.delete(txId);
        verifiedContracts.set(finalized.txId, {
          mode: "v1",
          finalized,
          compileRecord: entry.compileRecord,
          sentResult: undefined
        });
        const rawObj = (() => {
          let raw: any = finalized.signed?.signedTransaction?.payload ?? finalized.signed?.rawTransaction ?? finalized.signed?.transaction;
          if (typeof raw === "string") {
            try { raw = JSON.parse(raw); } catch { raw = undefined; }
          }
          return raw;
        })();
        const signatureScripts = Array.isArray(rawObj?.inputs)
          ? rawObj.inputs.map((i: any) => String(i?.signatureScript ?? i?.signature_script ?? ""))
          : [];
        return c.json({
          ok: true,
          data: {
            verdict: "VERIFIED",
            txVersion: "v1",
            txId: finalized.txId,
            signed: finalized.signed,
            signatureScripts
          }
        });
      });
    } catch (e) {
      return probeErr(c, e);
    }
  });

  routes.post("/api/wallet-probe/contract-send", async (c) => {
    try {
      const body = await c.req.json();
      const txId = String(body?.txId ?? "");
      return await withSdk(async (sdk, declaredNetwork, isMainnet) => {
        assertContractProbeAllowed(isMainnet, declaredNetwork);
        const entry = verifiedContracts.get(txId);
        if (!entry) {
          return c.json({ ok: false, error: { code: "WALLET_CONTRACT_NOT_VERIFIED", message: `no verified contract transaction for ${txId}` } }, 400);
        }
        if (entry.sentResult) {
          return c.json({ ok: true, data: { ...entry.sentResult, alreadySubmitted: true } });
        }
        if (entry.mode === "v0") {
          const submitted = await sdk.rpc.submitTransaction(entry.finalized.rpcTransaction, { expectedTxId: entry.finalized.txId } as any);
          const result = {
            txVersion: "v0",
            outcome: "submitted",
            txId: String((submitted as any)?.transactionId ?? entry.finalized.txId)
          };
          entry.sentResult = result;
          return c.json({ ok: true, data: result });
        }
        const sent = await sdk.covenants.send(entry.finalized.signed, { compileRecords: [entry.compileRecord] });
        const result = {
          txVersion: "v1",
          outcome: sent?.rejection ? "rejected" : "submitted",
          txId: sent?.txId ?? entry.finalized.txId,
          alreadySubmitted: sent?.alreadySubmitted ?? false,
          ...(sent?.rejection ? { rejection: sent.rejection } : {}),
          ...(sent?.submission ? { submission: sent.submission } : {})
        };
        entry.sentResult = result;
        return c.json({ ok: true, data: result });
      });
    } catch (e) {
      return probeErr(c, e);
    }
  });

  routes.get("/api/wallet-probe/network", async (c) => {
    try {
      return c.json({ ok: true, data: await withSdk(async (sdk, networkId, isMainnet) => ({ network: String(sdk.network), networkId, mode: sdk.execution.mode, isMainnet })) });
    } catch (e) {
      return c.json(errorBody(codeOf(e), messageOf(e)), 400);
    }
  });

  routes.post("/api/wallet-probe/payment", async (c) => {
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody("BAD_REQUEST", "a JSON body { address, to, amountSompi } is required"), 400);
    }
    // BETA-FIX: the amount read exactly (a JSON number past 2^53 - 1 is refused, never rounded)
    const amountSompi = exactSompiOf(body?.amountSompi);
    if (typeof body?.address !== "string" || typeof body?.to !== "string" || amountSompi === undefined) {
      return c.json(errorBody("BAD_REQUEST", `address and to are required; ${AMOUNT_SOMPI_RULE}`), 400);
    }
    try {
      const data = await withSdk(async (sdk, _networkId, isMainnet) => {
        const { plan, request } = await prepareWalletPayment(sdk, { address: body.address, to: body.to, amount: amountSompi });
        pending.set(request.txId, { plan, request });
        while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string);
        return {
          request,
          summary: request.summary,
          ...(request.summary ? { formattedSummary: formatWalletSignSummary(request.summary) } : {}),
          isMainnet,
          plan: {
            artifactId: (plan as any).contentHash,
            networkId: (plan as any).networkId,
            from: (plan as any).from?.address,
            to: (plan as any).to?.address,
            amountSompi: String((plan as any).amountSompi),
            feeSompi: String((plan as any).estimatedFeeSompi),
            inputs: ((plan as any).inputs ?? []).length,
            change: (plan as any).change ? String((plan as any).change.amountSompi) : "0"
          }
        };
      });
      return c.json({ ok: true, data: json(data) });
    } catch (e) {
      return c.json(errorBody(codeOf(e), messageOf(e)), 400);
    }
  });

  routes.post("/api/wallet-probe/complete", async (c) => {
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody("BAD_REQUEST", "a JSON body { txId, returned } is required"), 400);
    }
    const entry = typeof body?.txId === "string" ? pending.get(body.txId) : undefined;
    if (!entry) return c.json(errorBody("WALLET_REQUEST_MISMATCH", "no payment this server planned has that txId (plan it again). Nothing was signed."), 400);
    try {
      const data = await withSdk(async (sdk) => {
        const { signed, txId, check } = await completeWalletPayment(sdk, { plan: entry.plan, request: entry.request, returned: body.returned });
        return { verdict: "VERIFIED", txId, signedArtifactId: (signed as any).contentHash, signed, signatures: check.signatures };
      });
      return c.json({ ok: true, data: json(data) });
    } catch (e) {
      return c.json(errorBody(codeOf(e), messageOf(e)), 400);
    }
  });

  routes.post("/api/wallet-probe/verify-message", async (c) => {
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody("BAD_REQUEST", "a JSON body { address, message, returned } is required"), 400);
    }
    if (typeof body?.address !== "string" || typeof body?.message !== "string") {
      return c.json(errorBody("BAD_REQUEST", "address and message (strings) are required"), 400);
    }
    try {
      // mainnet refused for the server's network too (the address's own prefix is refused by the verification), both
      // only while MAINNET_WALLET_SIGNING_ENABLED is off (as in this release)
      const data = await withSdk(async () => {
        const v = verifyWalletMessage({ address: body.address, message: body.message, returned: body.returned });
        return { verdict: "VERIFIED", shape: v.shape, publicKey: v.publicKey, signatureHex: v.signatureHex, ...(v.statedAddress ? { statedAddress: v.statedAddress } : {}) };
      });
      return c.json({ ok: true, data });
    } catch (e) {
      return c.json(errorBody(codeOf(e), messageOf(e)), 400);
    }
  });

  return routes;
}

export const walletProbeRoutes = createWalletProbeRoutes();

/** The probe page. Plain HTML and one module script; the SDK's browser entry is loaded from this server. */
const PROBE_PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HardKAS wallet probe</title>
<style>
  body { font: 14px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 960px; padding: 16px; }
  fieldset { margin: 12px 0; border: 1px solid #999; }
  pre { white-space: pre-wrap; word-break: break-all; background: #f3f3f3; padding: 8px; max-height: 280px; overflow: auto; }
  .ok { color: #11692b; font-weight: 600; } .bad { color: #a40e0e; font-weight: 600; }
  input[type=text] { width: 100%; box-sizing: border-box; }
  button { margin: 4px 4px 4px 0; }
</style>
</head>
<body>
<h1>HardKAS wallet probe</h1>
<p>Loopback only. HardKAS plans, the wallet signs, HardKAS checks. Nothing is sent unless you press <b>Send through HardKAS</b>.</p>
<fieldset><legend>0 · Dev server token</legend>
  <input id="token" type="text" placeholder="paste the content of .hardkas/dev-server-token">
  <button id="network">Read the server's network</button> <span id="net"></span>
</fieldset>
<fieldset><legend>1 · Wallet</legend>
  <button id="detect">Detect wallets</button>
  <select id="kind"><option>kasware</option><option>kaspire</option><option>kastle</option></select>
  <button id="connect">Connect</button>
  <pre id="wallet">-</pre>
</fieldset>
<fieldset><legend>2 · A small payment HardKAS plans</legend>
  <label>To <input id="to" type="text" placeholder="recipient address of the same network"></label>
  <label>Amount (sompi) <input id="amount" type="text" value="100000000"></label>
  <button id="sign">Plan and ask the wallet to sign</button>
  <pre id="request">-</pre>
  <pre id="verdict">-</pre>
</fieldset>
<fieldset><legend>3 · Send (optional, separate)</legend>
  <button id="send" disabled>Send through HardKAS</button>
  <pre id="sent">-</pre>
</fieldset>
<fieldset><legend>4 · Sign a message (nothing on chain)</legend>
  <label>Message <input id="message" type="text" value="HardKAS wallet probe"></label>
  <button id="signmsg">Ask the wallet to sign the message</button>
  <pre id="msgverdict">-</pre>
</fieldset>
<fieldset><legend>5 · Testnet-10 SilverScript / v1 Contract Spend (TransferWithTimeout)</legend>
  <div>Refused on mainnet (Option B). Connects to the wallet selected in section 1.</div>
  <button id="contractcheck">1. Compile TransferWithTimeout &amp; check contract UTXOs</button>
  <pre id="contractstatus">-</pre>
  <label>Fund amount (sompi) <input id="silverAmount" type="text" value="200000000"></label>
  <button id="silverfund">2a. Fund contract (sign + verify + broadcast P2PK)</button>
  <pre id="contractfundout">-</pre>
  <label>Mode <select id="contractTxVersion"><option value="v1" selected>tx v1 (walletDraftRequest)</option><option value="v0">tx v0 (silverSpendWalletRequest)</option></select></label>
  <label>Outpoint (blank = first unspent) <input id="contractOutpoint" type="text" value="" placeholder="txId:index"></label>
  <label>Spend recipient (blank = own wallet) <input id="contractTo" type="text" value=""></label>
  <button id="contractsign">2b. Plan &amp; ask wallet to sign contract spend</button>
  <pre id="contractcall">-</pre>
  <pre id="contractverdict">-</pre>
  <button id="contractsend" disabled>3. Broadcast verified contract spend</button>
  <pre id="contractsent">-</pre>
</fieldset>
<fieldset><legend>Wallet events</legend><pre id="events"></pre></fieldset>
<script type="module">
import { connectBrowserWallet, describeBrowserWallet, detectBrowserWallets, walletNetworkIdOf } from "/wallet-probe/sdk/client.js";
// read by name: an older SDK build without walletSignCallOf still loads the page
import * as sdkClient from "/wallet-probe/sdk/client.js";
const $ = (id) => document.getElementById(id);
const show = (id, v) => ($(id).textContent = typeof v === "string" ? v : JSON.stringify(v, null, 2));
const tokenBox = $("token");
try { tokenBox.value = sessionStorage.getItem("hk-probe-token") || ""; } catch {}
tokenBox.addEventListener("change", () => { try { sessionStorage.setItem("hk-probe-token", tokenBox.value.trim()); } catch {} });
async function api(method, url, body) {
  const headers = { Authorization: "Bearer " + tokenBox.value.trim(), "X-Hardkas-Request": "true" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.json();
}
let networkId, isMainnet = false, session, planned, verified;
const log = (line) => ($("events").textContent += new Date().toISOString() + "  " + line + "\n");
$("network").onclick = async () => {
  const r = await api("GET", "/api/wallet-probe/network");
  if (!r.ok) return show("net", r.error.code + ": " + r.error.message);
  networkId = r.data.networkId;
  isMainnet = Boolean(r.data.isMainnet);
  show("net", "server network: " + r.data.network + " (" + networkId + ", " + r.data.mode + (isMainnet ? ", MAINNET EXTERNAL WALLET" : "") + ")");
};
$("detect").onclick = () => {
  const found = detectBrowserWallets(window);
  show("wallet", { injected: found, methods: Object.fromEntries(found.map((k) => [k, describeBrowserWallet(k, window)])) });
};
$("connect").onclick = async () => {
  if (!networkId) return show("wallet", "read the server's network first (step 0)");
  const kind = $("kind").value;
  const p = window[kind];
  try {
    if (p && typeof p.on === "function") {
      p.on("accountsChanged", (x) => log(kind + " accountsChanged " + JSON.stringify(x)));
      p.on("networkChanged", (x) => log(kind + " networkChanged " + JSON.stringify(x)));
    }
    let raw = {};
    try { if (typeof p?.getNetwork === "function") raw.getNetwork = await p.getNetwork(); } catch (e) { raw.getNetwork = "threw: " + (e?.message || e); }
    session = await connectBrowserWallet(kind, { networkId, window, onDropped: (r) => log("session dropped: " + r) });
    show("wallet", { kind, address: session.address, networkId: session.networkId, networkEvidence: session.networkEvidence, statedPublicKey: session.statedPublicKey, walletRaw: raw, hardkasReadsWalletNetworkAs: walletNetworkIdOf(raw.getNetwork) ?? null });
    if (!$("to").value) $("to").value = session.address;
  } catch (e) {
    show("wallet", { refused: e.code || "ERROR", message: e.message });
  }
};
$("sign").onclick = async () => {
  $("send").disabled = true; verified = undefined;
  if (!session || !session.active) return show("request", "connect a wallet first");
  const r = await api("POST", "/api/wallet-probe/payment", { address: session.address, to: $("to").value.trim(), amountSompi: $("amount").value.trim() });
  if (!r.ok) return show("request", { refused: r.error.code, message: r.error.message });
  planned = r.data;
  // the call the session makes: KasWare and Kaspire signPskt with one object, Kastle signTx(networkId, txJson, scripts)
  const walletCall = typeof sdkClient.walletSignCallOf === "function"
    ? sdkClient.walletSignCallOf(session.kind, planned.request, session.address)
    : { method: "signPskt", args: [{ txJsonString: planned.request.txJsonString, options: { signInputs: planned.request.signInputs } }] };
  show("request", { summary: planned.formattedSummary || planned.summary, plan: planned.plan, walletCall: { wallet: session.kind, method: walletCall.method, args: walletCall.args } });
  let signed;
  try {
    signed = await session.signTransaction(planned.request);
  } catch (e) {
    const back = e.walletReturned === undefined ? undefined : typeof e.walletReturned === "string" ? e.walletReturned : JSON.stringify(e.walletReturned);
    return show("verdict", { browserCheck: "REFUSED", code: e.code || "ERROR", message: e.message, walletReturnedType: typeof e.walletReturned, walletReturned: back === undefined ? null : back.slice(0, 4000) });
  }
  const c = await api("POST", "/api/wallet-probe/complete", { txId: planned.request.txId, returned: signed.returned });
  const raw = typeof signed.returned === "string" ? signed.returned : JSON.stringify(signed.returned);
  if (!c.ok) return show("verdict", { browserCheck: "PASSED", hardkasCheck: "REFUSED", code: c.error.code, message: c.error.message, walletReturnedType: typeof signed.returned, walletReturned: raw.slice(0, 4000) });
  verified = c.data;
  show("verdict", { browserCheck: "PASSED", hardkasCheck: c.data.verdict, txId: c.data.txId, signedArtifactId: c.data.signedArtifactId, signatureScripts: signed.check.signatureScripts, walletReturnedType: typeof signed.returned, walletReturned: raw.slice(0, 4000) });
  $("send").disabled = false;
};
$("signmsg").onclick = async () => {
  if (!session || !session.active) return show("msgverdict", "connect a wallet first");
  const message = $("message").value;
  let signed;
  try {
    signed = await session.signMessage(message);
  } catch (e) {
    const back = e.walletReturned === undefined ? null : typeof e.walletReturned === "string" ? e.walletReturned : JSON.stringify(e.walletReturned);
    return show("msgverdict", { browserCheck: "REFUSED", code: e.code || "ERROR", message: e.message, walletReturnedType: typeof e.walletReturned, walletReturned: back });
  }
  const v = await api("POST", "/api/wallet-probe/verify-message", { address: session.address, message, returned: signed.returned });
  const raw = typeof signed.returned === "string" ? signed.returned : JSON.stringify(signed.returned);
  show("msgverdict", v.ok
    ? { browserShape: signed.signature.shape, hardkasCheck: v.data.verdict, publicKey: v.data.publicKey, walletReturnedType: typeof signed.returned, walletReturned: raw }
    : { browserShape: signed.signature.shape, hardkasCheck: "REFUSED", code: v.error.code, message: v.error.message, walletReturnedType: typeof signed.returned, walletReturned: raw });
};
$("send").onclick = async () => {
  if (!verified) return;
  $("send").disabled = true;
  const idempotencyKey = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) + "-wallet-probe";
  // MAINNET-ONE-DOOR-1: this page cannot confirm a mainnet send (a click here, or a field of the request, is what a
  // program can produce too). The dev server checks the transaction, then asks at the console of the computer it runs on.
  if (isMainnet) show("sent", "MAINNET: the dev server checks the transaction, then asks at the console of the computer it runs on. It shows every output, the inputs and the fee as the node lists them, and a six-digit code; type that code there to send it, anything else cancels. Nothing is sent until then.");
  const r = await api("POST", "/api/tx/send", { signedTx: verified.signed, idempotencyKey });
  show("sent", r.ok ? { outcome: r.data.outcome, txId: r.data.receipt?.txId ?? verified.txId, warnings: r.data.warnings } : { refused: r.error.code, message: r.error.message });
  // not confirmed at the terminal: nothing was sent, so the same signed transaction can be asked for again
  if (!r.ok && r.error.code === "MAINNET_CONFIRMATION_REQUIRED") $("send").disabled = false;
};

let verifiedContract = null;
const ensureContractProbeReady = (outEl) => {
  if (!session) { show(outEl, { refused: "NO_SESSION", message: "Connect a browser wallet in section 1 first." }); return false; }
  if (isMainnet) { show(outEl, { refused: "MAINNET_SIGNING_DISABLED", message: "Contract and SilverScript probes are disabled on mainnet." }); return false; }
  return true;
};

$("contractcheck").onclick = async () => {
  if (!ensureContractProbeReady("contractstatus")) return;
  const r = await api("POST", "/api/wallet-probe/contract-status", { address: session.address });
  if (r.ok && r.data.utxos?.length > 0 && !$("contractOutpoint").value.trim()) {
    $("contractOutpoint").value = r.data.utxos[0].outpoint;
  }
  show("contractstatus", r.ok ? r.data : { refused: r.error.code, message: r.error.message });
};

$("silverfund").onclick = async () => {
  if (!ensureContractProbeReady("contractfundout")) return;
  const amountSompi = $("silverAmount").value.trim();
  show("contractfundout", "Planning contract funding...");
  const prep = await api("POST", "/api/wallet-probe/silver-fund", { address: session.address, amountSompi });
  if (!prep.ok) { show("contractfundout", { step: "plan", refused: prep.error.code, message: prep.error.message }); return; }
  let signed;
  try {
    signed = await session.signTransaction(prep.data.request);
  } catch (e) {
    show("contractfundout", { step: "wallet-sign", refused: e.code || "WALLET_ERROR", message: e.message || String(e) });
    return;
  }
  const done = await api("POST", "/api/wallet-probe/complete", { txId: prep.data.request.txId, returned: signed.returned });
  if (!done.ok) { show("contractfundout", { step: "verify", refused: done.error.code, message: done.error.message }); return; }
  const idempotencyKey = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) + "-silver-fund";
  const sent = await api("POST", "/api/tx/send", { signedTx: done.data.signed, idempotencyKey });
  if (sent.ok && prep.data.expectedOutpoint) $("contractOutpoint").value = prep.data.expectedOutpoint;
  show("contractfundout", sent.ok ? { outcome: sent.data.outcome, contractAddress: prep.data.contractAddress, expectedOutpoint: prep.data.expectedOutpoint, txId: sent.data.receipt?.txId ?? done.data.txId } : { step: "send", refused: sent.error.code, message: sent.error.message });
};

$("contractsign").onclick = async () => {
  verifiedContract = null;
  $("contractsend").disabled = true;
  if (!ensureContractProbeReady("contractverdict")) return;
  const txVersion = $("contractTxVersion").value;
  const outpoint = $("contractOutpoint").value.trim();
  const to = $("contractTo").value.trim() || session.address;
  show("contractcall", "Planning contract spend...");
  show("contractverdict", "-");
  const prep = await api("POST", "/api/wallet-probe/contract-spend", { address: session.address, to, txVersion, ...(outpoint ? { outpoint } : {}) });
  if (!prep.ok) { show("contractverdict", { step: "plan", refused: prep.error.code, message: prep.error.message }); return; }
  show("contractcall", {
    txVersion: prep.data.txVersion,
    contractAddress: prep.data.contractAddress,
    outpoint: prep.data.outpoint,
    purpose: prep.data.request.purpose,
    autoFinalized: prep.data.request.autoFinalized,
    signInputs: prep.data.request.signInputs,
    summary: prep.data.summary
  });
  let signed;
  try {
    signed = await session.signTransaction(prep.data.request);
  } catch (e) {
    show("contractverdict", { step: "wallet-sign", refused: e.code || "WALLET_ERROR", message: e.message || String(e) });
    return;
  }
  const done = await api("POST", "/api/wallet-probe/contract-complete", { txId: prep.data.request.txId, returned: signed.returned });
  if (!done.ok) { show("contractverdict", { step: "verify", refused: done.error.code, message: done.error.message }); return; }
  verifiedContract = done.data;
  $("contractsend").disabled = false;
  show("contractverdict", { verdict: done.data.verdict, txVersion: done.data.txVersion, txId: done.data.txId, signatureScripts: done.data.signatureScripts || [done.data.signatureScriptHex] });
};

$("contractsend").onclick = async () => {
  if (!verifiedContract || isMainnet) return;
  $("contractsend").disabled = true;
  const r = await api("POST", "/api/wallet-probe/contract-send", { txId: verifiedContract.txId });
  show("contractsent", r.ok ? r.data : { refused: r.error.code, message: r.error.message });
};
</script>
</body>
</html>`;
