[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / assertNoUnresolvedPaymentConflict

# Function: assertNoUnresolvedPaymentConflict()

> **assertNoUnresolvedPaymentConflict**(`input`): `void`

Defined in: packages/sdk/src/payment-guard.ts:337

MB-02 · Refuses planning a payment `(network, fromAddress, to, amountSompi)` while an earlier submission of that same
payment, made from this workspace, has an outcome nobody knows (a submit call that timed out, a lost connection, a
send that was interrupted before its outcome was recorded): the node may hold that transaction, and a second one built
on other inputs would pay twice. Lifted only by `allowNewPaymentAfterUnknown: true` (a separate second payment is
intended) or by what the workspace has since observed of that transaction (ACCEPTED, CONFIRMED, FINALIZED).

With `sending`, the same question is asked for a transaction about to be sent (`sdk.tx.send`): see the option.

It fails closed (review of the mainnet branch, R-2):
 - a submission record that no longer verifies is read all the same: what it says may still be true;
 - a submission whose signed artifact is not in the store is followed to its plan through the plan identity its fee
   names; when nothing says which payment it was, it may be this one: on mainnet that refuses too (on a test network
   it does not, or one such record would stop every later plan of the workspace);
 - a send that left its note and no record (`noteBroadcastAttempt`) counts as a submission with an unknown outcome,
   until a submission of that transaction is recorded as accepted or the workspace has seen it accepted;
 - the network is compared by what each name declares, not by its spelling, and on mainnet the addresses decide;
 - observations are read from the workspace's own store when the caller hands none;
 - REORGED does not lift it.

## Parameters

### input

[`UnresolvedPaymentCheckInput`](../interfaces/UnresolvedPaymentCheckInput.md)

## Returns

`void`
