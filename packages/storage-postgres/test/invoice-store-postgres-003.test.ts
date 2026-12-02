/*
 * External finding #1 (2-dic) · the PostgreSQL invoice store wrote the WHOLE-KAS amount into a column named
 * amount_sompi and dropped what PaymentToolkit adds once an invoice is paid (G6). Migration 003 renames that column to
 * amount_kas and adds the exact amount_sompi and the payment details. No PostgreSQL server here: a fake `sql` tag
 * records each statement and its values and answers with the rows a test gives it, so this proves what the store sends
 * and how it reads rows back, not that a server accepts the SQL.
 */
import { describe, it, expect, vi } from "vitest";
import { PaymentToolkit } from "@hardkas/toolkit";
import { InvoiceStorePostgres, PostgresStorage } from "../src/index.js";

// the client is never called here (every statement goes to the fake below); mocked so this suite does not depend on it
vi.mock("postgres", () => ({ default: () => { throw new Error("no PostgreSQL client in this test"); } }));

const MERCHANT = "kaspasim:qmerchant";

function fakeSql(rowsFor: (text: string, values: unknown[]) => any[] = () => []) {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("$").replace(/\s+/g, " ").trim();
    calls.push({ text, values });
    return Promise.resolve(rowsFor(text, values));
  };
  sql.json = (value: unknown) => ({ json: value });
  sql.begin = async (fn: (tx: any) => Promise<unknown>) => fn(sql);
  return { sql, calls };
}

const paidRecord = {
  id: "inv_1",
  merchantId: MERCHANT,
  amount: 1n,
  amountSompi: 150_000_000n,
  currency: "KAS",
  status: "paid" as const,
  uri: "kaspasim:qmerchant?amount=1.5",
  createdAt: "t0",
  updatedAt: "t1",
  settlement: "node-observed" as const,
  amountFoundSompi: 160_000_000n,
  txIds: ["tx-a"],
  paidOutpoints: ["tx-a:0"],
  paidAt: "t2"
};

describe("storage-postgres · migration 003 keeps the exact amount and the payment details", () => {
  it("PG-1 · save() sends whole KAS to amount_kas, the exact amount to amount_sompi, the details as JSON (also on conflict)", async () => {
    const { sql, calls } = fakeSql();
    const store = new InvoiceStorePostgres(sql);
    await store.save(paidRecord as any);
    const insert = calls[0]!;
    expect(insert.text).toMatch(
      /^INSERT INTO invoices \( id, reference_id, merchant_id, amount_kas, amount_sompi, currency, status, created_at, updated_at, expires_at, completed_at, payment_address, metadata, events, payment_details \)/
    );
    expect(insert.text).toMatch(/payment_details = EXCLUDED\.payment_details, updated_at = EXCLUDED\.updated_at$/);
    expect(insert.values.slice(0, 9)).toEqual(["inv_1", "", MERCHANT, "1", "150000000", "KAS", "paid", "t0", "t1"]);
    expect(insert.values[11]).toBe(paidRecord.uri);
    expect(insert.values[14]).toEqual({
      json: { settlement: "node-observed", amountFoundSompi: "160000000", txIds: ["tx-a"], paidOutpoints: ["tx-a:0"], paidAt: "t2" }
    });

    calls.length = 0;
    await store.save({ id: "inv_2", merchantId: MERCHANT, amount: 0n, currency: "KAS", status: "pending", uri: "u", createdAt: "t0", updatedAt: "t0" });
    expect(calls[0]!.values[4]).toBeNull(); // no exact amount given: none invented
    expect(calls[0]!.values[14]).toBeNull(); // a pending invoice has no payment details
  });

  it("PG-2 · a row after 003 reads back with its exact amount and details (JSONB parsed or as text)", async () => {
    const details = { settlement: "node-observed", amountFoundSompi: "160000000", txIds: ["tx-a"], paidOutpoints: ["tx-a:0"], paidAt: "t2" };
    const row = {
      id: "inv_1", merchant_id: MERCHANT, amount_kas: "1", amount_sompi: "150000000", currency: "KAS", status: "paid",
      payment_address: paidRecord.uri, created_at: "t0", updated_at: "t1", payment_details: details
    };
    for (const stored of [row, { ...row, payment_details: JSON.stringify(details) }]) {
      const { sql } = fakeSql(() => [stored]);
      expect(await new InvoiceStorePostgres(sql).get("inv_1")).toEqual(paidRecord);
    }
  });

  it("PG-3 · a row written before 003 has no exact amount and no details; PaymentToolkit treats it as simulated", async () => {
    const legacy = {
      id: "inv_old", merchant_id: MERCHANT, amount_kas: "2", amount_sompi: null, currency: "KAS", status: "paid",
      payment_address: "u", created_at: "t0", updated_at: null, payment_details: null
    };
    const { sql } = fakeSql(() => [legacy]);
    const store = new InvoiceStorePostgres(sql);
    const got = await store.get("inv_old");
    expect(got).toMatchObject({ id: "inv_old", amount: 2n, status: "paid" });
    expect(got).not.toHaveProperty("amountSompi");
    expect(got).not.toHaveProperty("settlement");
    const pt = PaymentToolkit.openMerchant(MERCHANT, { storage: { createInvoiceStore: () => store } });
    expect(await pt.receipt("inv_old")).toMatchObject({ schema: "hardkas.synthetic.paymentReceipt.v1", amountSompi: "200000000" });
  });

  it("PG-4 · migrate() at 002 renames the old column BEFORE adding amount_sompi and records 003; at 003 it alters nothing", async () => {
    const applied = ["001_initial_jobs", "002_initial_invoices"];
    const { sql, calls } = fakeSql((text) => (text === "SELECT version FROM schema_migrations" ? applied.map((version) => ({ version })) : []));
    const storage = Object.create(PostgresStorage.prototype) as PostgresStorage;
    (storage as any).sql = sql;
    await storage.migrate();
    const texts = calls.map((c) => c.text);
    const rename = texts.indexOf("ALTER TABLE invoices RENAME COLUMN amount_sompi TO amount_kas");
    expect(rename).toBeGreaterThan(-1);
    expect(texts.indexOf("ALTER TABLE invoices ADD COLUMN amount_sompi TEXT")).toBeGreaterThan(rename);
    expect(texts).toContain("ALTER TABLE invoices ADD COLUMN payment_details JSONB");
    expect(texts).toContain("ALTER TABLE invoices ADD COLUMN updated_at TEXT");
    expect(texts).toContain("INSERT INTO schema_migrations (version) VALUES ('003_invoice_amount_sompi_payment_details')");
    expect(texts.some((t) => t.startsWith("CREATE TABLE jobs") || t.startsWith("CREATE TABLE invoices"))).toBe(false);

    applied.push("003_invoice_amount_sompi_payment_details");
    calls.length = 0;
    await storage.migrate();
    expect(calls.map((c) => c.text).filter((t) => t.startsWith("ALTER") || t.startsWith("CREATE TABLE invoices"))).toEqual([]);
  });
});
