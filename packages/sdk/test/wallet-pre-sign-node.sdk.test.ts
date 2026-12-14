import { describe, it, expect, vi, afterAll } from "vitest";

// R1-5: a payment signer that builds another transaction than the plan it is handed (a fault, or code that replaced it) is
// played by wrapping @hardkas/accounts' signTxPlanArtifact: while `tamper.plan` is set, the signer is given that plan.
const tamper = vi.hoisted(() => ({ plan: undefined as undefined | ((plan: any) => any) }));
vi.mock("@hardkas/accounts", async (importOriginal) => {
  const real: any = await importOriginal();
  return { ...real, signTxPlanArtifact: (args: any) => real.signTxPlanArtifact(tamper.plan ? { ...args, planArtifact: tamper.plan(args.planArtifact) } : args) };
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { finalizeTxPlanIdentity } from "@hardkas/artifacts";
import { Hardkas, completeWalletPayment, connectBrowserWallet, prepareWalletPayment, walletPaymentRequestOf } from "../src/index.js";
import { alterPlanCarefully, codeOf, kaspa, randomKey, startMainnetStandIn, type MainnetStandIn } from "./helpers/mainnet-stand-in.js";

// -----------------------------------------------------------------------------
// R1-5 (2026-12-07, ordered by the owner) · the HardKAS (Node) half of the check before a wallet signs, off mainnet: the
// request a wallet is handed is derived from the transaction the payment signer built, and that transaction is held to
// the plan (its inputs, every output, the change, the fee) before the request exists; a request whose summary says
// something else, or whose transaction is not the plan's, is not completed. And the wallet flow keeps working on
// testnet-10 and simnet: planned, checked by the page against what the person asked for, signed once, completed.
// No node and no network: a loopback stand-in node; the wallet is a stand-in KasWare that signs with a throwaway key.
// -----------------------------------------------------------------------------

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const made: string[] = [];
const nodes: MainnetStandIn[] = [];
afterAll(async () => {
  for (const n of nodes) await n.close();
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

interface Net {
  readonly network: string;
  readonly kasware: string;
  readonly config: (url: string) => unknown;
  readonly open: (cwd: string) => Promise<Hardkas>;
}

const NETS: readonly Net[] = [
  {
    network: "testnet-10",
    kasware: "kaspa_testnet_10",
    config: (url) => ({
      execution: { default: "t", targets: { t: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
      networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: url } },
      experimental: true,
      network: { allowPublic: true }
    }),
    open: (cwd) => Hardkas.open({ cwd })
  },
  {
    network: "simnet",
    kasware: "kaspa_simnet",
    config: (url) => ({ networks: { simnet: { kind: "kaspa-node", network: "simnet", rpcUrl: url } } }),
    open: (cwd) => Hardkas.open({ cwd, network: "simnet" })
  }
];

const addressOf = (pk: string, network: string): string => String(new (kaspa().PrivateKey)(pk).toPublicKey().toAddress(network).toString());

async function openOn(net: Net): Promise<{ node: MainnetStandIn; sdk: Hardkas }> {
  const node = await startMainnetStandIn({ network: net.network });
  nodes.push(node);
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "hk-r15-node-"));
  made.push(ws);
  fs.mkdirSync(path.join(ws, ".hardkas"));
  fs.writeFileSync(path.join(ws, "hardkas.config.ts"), `export default ${JSON.stringify(net.config(node.url))};\n`);
  return { node, sdk: await net.open(ws) };
}

/** KasWare as a stand-in on `network`: it counts every signature request and signs with `pk` (kaspa-wasm's signer). */
function kasware(pk: string, address: string, network: string) {
  const asked: any[] = [];
  const window = {
    kasware: {
      requestAccounts: async () => [address],
      getAccounts: async () => [address],
      getNetwork: async () => network,
      on() {},
      removeListener() {},
      async signPskt(arg: any) {
        asked.push(arg);
        const tx = kaspa().Transaction.deserializeFromSafeJSON(arg.txJsonString);
        return kaspa().signTransaction(tx, [new (kaspa().PrivateKey)(pk)], true).serializeToSafeJSON();
      }
    }
  };
  return { window, asked };
}

const KAS = 100_000_000n;

for (const net of NETS) {
  describe(`R1-5 · ${net.network}: the wallet flow with the checks before the wallet signs`, () => {
    it("planned; the request's summary derived from its transaction; checked by the page against what the person asked for; signed once; completed", async () => {
      const { node, sdk } = await openOn(net);
      try {
        const pk = randomKey();
        const payer = addressOf(pk, net.network);
        const to = addressOf(randomKey(), net.network);
        const { plan, request } = await prepareWalletPayment(sdk, { address: payer, to, amount: "1" });
        const p: any = plan;
        expect(request.summary).toMatchObject({
          networkId: net.network,
          from: payer,
          to,
          amountSompi: String(KAS),
          changeAddress: payer,
          changeSompi: String(p.change.amountSompi),
          feeSompi: String(p.estimatedFeeSompi),
          inputCount: 1,
          txId: request.txId,
          outputs: [
            { address: to, amountSompi: String(KAS), role: "payment" },
            { address: payer, amountSompi: String(p.change.amountSompi), role: "change" }
          ]
        });
        const wallet = kasware(pk, payer, net.kasware);
        const session = await connectBrowserWallet("kasware", { networkId: net.network, window: wallet.window });
        const signed = await session.signTransaction(request, { expect: { payments: [{ address: to, amountSompi: KAS }], maxFeeSompi: String(p.estimatedFeeSompi) } });
        expect(wallet.asked).toHaveLength(1);
        expect(wallet.asked[0].txJsonString).toBe(request.txJsonString);
        const completed = await completeWalletPayment(sdk, { plan, request, returned: signed.returned });
        expect(completed.txId).toBe(request.txId);
        expect(String((completed.signed as any).txId)).toBe(request.txId);
        // the request HardKAS rebuilds for the same plan is the same request
        expect((await walletPaymentRequestOf(sdk, plan)).request).toEqual(request);
        expect(node.submits()).toBe(0);
      } finally {
        await sdk.close();
      }
    });

    it("a request whose summary says something else than its transaction is not completed (WALLET_REQUEST_MISMATCH), off mainnet too", async () => {
      const { sdk } = await openOn(net);
      try {
        const pk = randomKey();
        const payer = addressOf(pk, net.network);
        const to = addressOf(randomKey(), net.network);
        const thief = addressOf(randomKey(), net.network);
        const { plan, request } = await prepareWalletPayment(sdk, { address: payer, to, amount: "1" });
        const wallet = kasware(pk, payer, net.kasware);
        const session = await connectBrowserWallet("kasware", { networkId: net.network, window: wallet.window });
        const { returned } = await session.signTransaction(request);
        const s = request.summary!;
        const lies: Array<[string, any]> = [
          ["another recipient", { ...s, to: thief }],
          ["another amount", { ...s, amountSompi: String(KAS + 1n) }],
          ["another change address", { ...s, changeAddress: thief }],
          ["another fee", { ...s, feeSompi: "1" }],
          ["an output to another address", { ...s, outputs: [s.outputs![0], { ...s.outputs![1], address: thief }] }],
          ["an output more", { ...s, outputs: [...s.outputs!, { address: thief, amountSompi: "1", role: "payment" }] }]
        ];
        for (const [what, summary] of lies) {
          expect(await codeOf(() => completeWalletPayment(sdk, { plan, request: { ...request, summary }, returned })), what).toBe("WALLET_REQUEST_MISMATCH");
        }
        // the honest request still completes
        expect((await completeWalletPayment(sdk, { plan, request, returned })).txId).toBe(request.txId);
      } finally {
        await sdk.close();
      }
    });

    it("a payment signer that builds another transaction than the plan: no request is made of it (WALLET_SIGN_REQUEST_INVALID), one made of it is not completed (WALLET_REQUEST_MISMATCH), and the page refuses it against what the person asked for", async () => {
      const { sdk } = await openOn(net);
      try {
        const pk = randomKey();
        const payer = addressOf(pk, net.network);
        const to = addressOf(randomKey(), net.network);
        const thief = addressOf(randomKey(), net.network);
        const { plan } = await prepareWalletPayment(sdk, { address: payer, to, amount: "1" });
        // one more output, to the thief, taken from the change; mass and fee recomputed; the plan sealed again
        const other = alterPlanCarefully(plan, thief, 1_000_000n);

        tamper.plan = () => JSON.parse(JSON.stringify(other));
        try {
          expect(await codeOf(() => walletPaymentRequestOf(sdk, plan))).toBe("WALLET_SIGN_REQUEST_INVALID");
        } finally {
          tamper.plan = undefined;
        }

        // A18-1 (audit of 2026-12-12): the other plan was sealed again after it was planned, so it is nobody's plan here:
        // no wallet is handed it without the caller saying so
        expect(await codeOf(() => walletPaymentRequestOf(sdk, other))).toBe("TX_PLAN_NOT_AUTHORED");
        expect(await codeOf(() => walletPaymentRequestOf(sdk, other, { allowForeignPlan: false }))).toBe("TX_PLAN_NOT_AUTHORED");

        // a request made of the other transaction (its summary agrees with it), presented as the plan's; its inputs are
        // the node's, so the explicit consent is enough to build it
        const { request: otherRequest } = await walletPaymentRequestOf(sdk, other, { allowForeignPlan: true });
        const forged = { ...otherRequest, planArtifactId: (plan as any).contentHash };
        const wallet = kasware(pk, payer, net.kasware);
        const session = await connectBrowserWallet("kasware", { networkId: net.network, window: wallet.window });
        // the page, told what the person asked for, refuses it before the wallet is asked
        const refused = await codeOf(() => session.signTransaction(forged, { expect: { payments: [{ address: to, amountSompi: KAS }] } }));
        expect(refused).toBe("WALLET_SUMMARY_MISMATCH");
        expect(wallet.asked).toHaveLength(0);
        // without it the page cannot know (the request agrees with itself): the wallet signs; HardKAS does not complete it
        const { returned } = await session.signTransaction(forged);
        expect(wallet.asked).toHaveLength(1);
        tamper.plan = () => JSON.parse(JSON.stringify(other));
        try {
          expect(await codeOf(() => completeWalletPayment(sdk, { plan, request: forged, returned }))).toBe("WALLET_REQUEST_MISMATCH");
        } finally {
          tamper.plan = undefined;
        }
      } finally {
        await sdk.close();
      }
    });

    // A18-1 (audit of 2026-12-12): a signature does not commit to a network, and a plan's label is the plan's own word
    it("a plan nobody planned here that spends an outpoint this network's node does not list (an output of another network): no request is made of it, with or without the consent", async () => {
      const { node, sdk } = await openOn(net);
      try {
        const pk = randomKey();
        const payer = addressOf(pk, net.network);
        const to = addressOf(randomKey(), net.network);
        const { plan, request } = await prepareWalletPayment(sdk, { address: payer, to, amount: "1" });

        // the same payment, spending an outpoint the node never listed, sealed as a plan of this network
        const elsewhere: any = JSON.parse(JSON.stringify(plan));
        elsewhere.inputs = elsewhere.inputs.map((i: any) => ({ ...i, outpoint: { ...i.outpoint, transactionId: "c4".repeat(32) } }));
        delete elsewhere.contentHash;
        finalizeTxPlanIdentity(elsewhere);
        expect(elsewhere.networkId).toBe((plan as any).networkId);

        expect(await codeOf(() => walletPaymentRequestOf(sdk, elsewhere))).toBe("TX_PLAN_NOT_AUTHORED");
        const asked = node.methods.length;
        expect(await codeOf(() => walletPaymentRequestOf(sdk, elsewhere, { allowForeignPlan: true }))).toBe("WALLET_INPUT_NOT_ON_NETWORK");
        // the node was asked what the payer holds, and nothing else
        expect(node.methods.slice(asked).filter((m) => !/getUtxosByAddresses|getServerInfo|getBlockDagInfo/.test(m))).toEqual([]);
        expect(node.methods.slice(asked)).toContain("getUtxosByAddresses");

        // the plan's own identity on the other body is not the plan (it no longer hashes to it)
        const transplanted = { ...elsewhere, contentHash: (plan as any).contentHash, planId: (plan as any).planId };
        expect(await codeOf(() => walletPaymentRequestOf(sdk, transplanted))).toBe("TX_PLAN_NOT_AUTHORED");

        // the plan made here still gives its request, with no consent asked
        expect((await walletPaymentRequestOf(sdk, plan)).request).toEqual(request);
        expect(node.submits()).toBe(0);
      } finally {
        await sdk.close();
      }
    });
  });
}
