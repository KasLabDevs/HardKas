[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / recordAuthoredPlan

# Function: recordAuthoredPlan()

> **recordAuthoredPlan**(`plan`, `dir?`): `void`

Defined in: [packages/sdk/src/plan-authorship.ts:111](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/plan-authorship.ts#L111)

Records a plan this user just made (by its contentHash), for a planner of its own (public since 1.0.1). Simulator
plans are not recorded; best effort, as `tx.plan`'s own record.

MAINNET-ONE-DOOR-1 (decision 2): a mainnet plan is refused (MAINNET_PLAN_AUTHORSHIP_REFUSED, nothing recorded). On
mainnet a plan counts as this user's only when HardKAS's own planner made it (`sdk.tx.plan`, `hardkas tx plan`), so a
program cannot make a plan it changed pass for one planned here. This is a rule of HardKAS's routes, not a boundary:
code that runs as the user can write the records directly (REVIEW.md 16.2, F7).

## Parameters

### plan

`unknown`

### dir?

`string` = `...`

## Returns

`void`
