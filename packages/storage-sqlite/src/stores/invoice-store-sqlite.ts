// no static import
import type { InvoiceStore, InvoiceRecord, PaymentInvoice } from '@hardkas/toolkit';
import { paymentDetailsFrom, paymentDetailsOf } from './payment-details.js';

/**
 * Invoices in SQLite (migrations 002 and 003 of SqliteStorage). External finding #1 (2-dic): the store kept only the
 * whole-KAS `amount`, which truncates, and dropped what PaymentToolkit adds (G6). It now keeps the exact `amount_sompi`
 * and the payment details (`payment_details`, JSON). A row written before 003 has neither: its exact amount is unknown
 * (check() falls back to whole KAS and refuses an invoice under 1 KAS) and a paid one reads back as simulated.
 */
export class InvoiceStoreSqlite implements InvoiceStore {
    constructor(private db: any) {}

    public save(invoice: InvoiceRecord): void {
        const inv = invoice as PaymentInvoice;
        const details = paymentDetailsOf(inv);
        this.db.prepare(`
            INSERT OR REPLACE INTO invoices
            (id, merchant_id, amount, amount_sompi, currency, status, uri, payment_details, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            invoice.id,
            invoice.merchantId,
            invoice.amount.toString(), // the legacy whole-KAS amount (it truncates); amount_sompi is the exact one
            inv.amountSompi !== undefined ? BigInt(inv.amountSompi).toString() : null,
            invoice.currency,
            invoice.status,
            invoice.uri,
            details === undefined ? null : JSON.stringify(details),
            invoice.createdAt,
            invoice.updatedAt || new Date().toISOString()
        );
    }

    public get(id: string): InvoiceRecord | undefined {
        const row = this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as any;
        if (!row) return undefined;
        return this.mapRow(row);
    }

    public list(): InvoiceRecord[] {
        const rows = this.db.prepare('SELECT * FROM invoices').all() as any[];
        return rows.map(r => this.mapRow(r));
    }

    public listByMerchant(merchantId: string): InvoiceRecord[] {
        const rows = this.db.prepare('SELECT * FROM invoices WHERE merchant_id = ?').all(merchantId) as any[];
        return rows.map(r => this.mapRow(r));
    }

    public listPaid(): InvoiceRecord[] {
        const rows = this.db.prepare('SELECT * FROM invoices WHERE status = ?').all('paid') as any[];
        return rows.map(r => this.mapRow(r));
    }

    public stats(merchantId?: string): { totalInvoices: number; paidInvoices: number } {
        if (merchantId) {
            const totalRow = this.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE merchant_id = ?').get(merchantId) as any;
            const paidRow = this.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE merchant_id = ? AND status = ?').get(merchantId, 'paid') as any;
            return { totalInvoices: totalRow.c, paidInvoices: paidRow.c };
        } else {
            const totalRow = this.db.prepare('SELECT COUNT(*) as c FROM invoices').get() as any;
            const paidRow = this.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE status = ?').get('paid') as any;
            return { totalInvoices: totalRow.c, paidInvoices: paidRow.c };
        }
    }

    private mapRow(row: any): PaymentInvoice {
        return {
            id: row.id,
            merchantId: row.merchant_id,
            amount: BigInt(row.amount),
            ...(row.amount_sompi !== null && row.amount_sompi !== undefined ? { amountSompi: BigInt(row.amount_sompi) } : {}),
            currency: row.currency,
            status: row.status,
            uri: row.uri,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            ...paymentDetailsFrom(row.payment_details, row.id)
        };
    }
}
