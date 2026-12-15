import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadManagedKaspaWasmSync, resolveManagedSilverc } from "@hardkas/core";
import { Hardkas } from "@hardkas/sdk";
import { createWalletProbeRoutes } from "../src/routes/wallet-probe.js";

let hasSilverc = true;
try {
  resolveManagedSilverc();
} catch {
  hasSilverc = false;
}

function fakeKasWareReturn(k: any, privKey: any, request: { txJsonString: string; signInputs: ReadonlyArray<{ index: number; sighashType: number }> }) {
  const tx = k.Transaction.deserializeFromSafeJSON(request.txJsonString);
  const out = JSON.parse(request.txJsonString);
  for (const { index, sighashType } of request.signInputs) {
    if (sighashType !== 1) throw new Error(`unexpected sighashType ${sighashType}`);
    out.inputs[index].signatureScript = String(k.createInputSignature(tx, index, privKey, k.SighashType.All));
  }
  return JSON.stringify(out);
}

describe("wallet-probe · Testnet-10 SilverScript / v1 contract routes & mainnet guards", () => {
  let k: any;
  let privKey: any;
  let walletAddress: string;
  let tmpDir: string;

  beforeAll(() => {
    k = loadManagedKaspaWasmSync();
    privKey = new k.PrivateKey("1111111111111111111111111111111111111111111111111111111111111111");
    walletAddress = String(privKey.toPublicKey().toAddress("testnet-10").toString());
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-wallet-probe-contract-"));
    fs.mkdirSync(path.join(tmpDir, ".hardkas"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "hardkas.config.mjs"),
      `export default ${JSON.stringify(
        {
          defaultNetwork: "testnet-10",
          experimental: true,
          network: { allowPublic: true },
          execution: {
            default: "testnet",
            targets: { testnet: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } }
          },
          networks: {
            "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "wss://mock-tn10.invalid" }
          }
        },
        null,
        2
      )};\n`,
      "utf8"
    );
  });

  afterAll(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const loopbackEnv = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };

  function postJson(app: ReturnType<typeof createWalletProbeRoutes>, url: string, payload: Record<string, unknown>) {
    return app.request(
      url,
      {
        method: "POST",
        headers: { host: "127.0.0.1", "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      },
      loopbackEnv
    );
  }

  it("serves Section 5 contract spend probe controls on /wallet-probe", async () => {
    const app = createWalletProbeRoutes();
    const res = await app.request("/wallet-probe", { headers: { host: "127.0.0.1" } }, loopbackEnv);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("5 · Testnet-10 SilverScript / v1 Contract Spend");
    expect(html).toContain('id="contractcheck"');
    expect(html).toContain('id="silverfund"');
    expect(html).toContain('id="contractsign"');
    expect(html).toContain('id="contractsend"');
    expect(html).toContain('id="contractTxVersion"');
  });

  it("refuses ALL contract probe endpoints on mainnet with MAINNET_SIGNING_DISABLED", async () => {
    const app = createWalletProbeRoutes({
      openSdk: async () =>
        ({
          network: "mainnet",
          config: { config: {} },
          sdkConfig: {},
          close: async () => {}
        }) as any
    });

    const calls: Array<[string, Record<string, unknown>]> = [
      ["/api/wallet-probe/contract-status", { address: walletAddress }],
      ["/api/wallet-probe/silver-fund", { address: walletAddress, amountSompi: "200000000" }],
      ["/api/wallet-probe/contract-spend", { address: walletAddress, txVersion: "v1" }],
      ["/api/wallet-probe/contract-complete", { txId: "a".repeat(64), returned: "{}" }],
      ["/api/wallet-probe/contract-send", { txId: "a".repeat(64) }]
    ];
    for (const [url, payload] of calls) {
      const res = await postJson(app, url, payload);
      expect(res.status, url).toBe(400);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.error.code, url).toBe("MAINNET_SIGNING_DISABLED");
    }
  });

  it("refuses a mainnet kaspa:... address even when the server is configured for testnet-10", async () => {
    const mainnetAddress = String(privKey.toPublicKey().toAddress("mainnet").toString());
    const app = createWalletProbeRoutes({
      openSdk: async () =>
        ({
          network: "testnet-10",
          config: { config: {} },
          sdkConfig: {},
          close: async () => {}
        }) as any
    });
    const res = await postJson(app, "/api/wallet-probe/contract-status", { address: mainnetAddress });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("MAINNET_SIGNING_DISABLED");
  });

  it.skipIf(!hasSilverc)(
    "runs the full Testnet-10 TransferWithTimeout probe end-to-end (silver-fund, v1 walletDraftRequest & v0 silverSpendWalletRequest, real signature verification, idempotent contract-send)",
    async () => {
      let contractAddress = "";
      const walletSpk = k.payToAddressScript(new k.Address(walletAddress));
      const walletUtxoTxId = "a".repeat(64);
      const contractUtxoTxId = "b".repeat(64);
      let covenantSendCalls = 0;
      let submitTxCalls = 0;

      const makeRpc = () => ({
        getServerInfo: async () => ({ networkId: "testnet-10", isSynced: true, serverVersion: "0.16.0", rpcApiVersion: [1, 0] }),
        getBlockDagInfo: async () => ({ networkName: "testnet-10", virtualDaaScore: 2000n }),
        getFeeEstimate: async () => ({
          estimate: {
            priorityBucket: { feerate: 1, estimatedSeconds: 1 },
            normalBuckets: [{ feerate: 1, estimatedSeconds: 2 }],
            lowBuckets: [{ feerate: 1, estimatedSeconds: 5 }]
          }
        }),
        getBalanceByAddress: async () => ({ balance: 500_000_000n }),
        getUtxosByAddress: async (addr: string) => {
          if (addr === walletAddress) {
            return [
              {
                outpoint: { transactionId: walletUtxoTxId, index: 0 },
                address: walletAddress,
                amountSompi: 500_000_000n,
                scriptPublicKey: { version: Number(walletSpk.version), script: String(walletSpk.script) },
                blockDaaScore: 100n,
                isCoinbase: false
              }
            ];
          }
          if (contractAddress && addr === contractAddress) {
            const p2sh = k.payToAddressScript(new k.Address(contractAddress));
            return [
              {
                outpoint: { transactionId: contractUtxoTxId, index: 0 },
                address: contractAddress,
                amountSompi: 200_000_000n,
                scriptPublicKey: { version: Number(p2sh.version), script: String(p2sh.script) },
                blockDaaScore: 200n,
                isCoinbase: false
              }
            ];
          }
          return [];
        },
        getMempoolEntriesByAddresses: async () => ({ entries: [] }),
        call: async () => ({ entries: [] }),
        submitTransaction: async (_tx: any, opts: any) => {
          submitTxCalls++;
          return { transactionId: opts?.expectedTxId ?? "c".repeat(64) };
        }
      });

      const app = createWalletProbeRoutes({
        openSdk: async () => {
          const sdk = await Hardkas.open({
            cwd: tmpDir,
            network: "testnet-10",
            policy: { allowPublic: true }
          });
          (sdk as any).rpc = makeRpc();
          (sdk.covenants as any).send = async (signed: any) => {
            covenantSendCalls++;
            return {
              txId: signed.txId,
              submission: { txId: signed.txId },
              alreadySubmitted: false
            };
          };
          return sdk;
        }
      });

      // 1. Compile contract + list initial empty UTXOs
      const statusRes = await postJson(app, "/api/wallet-probe/contract-status", { address: walletAddress });
      const statusBody = await statusRes.json();
      expect(statusRes.status, JSON.stringify(statusBody)).toBe(200);
      expect(statusBody.data.contractName).toBe("TransferWithTimeout");
      contractAddress = statusBody.data.contractAddress;
      expect(contractAddress.startsWith("kaspatest:")).toBe(true);

      // 2. Plan P2PK funding tx to the contract address
      const fundRes = await postJson(app, "/api/wallet-probe/silver-fund", { address: walletAddress, amountSompi: "200000000" });
      const fundBody = await fundRes.json();
      expect(fundRes.status, JSON.stringify(fundBody)).toBe(200);
      expect(fundBody.data.contractAddress).toBe(contractAddress);
      expect(fundBody.data.request.autoFinalized).toBe(true);

      // 3. Plan v1 contract spend (walletDraftRequest), sign with fake KasWare, complete & send idempotently
      const spendV1Res = await postJson(app, "/api/wallet-probe/contract-spend", { address: walletAddress, txVersion: "v1" });
      const spendV1Body = await spendV1Res.json();
      expect(spendV1Res.status, JSON.stringify(spendV1Body)).toBe(200);
      expect(spendV1Body.data.txVersion).toBe("v1");
      expect(spendV1Body.data.request.purpose).toBe("contract");
      expect(spendV1Body.data.request.autoFinalized).toBe(false);

      const v1Returned = fakeKasWareReturn(k, privKey, spendV1Body.data.request);
      const completeV1Res = await postJson(app, "/api/wallet-probe/contract-complete", {
        txId: spendV1Body.data.request.txId,
        returned: v1Returned
      });
      const completeV1Body = await completeV1Res.json();
      expect(completeV1Res.status, JSON.stringify(completeV1Body)).toBe(200);
      expect(completeV1Body.data.verdict).toBe("VERIFIED");
      expect(completeV1Body.data.txVersion).toBe("v1");
      expect(completeV1Body.data.signatureScripts).toHaveLength(1);

      const sendV1Res1 = await postJson(app, "/api/wallet-probe/contract-send", { txId: completeV1Body.data.txId });
      const sendV1Body1 = await sendV1Res1.json();
      expect(sendV1Res1.status, JSON.stringify(sendV1Body1)).toBe(200);
      expect(sendV1Body1.data.outcome).toBe("submitted");
      expect(covenantSendCalls).toBe(1);

      const sendV1Res2 = await postJson(app, "/api/wallet-probe/contract-send", { txId: completeV1Body.data.txId });
      const sendV1Body2 = await sendV1Res2.json();
      expect(sendV1Body2.data.alreadySubmitted).toBe(true);
      expect(covenantSendCalls).toBe(1);

      // 4. Plan v0 contract spend (silverSpendWalletRequest), sign, complete & send
      const spendV0Res = await postJson(app, "/api/wallet-probe/contract-spend", { address: walletAddress, txVersion: "v0" });
      const spendV0Body = await spendV0Res.json();
      expect(spendV0Res.status, JSON.stringify(spendV0Body)).toBe(200);
      expect(spendV0Body.data.txVersion).toBe("v0");
      expect(spendV0Body.data.request.purpose).toBe("contract");

      const v0Returned = fakeKasWareReturn(k, privKey, spendV0Body.data.request);
      const completeV0Res = await postJson(app, "/api/wallet-probe/contract-complete", {
        txId: spendV0Body.data.request.txId,
        returned: v0Returned
      });
      const completeV0Body = await completeV0Res.json();
      expect(completeV0Res.status, JSON.stringify(completeV0Body)).toBe(200);
      expect(completeV0Body.data.verdict).toBe("VERIFIED");
      expect(completeV0Body.data.txVersion).toBe("v0");

      const sendV0Res = await postJson(app, "/api/wallet-probe/contract-send", { txId: completeV0Body.data.txId });
      expect(sendV0Res.status).toBe(200);
      expect(submitTxCalls).toBe(1);
    },
    60_000
  );
});
