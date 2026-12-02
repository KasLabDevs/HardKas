import { WalletToolkit } from '@hardkas/toolkit';

// WalletToolkit is a SIMNET development wallet: its identity is synthetic (the private keys derive from the wallet
// name, so anyone can compute them). It refuses public networks and its addresses must never receive real funds.
async function run() {
    // 1. Initialize WalletToolkit on the local simnet
    const wallet = WalletToolkit.open('alice', {
        storePath: '.hardkas-data/wallets.json',
        networkId: 'simnet'
    });

    // 2. Ensure the wallet exists
    await wallet.create();

    // 3. Get the primary (synthetic, simnet) address
    const address = await wallet.receive();
    console.log(`Wallet address: ${address}`);

    // 4. Check the balance: a bigint in sompi. It is read through `rpc` (a node client) or `provider` given to open();
    //    this wallet has neither, so it reads 0n. A node or provider that fails throws WALLET_QUERY_PROVIDER_UNAVAILABLE.
    const balance = await wallet.balance();
    console.log(`Balance: ${balance} sompi`);

    // 5. Spending needs an injected signer and real simnet UTXOs (send / payMany); `sendSimulated()` is a deprecated
    //    stub that returns a fake id and is not a transaction.
}

run().catch(console.error);
