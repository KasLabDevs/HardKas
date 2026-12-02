import type { InvoiceStore, InvoiceRecord, PaymentInvoice } from '@hardkas/toolkit';
import postgres from 'postgres';
import { paymentDetailsFrom, paymentDetailsOf } from './payment-details.js';

/** Fields a caller may put on an invoice record that this store keeps in their own columns. */
type PostgresInvoiceExtras = {
    referenceId?: string;
    expiresAt?: string;
    completedAt?: string;
    paymentAddress?: string;
    metadata?: any;
    events?: any;
};

/**
 * Invoices in PostgreSQL (migrations 002 and 003 of PostgresStorage). External finding #1 (2-dic): the column named
 * `amount_sompi` held the whole-KAS amount, which truncates, and what PaymentToolkit adds (G6) was dropped. Migration
 * 003 renames that column to `amount_kas` and adds the exact `amount_sompi` and the payment details (`payment_details`,
 * JSONB). A row written before 003 has neither: its exact amount is unknown (check() falls back to whole KAS and refuses
 * an invoice under 1 KAS) and a paid one reads back as simulated.
 */
export class InvoiceStorePostgres implements InvoiceStore {
    constructor(private sql: postgres.Sql) {}

    public async save(invoice: InvoiceRecord): Promise<void> {
        const inv = invoice as PaymentInvoice & PostgresInvoiceExtras;
        const details = paymentDetailsOf(inv);
        await this.sql`
            INSERT INTO invoices (
                id, reference_id, merchant_id, amount_kas, amount_sompi, currency, status,
                created_at, updated_at, expires_at, completed_at, payment_address, metadata, events, payment_details
            ) VALUES (
                ${invoice.id},
                ${inv.referenceId || ''},
                ${invoice.merchantId},
                ${invoice.amount.toString()},
                ${inv.amountSompi !== undefined ? BigInt(inv.amountSompi).toString() : null},
                ${invoice.currency},
                ${invoice.status},
                ${invoice.createdAt},
                ${invoice.updatedAt || new Date().toISOString()},
                ${inv.expiresAt || ''},
                ${inv.completedAt || null},
                ${inv.paymentAddress || invoice.uri},
                ${inv.metadata ? this.sql.json(inv.metadata) : null},
                ${inv.events ? this.sql.json(inv.events) : null},
                ${details ? this.sql.json(details) : null}
            )
            ON CONFLICT (id) DO UPDATE SET
                status = EXCLUDED.status,
                completed_at = EXCLUDED.completed_at,
                metadata = EXCLUDED.metadata,
                events = EXCLUDED.events,
                payment_details = EXCLUDED.payment_details,
                updated_at = EXCLUDED.updated_at
        `;
    }

    public async get(id: string): Promise<InvoiceRecord | undefined> {
        const rows = await this.sql`SELECT * FROM invoices WHERE id = ${id}`;
        if (rows.length === 0) return undefined;
        return this.mapRow(rows[0]);
    }

    public async list(): Promise<InvoiceRecord[]> {
        const rows = await this.sql`SELECT * FROM invoices`;
        return rows.map(r => this.mapRow(r));
    }

    public async listByMerchant(merchantId: string): Promise<InvoiceRecord[]> {
        const rows = await this.sql`SELECT * FROM invoices WHERE merchant_id = ${merchantId}`;
        return rows.map(r => this.mapRow(r));
    }

    public async listPaid(): Promise<InvoiceRecord[]> {
        const rows = await this.sql`SELECT * FROM invoices WHERE status = 'paid'`;
        return rows.map(r => this.mapRow(r));
    }

    public async stats(merchantId?: string): Promise<{ totalInvoices: number; paidInvoices: number }> {
        if (merchantId) {
            const result = await this.sql`
                SELECT
                    COUNT(*) as total,
                    COUNT(*) FILTER (WHERE status = 'paid') as paid
                FROM invoices
                WHERE merchant_id = ${merchantId}
            `;
            return {
                totalInvoices: Number(result[0].total),
                paidInvoices: Number(result[0].paid)
            };
        } else {
            const result = await this.sql`
                SELECT
                    COUNT(*) as total,
                    COUNT(*) FILTER (WHERE status = 'paid') as paid
                FROM invoices
            `;
            return {
                totalInvoices: Number(result[0].total),
                paidInvoices: Number(result[0].paid)
            };
        }
    }

    private mapRow(row: any): PaymentInvoice {
        return {
            id: row.id,
            merchantId: row.merchant_id,
            amount: BigInt(row.amount_kas),
            ...(row.amount_sompi !== null && row.amount_sompi !== undefined ? { amountSompi: BigInt(row.amount_sompi) } : {}),
            currency: row.currency,
            status: row.status,
            uri: row.payment_address,
            createdAt: row.created_at,
            updatedAt: row.updated_at ?? undefined,
            ...paymentDetailsFrom(row.payment_details, row.id)
        };
    }
}
