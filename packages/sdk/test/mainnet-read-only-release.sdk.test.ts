import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import WebSocket from "ws";
import {
  MAINNET_BROADCAST_ENABLED,
  MAINNET_CONNECTIONS_ENABLED,
  MAINNET_TRANSACTIONS_ENABLED,
  MAINNET_WALLET_SIGNING_ENABLED,
  assertMainnetTransactionsDisabled,
  mainnetConnectionDisabledMessage,
  mainnetRunReadOnlyError,
  mainnetSendRouteText
} from "@hardkas/core";
import { Hardkas, connectBrowserWallet, prepareWalletPayment, verifyWalletMessageSignature } from "../src/index.js";
import { MAINNET_WALLET_SIGNING_ENABLED as BROWSER_COPY } from "../src/wallets/networks.js";
import * as mobile from "../src/mobile.js";
import { codeOf, kaspa, mainnetAddressOf, makeMainnetWorkspace, randomKey, startMainnetStandIn, type MainnetStandIn } from "./helpers/mainnet-stand-in.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/*
 * HardKAS 1.0.2 · MAINNET READ-ONLY (the owner's decision of 2026-12-13). What a person who installs this release gets
 * on mainnet: reads from a node they name; no signature and no send on any route, decided before a wallet is asked or a
 * node is sent anything. The sends' own code is kept and its tests run in the internal validation profile
 * (node scripts/mainnet-sends-validation.mjs), where this file's tests are skipped. The same refusals are checked again on
 * the packed tarballs, installed as a consumer installs them (scripts/check-packaging-smoke.mjs). Every node is a
 * loopback stand-in; every key a throwaway key.
 */

const SPELLINGS = ["mainnet", "MAINNET", "kaspa-mainnet"] as const;
const made: string[] = [];
let node: MainnetStandIn;

beforeAll(async () => {
  node = await startMainnetStandIn();
});
afterAll(async () => {
  await node?.close();
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

/** A browser wallet whose every method is counted: a refusal "before the wallet is touched" leaves the count at 0. */
function countedWallet(kind: "kasware" | "kaspire" | "kastle", address: string) {
  const calls: string[] = [];
  const provider = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return undefined;
        return (..._args: unknown[]) => {
          calls.push(String(prop));
          if (prop === "getNetwork") return Promise.resolve("kaspa_mainnet");
          return Promise.resolve([address]);
        };
      },
      has() {
        return true;
      }
    }
  );
  return { window: { [kind]: provider }, calls };
}

describe.runIf(!MAINNET_TRANSACTIONS_ENABLED)("HardKAS 1.0.2 · mainnet is read-only", () => {
  it("the release's switches: mainnet reads on; wallet signing and sending off, in @hardkas/core and in the SDK's browser copy", () => {
    expect(MAINNET_CONNECTIONS_ENABLED).toBe(true);
    expect(MAINNET_WALLET_SIGNING_ENABLED).toBe(false);
    expect(MAINNET_BROADCAST_ENABLED).toBe(false);
    expect(MAINNET_TRANSACTIONS_ENABLED).toBe(false);
    expect(BROWSER_COPY).toBe(MAINNET_WALLET_SIGNING_ENABLED);
  });

  it("the policy refuses a signature and a send on every mainnet spelling, and leaves the other networks alone", () => {
    for (const spelling of SPELLINGS) {
      expect(() => assertMainnetTransactionsDisabled("sign", [spelling])).toThrow(expect.objectContaining({ code: "MAINNET_SIGNING_DISABLED" }));
      expect(() => assertMainnetTransactionsDisabled("broadcast", [spelling])).toThrow(expect.objectContaining({ code: "MAINNET_BROADCAST_DISABLED" }));
      // any one of the identities involved decides, never only the one a caller declares
      expect(() => assertMainnetTransactionsDisabled("broadcast", ["testnet-10", spelling])).toThrow(expect.objectContaining({ code: "MAINNET_BROADCAST_DISABLED" }));
    }
    for (const other of ["testnet-10", "simnet", "devnet"]) {
      expect(() => assertMainnetTransactionsDisabled("sign", [other])).not.toThrow();
      expect(() => assertMainnetTransactionsDisabled("broadcast", [other])).not.toThrow();
    }
  });

  it("the texts say what this release does on mainnet: it reads, and names no route that would send", () => {
    expect(mainnetSendRouteText()).toMatch(/reads mainnet only/);
    expect(mainnetSendRouteText()).not.toMatch(/hardkas tx send/);
    const run = mainnetRunReadOnlyError("broadcast", "hardkas run", ["mainnet"]);
    expect(run.message).toMatch(/This HardKAS release reads mainnet only/);
    expect(run.message).not.toMatch(/tx send <signed\.json>|signed in the person's wallet/);
    const connection = mainnetConnectionDisabledMessage("doctor");
    expect(connection).toMatch(/reads only \(this release signs and sends nothing there\)/);
    expect(connection).not.toMatch(/sends standard payments/);
    let refusal = "";
    try {
      assertMainnetTransactionsDisabled("broadcast", ["mainnet"], "a test");
    } catch (e: any) {
      refusal = String(e.message);
    }
    expect(refusal).toMatch(/Mainnet broadcast is disabled/);
    expect(refusal).not.toMatch(/external wallet signed|confirmed by a person/);
  });

  it("a browser wallet is never connected for mainnet (KasWare, Kaspire, Kastle): MAINNET_SIGNING_DISABLED before any method of the wallet is called", async () => {
    const address = mainnetAddressOf(randomKey());
    for (const kind of ["kasware", "kaspire", "kastle"] as const) {
      for (const spelling of SPELLINGS) {
        const wallet = countedWallet(kind, address);
        expect(await codeOf(() => connectBrowserWallet(kind, { networkId: spelling, window: wallet.window as any })), `${kind} ${spelling}`).toBe("MAINNET_SIGNING_DISABLED");
        expect(wallet.calls, `${kind} ${spelling}`).toEqual([]);
      }
    }
  });

  it("a wallet's message signature for a mainnet address is not accepted (MAINNET_SIGNING_DISABLED)", async () => {
    const address = mainnetAddressOf(randomKey());
    expect(await codeOf(() => verifyWalletMessageSignature({ kaspa: kaspa(), address, message: "hello", returned: "00".repeat(64) }))).toBe("MAINNET_SIGNING_DISABLED");
  });

  it("an SDK opened on mainnet reads from the node, and prepares no wallet payment and sends nothing: the node gets no submit", async () => {
    const ws = makeMainnetWorkspace(node.url, made);
    const sdk: any = await Hardkas.open({ cwd: ws, network: "mainnet" });
    try {
      const before = node.submits();
      // a read
      const info: any = await sdk.rpc.getBlockDagInfo();
      expect(info).toBeTypeOf("object");
      expect(node.methods).toContain("getBlockDagInfo");
      // the wallet route: refused before a plan is made or a wallet asked
      const payer = mainnetAddressOf(randomKey());
      const payee = mainnetAddressOf(randomKey());
      expect(await codeOf(() => prepareWalletPayment(sdk, { address: payer, to: payee, amount: "1" }))).toBe("MAINNET_SIGNING_DISABLED");
      // a signed transaction from anywhere: refused before the node is asked anything about it
      const signed = { schema: "hardkas.signedTx", networkId: "mainnet", execution: { mode: "rpc", network: "mainnet" }, lineage: { artifactId: "" } };
      expect(await codeOf(() => sdk.tx.send(signed))).toBe("MAINNET_BROADCAST_DISABLED");
      expect(await codeOf(() => sdk.tx.send({ ...signed, networkId: "testnet-10" }))).toBe("MAINNET_BROADCAST_DISABLED");
      expect(node.submits()).toBe(before);
      expect(node.submitted).toEqual([]);
    } finally {
      await sdk.close();
    }
  });

  it("@hardkas/sdk/mobile on mainnet: every submit is refused (MAINNET_BROADCAST_DISABLED), and the client keeps reading and reconnects", async () => {
    const rpc = new mobile.MobileKaspaRpcClient(node.url, { expectedNetworkId: "mainnet", WebSocketImpl: WebSocket as any });
    try {
      await rpc.connect();
      const tx = { version: 0, inputs: [], outputs: [], lockTime: "0", subnetworkId: "00".repeat(20), gas: "0", payload: "" };
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await codeOf(() => rpc.submitTransaction(tx as any, { expectedTransactionId: "ab".repeat(32) } as any))).toBe("MAINNET_BROADCAST_DISABLED");
        expect(rpc.isConnected()).toBe(true);
      }
      const dag: any = await rpc.getBlockDagInfo();
      expect(String(dag?.network ?? "")).toMatch(/mainnet/);
      await rpc.close();
      await rpc.connect();
      expect(rpc.isConnected()).toBe(true);
      expect(node.methods.filter((m) => /submit/i.test(m))).toEqual([]);
    } finally {
      await rpc.close();
    }
  });
});
