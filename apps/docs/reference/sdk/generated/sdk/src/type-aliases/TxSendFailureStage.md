[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / TxSendFailureStage

# Type Alias: TxSendFailureStage

> **TxSendFailureStage** = `"before-submit"` \| `"node-rejected"` \| `"may-have-reached-node"`

Defined in: packages/sdk/src/tx.ts:934

TX-SEND-STAGE-1 · where a failed `send()` stood when it failed. An error's code alone does not say that nothing was
sent: an error with ANY code can leave `send()` after its submit call started (a plugin's hook on the record's write,
the event ledger, the lock's release). So `send()` marks every error that leaves it once its submit call started:
 - `"node-rejected"`: the error is the node's own refusal of this transaction, as `send()` threw it
   (TX_SUBMISSION_REJECTED, recorded): the node answered that it does not take it;
 - `"may-have-reached-node"`: any other error once the submit call started: the node may hold the transaction, whatever
   the error's code says.
An error without the mark left `send()` before its submit call started (`"before-submit"`): only such an error's code
can say that nothing was sent.

The mark is an own, non-writable, non-configurable property under a registered symbol, so another copy of this module
reads it too, and nothing can change or remove it once it is there (a proxy cannot report it otherwise either). An
error that cannot take it (a primitive, a frozen object, one that already carries another value) leaves `send()`
wrapped in TX_SUBMISSION_OUTCOME_UNKNOWN, which carries it; its `cause` is the original. What runs in the same process
(a plugin, the caller's own code) can still send a transaction by itself or forge an error: the mark is not a boundary
against such code.
