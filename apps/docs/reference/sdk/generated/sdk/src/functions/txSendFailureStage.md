[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / txSendFailureStage

# Function: txSendFailureStage()

> **txSendFailureStage**(`error`): [`TxSendFailureStage`](../type-aliases/TxSendFailureStage.md)

Defined in: packages/sdk/src/tx.ts:942

TX-SEND-STAGE-1 · the stage an error thrown by `send()` carries. Without the mark: `"before-submit"`. A mark that cannot
be read, or that holds anything but `"node-rejected"` or `"may-have-reached-node"`: `"may-have-reached-node"`.

## Parameters

### error

`unknown`

## Returns

[`TxSendFailureStage`](../type-aliases/TxSendFailureStage.md)
