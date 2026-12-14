---
title: "Large Wallet Consolidation"
description: "Merge the thousands of small coinbase UTXOs a mining account collects with hardkas accounts consolidate, smallest first, skipping immature outputs."
---

# Large Wallet Consolidation

If your node has mined thousands of blocks to an account, that account holds thousands of small coinbase UTXOs.
`accounts consolidate` merges them, smallest first; immature coinbase outputs are skipped.

## 1. Dry Run
Detect how many transactions are needed (the account is required; without `--execute` the command only estimates):
```bash
hardkas accounts consolidate <account> --network simnet --dry-run
```

## 2. Execution
Execute the consolidation: one transaction per batch, each to the account's own address.
```bash
hardkas accounts consolidate <account> --network simnet --execute --yes
```
For an encrypted account, add `--password-env <VAR>` (the variable that holds its keystore password) or
`--password-stdin`. Mainnet is refused.

Each batch is one transaction of up to `--batch-size` UTXOs (default 70), and the command stops once
`--target-utxos` UTXOs or fewer are left (default 20). One standard transaction holds at most 88 Schnorr P2PK inputs:
a larger `--batch-size` is refused when the batch is planned (`MULTI_TRANSACTION_PLAN_REQUIRED`), before anything is
signed.

If the node does not accept a batch, the command stops at it with exit code 1: `TX_SUBMISSION_REJECTED` when the node
refused the transaction, `TX_SUBMISSION_OUTCOME_UNKNOWN` when the submit call got no answer and the node may have
received it (check with `hardkas tx status <txId>`). The message names the batch, its transaction and the transactions
sent before it. Those stay sent; the batches after it are not planned, signed or sent. Wait until the ones sent are
accepted (`hardkas tx wait <txId>`), then run the command again: it reads the account's UTXOs anew.

*Note: the batches spend different UTXOs of one listing, so they are sent one after another and the command does not
wait for them to confirm. Check the result afterwards with `hardkas accounts balance <account>`.*
