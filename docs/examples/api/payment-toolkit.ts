import { PaymentToolkit } from '@hardkas/toolkit';
import { nodeRpcUrl } from '@hardkas/core';
import { JsonWrpcKaspaClient } from '@hardkas/kaspa-rpc';

// PaymentToolkit on the local simnet node (`hardkas localnet start`). The merchant id is the ADDRESS customers pay:
// every invoice's URI pays it, and check() asks the node for the UTXOs at it. Set MERCHANT_ADDRESS to your own
// receive address (a name such as 'my-store' is not an address: its URI would pay nobody).
const MERCHANT_ADDRESS = process.env.MERCHANT_ADDRESS;

async function run() {
    if (!MERCHANT_ADDRESS) throw new Error('Set MERCHANT_ADDRESS to the simnet address invoices are paid to');
    // the node check() asks (expectedNetworkId: the client refuses a node that serves another network)
    const rpc = new JsonWrpcKaspaClient({ rpcUrl: nodeRpcUrl(), expectedNetworkId: 'simnet' });
    try {
        // 1. Open the merchant with its node; without `rpc`, check() asks nobody and refuses (PAYMENT_CHECK_NO_NODE)
        const payment = PaymentToolkit.openMerchant(MERCHANT_ADDRESS, {
            storePath: '.hardkas-data/invoices.json',
            rpc
        });

        // 2. Create an invoice. amountSompi is exact; `amount` is whole KAS (500n = 500 KAS)
        const inv = await payment.createInvoice({ amountSompi: 150_000_000n }); // 1.5 KAS
        console.log(`Created invoice ${inv.id} with URI: ${inv.uri}`);

        // 3. Ask the node: 'paid', 'partially_paid' or 'pending'. Only plain KAS at the address counts, and a coin
        //    already credited to another invoice of this merchant is not counted again.
        const status = await payment.check(inv.id);
        console.log(`Status of ${inv.id}: ${status}`);

        // 4. A receipt exists only for a paid invoice (receipt() of an unpaid one throws). A node-observed receipt
        //    names the transactions that paid it.
        if (status === 'paid') {
            const receipt = await payment.receipt(inv.id);
            console.log(`Receipt generated:`, receipt);
        }

        // 5. Query stats across this merchant's invoices
        const stats = await payment.stats();
        console.log(`Total invoices: ${stats.totalInvoices}, paid: ${stats.paidInvoices}`);
    } finally {
        await rpc.close();
    }
}

run().catch(console.error);
