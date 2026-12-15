[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [sdk/src](../README.md) / SendTxOptions

# Interface: SendTxOptions

Defined in: [packages/sdk/src/tx.ts:414](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L414)

Options of `tx.send` given as an object (the string form is the endpoint alone).

## Properties

### allowUnplannedSignedTransaction?

> `optional` **allowUnplannedSignedTransaction?**: `boolean`

Defined in: [packages/sdk/src/tx.ts:452](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L452)

HK-11 · explicit, documented escape: send a signed payment that names NO plan (its lineage has no
`parentArtifactId` — a transaction signed outside this workspace's plan → sign flow). By default a real send
requires the plan that authorized the transaction (SEND_PLAN_UNRESOLVED otherwise). With this option HardKAS
cannot compare the signed transaction with any plan (no SIGNED_PLAN_MISMATCH) nor derive its fee, so no fee limit
can be checked: you take both on yourself; the submission records `fee: insufficient-evidence`. It never covers a
parent that is named but is not a plan (SEND_PARENT_NOT_PLAN), a v1 transaction (V1_SEND_PLAN_UNRESOLVED), or the
preflight (which needs the plan). Never on mainnet (MAINNET_UNPLANNED_SEND_REFUSED, a permanent rule that no mainnet
switch lifts). Default false.

***

### allowUnsyncedNode?

> `optional` **allowUnsyncedNode?**: `boolean`

Defined in: [packages/sdk/src/tx.ts:460](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L460)

RC1 · D3 · explicit, documented escape for a controlled local network only: send to a node that does not say it is
synced. By default a real send asks the node (getServerInfo) before anything else and refuses one that does not
say `isSynced: true` (NODE_NOT_SYNCED; nothing is sent or recorded), as the CLI does. Allowed on simnet and devnet
only (SEND_UNSYNCED_NODE_NOT_ALLOWED elsewhere); never implied by another option; it never applies to mainnet.
Default false.

***

### confirm?

> `optional` **confirm?**: `"terminal"`

Defined in: [packages/sdk/src/tx.ts:472](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L472)

MAINNET-ONE-DOOR-1 (decisions 1, 4, 6) · a mainnet send is made only with `confirm: "terminal"`: after every check
(the plan from the store, authored by this user on this computer; the preflight, which cannot be turned off) `send`
shows the transaction at this computer's console device — every output with its amount and destination, the change,
the inputs and fee as the node lists them, the network and the node — and sends it only when the person types the
code shown, then checks the node once more and sends through its own connection. Without it a mainnet send is
refused (MAINNET_CONFIRMATION_REQUIRED): `send` never asks by itself, so code written for a testnet does not pay on
mainnet because a person happens to be at the console. Only "terminal" is accepted; it is not read off mainnet.
The console proves that someone with access to it typed the code, not that a person did, and it is no boundary
against code running in this process (docs/concepts/security-model.md).

***

### ~~mainnetConfirmation?~~

> `optional` **mainnetConfirmation?**: `never`

Defined in: [packages/sdk/src/tx.ts:477](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L477)

#### Deprecated

MAINNET-ONE-DOOR-1: removed. A mainnet send asks at the console itself (`confirm: "terminal"`); passing
this is refused (SEND_OPTION_INVALID) on every network.

***

### persist?

> `optional` **persist?**: `boolean`

Defined in: [packages/sdk/src/tx.ts:418](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L418)

Simulator: write the receipt (default true).

***

### plan?

> `optional` **plan?**: [`TxPlanArtifact`](TxPlanArtifact.md)

Defined in: [packages/sdk/src/tx.ts:423](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L423)

Simulator: the signed artifact's plan, when the store does not hold it (used only if its recomputed identity is the
signed artifact's lineage parent). A real send reads the plan from the workspace store only.

***

### preflight?

> `optional` **preflight?**: `boolean`

Defined in: [packages/sdk/src/tx.ts:441](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L441)

PAYMENT-PREFLIGHT-1 · opt-in, for a payment (not a v1 engine transaction, which always runs its own check): right
before the broadcast, read-only, the node is asked for every input (unspent, as the plan states it, no covenant id,
not pending in its mempool) and each input's Schnorr signature (SIGHASH_ALL) is verified for the transaction sent
against the node's UTXO entry. Anything it cannot verify refuses the send; nothing is sent or recorded then. The
submission records the check (`preflight`). One node's view, not a consensus validation. Default false: unchanged.
MAINNET-ONE-DOOR-1 (decision 4): always run on mainnet, before the question and again after it; `false` is refused
there (MAINNET_PREFLIGHT_REQUIRED), and a node that cannot answer it refuses the send (fail closed).

***

### replacePendingTransition?

> `optional` **replacePendingTransition?**: `string` \| readonly `string`[]

Defined in: [packages/sdk/src/tx.ts:429](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L429)

F1.6 · explicit replacement of a pending transition of the same covenant: the artifactId(s) of its recorded
submission(s). Allowed only for a transaction that spends one of the replaced transition's covenant outpoints; the
new record names what it replaced. Never automatic.

***

### resolveOnFailure?

> `optional` **resolveOnFailure?**: `boolean`

Defined in: [packages/sdk/src/tx.ts:482](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L482)

MB-13 · Opt out of throwing `TX_SUBMISSION_REJECTED` / `TX_SUBMISSION_OUTCOME_UNKNOWN` when a broadcast returns
`accepted: false` (or fails without an answer). Defaults to `false` (throws after recording the submission).

***

### url?

> `optional` **url?**: `string`

Defined in: [packages/sdk/src/tx.ts:416](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L416)

The endpoint to send to: it must be this instance's client's (ENDPOINT-AUTHORITY-1).

***

### v1Facts?

> `optional` **v1Facts?**: `V1EngineFacts`

Defined in: [packages/sdk/src/tx.ts:431](https://github.com/KasLabDevs/HardKas/blob/bba613f3ee75889e713da1a9df5325e3e3524361/packages/sdk/src/tx.ts#L431)

F1.6 · where a v1 send gets its contract facts (default: this workspace's compile records and the pinned silverc).
