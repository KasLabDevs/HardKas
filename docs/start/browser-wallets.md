---
title: "Kaspa browser wallets: KasWare, Kastle and Kaspire (experimental)"
sidebar_label: "Browser wallets (experimental)"
description: "How HardKAS plans a transaction that a KasWare, Kastle or Kaspire wallet signs, what it checks afterwards, and the probe page to test your wallet."
---

# Browser wallets (experimental)

HardKAS never holds a browser user's key. The wallet signs; HardKAS plans the transaction, checks what the wallet returns, assembles the final unlock of contract inputs, sends it through its own send route and records it. A wallet never broadcasts for HardKAS.

Supported wallets: KasWare, Kastle and Kaspire. HardKAS's tests drive them through faithful fakes. On 21-nov-2026 the probe below was run against the real extensions on Testnet-10 (KasWare 0.11.6, Kaspire and Kastle): payments were signed through KasWare and Kaspire, and messages through all three. **Kastle's payment call (`signTx`) has not been run against the real extension yet**, and your wallet version may differ: run the probe to check yours.

## What HardKAS does around the signature

1. **Connect** (`detectBrowserWallets`, `connectBrowserWallet` from `@hardkas/sdk/client`, which loads in a page without Node). The active address and its network are read and checked against the plan before every request. Kaspire and Kastle are held to their own `getNetwork()` answer when they offer it: another network is `WALLET_NETWORK_MISMATCH`, an answer HardKAS cannot read `WALLET_NETWORK_UNKNOWN`. An `accountsChanged` event, or a network change, drops the session.
2. **Check the request before the wallet sees it.** `session.signTransaction(request, options)` reads the request once into a frozen copy, which every check and the wallet's call use. A payment's transaction is read strictly from the very text the wallet is handed (`readWalletPaymentTransaction`): every input must be the session address's, every output a standard address of the network, and the fee not negative (`WALLET_SIGN_REQUEST_INVALID`). The summary a person reviews is derived from that transaction (`deriveWalletSignSummary`, shown by `formatWalletSignSummary`): every output with its role (payment or change), the change and its address, the fee. Every field the request's summary states must be what the transaction does (`WALLET_SUMMARY_MISMATCH`). When the page knows what the person asked for, pass it: `{ expect: { payments: [{ address, amountSompi }], maxFeeSompi } }`. A request whose transaction and summary were changed together agrees with itself, never with that.
3. **Ask for exactly the inputs HardKAS chose**, with SIGHASH_ALL. KasWare and Kaspire take one object in `signPskt`. Kastle has no `signPskt`: HardKAS calls its own `signTx(networkId, txJson, scripts)`, with the session's network and one `{ inputIndex, signType: "All" }` per input. `walletSignCallOf` (`@hardkas/sdk/client`) gives the exact call a session makes; HardKAS never calls a wallet's send or broadcast method.
4. **Check what came back** (`checkWalletSignedTransaction` in the page, `verifyWalletSignedTransaction` on the node side): every input asked for is signed with a valid signature by the address's key over HardKAS's own signature hash, and nothing else changed (values, scripts, outpoints, sequences, lock time).
5. **Assemble and send.** A P2PK payment (`prepareWalletPayment`, `completeWalletPayment`) is signed and recorded through `sdk.tx.sign` and sent with `sdk.tx.send`. `prepareWalletPayment` checks the transaction against the plan before it hands out a request, and `completeWalletPayment` checks it again before it records anything (`WALLET_REQUEST_MISMATCH`). A v1 contract input's signature fills its slot of an engine draft (`sdk.covenants.walletDraftRequest`, `fillDraftFromWallet`) and `finalizeDraft` assembles the unlock. A v0 SilverScript spend is assembled by `finalizeSilverSpend`.
6. **Messages.** `verifyWalletMessage` reads the three answer shapes of `signMessage` and verifies them with kaspa-wasm against the expected address.

On mainnet HardKAS 1.0.2 asks no wallet to sign: connecting a wallet on mainnet, a sign request and a message signature are refused with `MAINNET_SIGNING_DISABLED` before the wallet is asked, and nothing is sent there. The code of the mainnet send is in the release, switched off. When it is on, only a version-0 payment of every input, signed in order and finalized by the wallet, is handed to a wallet; its request must carry the full summary: every output, the change and its address, and the fee, exactly as the transaction does (`MAINNET_SUMMARY_REQUIRED` without one, `WALLET_SUMMARY_MISMATCH` otherwise); the send waits for a person at a terminal, and a contract request is refused there (`MAINNET_SIGNING_DISABLED`). The wallet checks run in the page: a page whose own code is compromised can skip them, so read the wallet's own window before you approve. Kastle is offered version-0 payments only: a contract request, or a transaction that is not version 0, is refused before Kastle is asked (`WALLET_COVENANT_SIGNING_UNSUPPORTED`), and a Ledger account inside Kastle refuses to sign without sending. The codes are in the [errors reference](../reference/errors.md#wallet_-browser-wallets).

## Check your wallet with the probe

Use a throwaway workspace (never one that holds your real keystores) and Testnet-10 test funds, or simnet if your wallet has it.

1. Create the workspace: `hardkas init probe`. In its `hardkas.config.ts`, make Testnet-10 the default execution target and declare your Testnet-10 node, with the public-network opt-in (`network.allowPublic: true` is refused without `experimental: true`):
   ```ts
   export default {
     execution: { default: "tn10", targets: { tn10: { mode: "rpc", domain: "kaspa-l1", network: "testnet-10" } } },
     networks: { "testnet-10": { kind: "kaspa-rpc", network: "testnet-10", rpcUrl: "<your Testnet-10 node>" } },
     network: { allowPublic: true },
     experimental: true
   };
   ```
   No HardKAS account is needed: the wallet is the account.
2. In that workspace run `hardkas dev --headless`. It serves `http://localhost:7420` and writes its token to `.hardkas/dev-server-token`.
3. Open `http://localhost:7420/wallet-probe` in the browser that has the wallet (loopback only).
4. **Step 0:** paste the token and press **Read the server's network**. It must say `testnet-10`; if it says `simulated`, the config is not the one being read.
5. **Step 1:** press **Detect wallets**, then **Connect**. Look at the methods the wallet exposes, its `address` (`kaspatest:…`), what it reports as its network, and how HardKAS reads that network (it must be `testnet-10`).
6. **Step 2:** a recipient (your own address is pre-filled) and an amount, for example 100000000 sompi (1 TKAS). Press **Plan and ask the wallet to sign** and approve in the wallet. The request box shows `walletCall`, the exact method and arguments HardKAS sends to the wallet. The verdict box says `browserCheck: PASSED` and `hardkasCheck: VERIFIED` when the wallet took the call, signed exactly the inputs asked for, changed nothing else, and every signature verifies. Otherwise it shows the refusal code and what the wallet really returned: copy it, that is the evidence.
7. **Optional traps:** switch account in the wallet and repeat step 2 (`WALLET_ACCOUNT_CHANGED`); switch its network (`WALLET_NETWORK_MISMATCH`); lock it (`WALLET_REQUEST_REJECTED`).
8. **Step 3 (optional):** **Send through HardKAS** posts the verified signed transaction to HardKAS's send route. Press it only if you want the test payment on Testnet-10. Nothing is sent before.
9. **Step 4 (nothing on chain):** **Ask the wallet to sign the message**. The box shows the answer's shape (`hex`, `base64` or `object`), HardKAS's verdict, and the raw answer. A 65-byte base64 answer means the wallet signs messages ECDSA-style.
10. Repeat steps 5, 6 and 9 with the other wallets in the selector.
