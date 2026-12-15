/*
 * External finding #1 (2-dic) · the SQLite invoice store kept only the whole-KAS amount (it truncates) and dropped what
 * PaymentToolkit adds once an invoice is paid (G6): a 1.5 KAS invoice was paid by 1 KAS, one under 1 KAS could not be
 * checked, a credited coin could pay a second invoice, and a node-observed payment read back as simulated. Migration
 * 003 adds the exact amount_sompi and the payment details. Real node:sqlite files in a temp dir; a fake node lists the
 * merchant's UTXOs. No network.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { PaymentToolkit } from "@hardkas/toolkit";
import { sqliteStorage, type SqliteStorage } from "../src/index.js";

const MERCHANT = "kaspasim:qmerchant";

function fakeNode(entries: Array<{ txid: string; index: number; amount: bigint }>) {
  const calls: string[] = [];
  return {
    calls,
    entries,
    async getUtxosByAddress(address: string) {
      calls.push(address);
      return entries.map((e) => ({ address, outpoint: { transactionId: e.txid, index: e.index }, amountSompi: e.amount, blockDaaScore: 10n, isCoinbase: false }));
    }
  };
}

let dir: string;
let n = 0;
const dbPath = () => path.join(dir, `invoices-${n++}.db`);
const opened: SqliteStorage[] = [];
async function open(file: string): Promise<SqliteStorage> {
  const storage = sqliteStorage({ path: file });
  opened.push(storage);
  await storage.migrate();
  return storage;
}
function close(storage: SqliteStorage): void {
  storage.db.close();
  opened.splice(opened.indexOf(storage), 1);
}

beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-sqlite-003-")); });
afterAll(() => {
  for (const s of [...opened]) close(s);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("storage-sqlite · migration 003 keeps the exact amount and the payment details", () => {
  it("SQ-1 · migrate() brings a fresh database to 003; running it again changes nothing", async () => {
    const s = await open(dbPath());
    const versions = s.db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all().map((r: any) => [r.version, r.name]);
    expect(versions).toEqual([[1, "001_initial_jobs"], [2, "002_initial_invoices"], [3, "003_invoice_amount_sompi_payment_details"]]);
    const columns = s.db.prepare("PRAGMA table_info(invoices)").all().map((c: any) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["amount", "amount_sompi", "payment_details"]));
    await s.migrate();
    expect(s.db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c).toBe(3);
  });

  it("SQ-2 · 1.5 KAS is not paid by 1 KAS, and 0.5 KAS is checked (it used to be PAYMENT_INVOICE_AMOUNT_UNKNOWN)", async () => {
    const node = fakeNode([]);
    const pt = PaymentToolkit.openMerchant(MERCHANT, { storage: await open(dbPath()), rpc: node });
    const big = await pt.createInvoice({ amountSompi: 150_000_000n });
    expect((await pt.getInvoice(big.id))?.amountSompi).toBe(150_000_000n);
    node.entries.push({ txid: "tx-a", index: 0, amount: 100_000_000n });
    expect(await pt.check(big.id)).toBe("partially_paid");

    const half = PaymentToolkit.openMerchant(MERCHANT, { storage: await open(dbPath()), rpc: fakeNode([{ txid: "tx-h", index: 0, amount: 50_000_000n }]) });
    const inv = await half.createInvoice({ amountSompi: 50_000_000n });
    expect(await half.check(inv.id)).toBe("paid");
  });

  it("SQ-3 · a node-observed payment reads back as such after reopening the file; its coin does not pay a second invoice", async () => {
    const file = dbPath();
    const node = fakeNode([{ txid: "tx-one", index: 0, amount: 100_000_000n }]);
    const s = await open(file);
    const pt = PaymentToolkit.openMerchant(MERCHANT, { storage: s, rpc: node });
    const first = await pt.createInvoice({ amountSompi: 100_000_000n });
    // invoice ids are time-based (`inv_<ms>`): two in the same millisecond would be one record
    await new Promise((r) => setTimeout(r, 5));
    const second = await pt.createInvoice({ amountSompi: 100_000_000n });
    expect(second.id).not.toBe(first.id);
    expect(await pt.check(first.id)).toBe("paid");
    expect(await pt.check(second.id)).toBe("pending");
    close(s);

    const reopened = PaymentToolkit.openMerchant(MERCHANT, { storage: await open(file), rpc: node });
    const paid: any = await reopened.getInvoice(first.id);
    expect(paid).toMatchObject({
      status: "paid",
      settlement: "node-observed",
      amountSompi: 100_000_000n,
      amountFoundSompi: 100_000_000n,
      txIds: ["tx-one"],
      paidOutpoints: ["tx-one:0"]
    });
    expect(typeof paid.paidAt).toBe("string");
    const asked = node.calls.length;
    expect(await reopened.check(first.id)).toBe("paid");
    expect(node.calls.length).toBe(asked); // a node-observed invoice is not checked again
    expect(await reopened.check(second.id)).toBe("pending");
    expect(await reopened.receipt(first.id)).toMatchObject({
      schema: "paymentReceipt.v1",
      synthetic: false,
      settlement: "node-observed",
      txIds: ["tx-one"],
      outpoints: ["tx-one:0"]
    });
  });

  it("SQ-4 · simulatePay() reads back as simulated, and its receipt is synthetic", async () => {
    const pt = PaymentToolkit.openMerchant(MERCHANT, { storage: await open(dbPath()) });
    const inv = await pt.createInvoice({ amountSompi: 100_000_000n });
    await pt.simulatePay(inv.id);
    expect(await pt.getInvoice(inv.id)).toMatchObject({ status: "paid", settlement: "simulated" });
    expect((await pt.receipt(inv.id)).schema).toBe("hardkas.synthetic.paymentReceipt.v1");
  });

  it("SQ-5 · a database at 002 migrates: old rows keep status and whole KAS, gain no invented amount; under 1 KAS still refuses", async () => {
    const file = dbPath();
    // required, as SqliteStorage does: the bundler does not know the `node:`-only builtin
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)");
    old.exec("CREATE TABLE jobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, status TEXT NOT NULL, progress TEXT, checkpoint TEXT, error TEXT, attempts INTEGER NOT NULL, args TEXT, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)");
    old.exec("CREATE TABLE invoices (id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL, amount TEXT NOT NULL, currency TEXT NOT NULL, status TEXT NOT NULL, uri TEXT NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)");
    old.exec("INSERT INTO schema_migrations (version, name) VALUES (1, '001_initial_jobs'), (2, '002_initial_invoices')");
    const insert = old.prepare("INSERT INTO invoices (id, merchant_id, amount, currency, status, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run("inv_old_paid", MERCHANT, "2", "KAS", "paid", "kaspasim:qmerchant?amount=2", "t0", "t0");
    insert.run("inv_old_half", MERCHANT, "0", "KAS", "pending", "kaspasim:qmerchant?amount=0.5", "t0", "t0");
    old.close();

    const pt = PaymentToolkit.openMerchant(MERCHANT, { storage: await open(file), rpc: fakeNode([]) });
    const paid = await pt.getInvoice("inv_old_paid");
    expect(paid).toMatchObject({ status: "paid", amount: 2n });
    expect(paid).not.toHaveProperty("amountSompi");
    expect(paid).not.toHaveProperty("settlement");
    expect(await pt.receipt("inv_old_paid")).toMatchObject({ schema: "hardkas.synthetic.paymentReceipt.v1", amountSompi: "200000000" });
    await expect(pt.check("inv_old_half")).rejects.toMatchObject({ code: "PAYMENT_INVOICE_AMOUNT_UNKNOWN" });
  });

  it("SQ-6 · payment details that are not JSON are refused on read, never dropped", async () => {
    const s = await open(dbPath());
    const pt = PaymentToolkit.openMerchant(MERCHANT, { storage: s });
    const inv = await pt.createInvoice({ amountSompi: 1n });
    s.db.prepare("UPDATE invoices SET payment_details = ? WHERE id = ?").run("{not json", inv.id);
    await expect(pt.getInvoice(inv.id)).rejects.toThrow(/stored payment details are not valid JSON/);
  });
});
