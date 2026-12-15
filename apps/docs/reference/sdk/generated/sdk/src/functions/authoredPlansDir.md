[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / authoredPlansDir

# Function: authoredPlansDir()

> **authoredPlansDir**(): `string`

Defined in: packages/sdk/src/plan-authorship.ts:19

FORENSIC 2026-11-27 · PLAN-AUTHORSHIP-1 (TX-01 follow-up). A plan's contentHash is unkeyed: whoever can write a plan
file (a shared or synced folder, a CI artifact, an attachment) can change it — add an output, redirect one — and seal
it again, and it verifies. What they cannot do is make it a plan THIS user planned: every node-network plan HardKAS
makes is recorded by its contentHash outside the workspace (which may itself be shared), under the user's own
HARDKAS_HOME. A plan with no record was planned elsewhere or changed after it was planned; `tx.sign` signs it only
with the caller's explicit consent (`allowForeignPlan`, CLI `--foreign-plan`). The simulator is not concerned.

MA-05 hardening:
 - Each authorship record carries an explicit expiry matching `STALE_ARTIFACT_MAX_AGE_HOURS` and an HMAC keyed by
   a local secret in the authored-plans directory (`.authorship-key`), rejecting expired or tampered records.

## Returns

`string`
