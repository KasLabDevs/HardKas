import type { PaymentInvoice, PaymentSettlement } from '@hardkas/toolkit';

/**
 * External finding #1 (2-dic) · what PaymentToolkit adds to an invoice once it is paid (G6), kept as one JSON text in
 * `payment_details`: how it was paid and, for a node-observed payment, what check() credited to it. Sompi amounts are
 * decimal strings. Without `paidOutpoints` a coin credited to one invoice could pay another, and without `settlement`
 * a payment a node showed read back as simulated.
 */
export type StoredPaymentDetails = {
    settlement?: PaymentSettlement;
    amountFoundSompi?: string;
    txIds?: string[];
    paidOutpoints?: string[];
    paidAt?: string;
};

/** The details of an invoice to store, or undefined when it has none (a pending invoice). */
export function paymentDetailsOf(invoice: Partial<PaymentInvoice>): StoredPaymentDetails | undefined {
    const d: StoredPaymentDetails = {};
    if (invoice.settlement !== undefined) d.settlement = invoice.settlement;
    if (invoice.amountFoundSompi !== undefined) d.amountFoundSompi = BigInt(invoice.amountFoundSompi).toString();
    if (invoice.txIds !== undefined) d.txIds = [...invoice.txIds];
    if (invoice.paidOutpoints !== undefined) d.paidOutpoints = [...invoice.paidOutpoints];
    if (invoice.paidAt !== undefined) d.paidAt = invoice.paidAt;
    return Object.keys(d).length === 0 ? undefined : d;
}

/**
 * The invoice fields read back from a stored `payment_details` (a JSON text or an already parsed object). A row written
 * before migration 003 has none. A value that is not valid JSON throws: losing the credited outpoints silently would let
 * the same coin pay a second invoice.
 */
export function paymentDetailsFrom(raw: unknown, invoiceId: string): Partial<PaymentInvoice> {
    if (raw === null || raw === undefined || raw === '') return {};
    let d: StoredPaymentDetails;
    try {
        d = (typeof raw === 'string' ? JSON.parse(raw) : raw) as StoredPaymentDetails;
    } catch (e) {
        throw new Error(`Invoice ${invoiceId}: its stored payment details are not valid JSON (${e instanceof Error ? e.message : String(e)}). Nothing was read.`);
    }
    return {
        ...(d.settlement !== undefined ? { settlement: d.settlement } : {}),
        ...(d.amountFoundSompi !== undefined ? { amountFoundSompi: BigInt(d.amountFoundSompi) } : {}),
        ...(d.txIds !== undefined ? { txIds: [...d.txIds] } : {}),
        ...(d.paidOutpoints !== undefined ? { paidOutpoints: [...d.paidOutpoints] } : {}),
        ...(d.paidAt !== undefined ? { paidAt: d.paidAt } : {})
    };
}
