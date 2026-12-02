/*
 * External finding #4 (2-dic) · WalletToolkit.balance() returned WalletQuery's whole result object: `typeof` was
 * "object", `balance > 0n` was false with funds, and it printed `[object Object]`. It now returns the sompi bigint, and a
 * failing provider or node is the typed WALLET_QUERY_PROVIDER_UNAVAILABLE, never that object. In-process fakes only.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { WalletToolkit } from "../src/index.js";

let tmp: string;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-balance-")); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

let n = 0;
const open = (opts: Record<string, unknown>) =>
  WalletToolkit.open("smoke-test-bot", { storePath: path.join(tmp, `w${++n}.json`), networkId: "simnet", ...opts } as any);

const failure = async (p: Promise<unknown>): Promise<any> => {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
};

describe("WalletToolkit.balance() · a bigint in sompi", () => {
  it("BL-1 · through a node (options.rpc): the node's balanceSompi of the receive address, as a bigint", async () => {
    const asked: string[] = [];
    const w = open({ rpc: { async getBalanceByAddress(a: string) { asked.push(a); return { balanceSompi: 123_000_000n }; } } });
    await w.create();
    const balance = await w.balance();
    expect(typeof balance).toBe("bigint");
    expect(balance).toBe(123_000_000n);
    expect(balance > 0n).toBe(true);
    expect(`${balance}`).toBe("123000000");
    expect(asked).toEqual([await w.receive()]);
  });

  it("BL-2 · through a query provider (options.provider): the provider's balance of the receive address", async () => {
    const provider = {
      source: "test-provider",
      async getBalances(addresses: string[]) { return Object.fromEntries(addresses.map((a) => [a, 7n])); },
      async getUtxos() { return {}; },
      async getHistory() { return { items: [] }; }
    };
    const w = open({ provider });
    await w.create();
    expect(await w.balance()).toBe(7n);
  });

  it("BL-3 · a node that fails → WALLET_QUERY_PROVIDER_UNAVAILABLE naming the source and the cause; no object returned", async () => {
    const w = open({ rpc: { async getBalanceByAddress() { throw new Error("socket closed"); } } });
    await w.create();
    const err = await failure(w.balance());
    expect(err.code).toBe("WALLET_QUERY_PROVIDER_UNAVAILABLE");
    expect(String(err.message)).toMatch(/\(rpc\) failed: socket closed/);
    expect(String(err.message)).toMatch(/No balance was read/);
    expect(err.metadata).toEqual({ address: await w.receive(), source: "rpc" });
  });

  it("BL-4 · a query provider that fails → WALLET_QUERY_PROVIDER_UNAVAILABLE", async () => {
    const provider = {
      source: "test-provider",
      async getBalances(): Promise<Record<string, bigint>> { throw new Error("indexer down"); },
      async getUtxos() { return {}; },
      async getHistory() { return { items: [] }; }
    };
    const w = open({ provider });
    await w.create();
    const err = await failure(w.balance());
    expect(err.code).toBe("WALLET_QUERY_PROVIDER_UNAVAILABLE");
    expect(String(err.message)).toMatch(/\(test-provider\) failed: indexer down/);
  });

  it("BL-5 · a wallet with neither provider nor rpc has no data source and reads 0n (a bigint, not an object)", async () => {
    const w = open({});
    await w.create();
    expect(await w.balance()).toBe(0n);
  });
});
