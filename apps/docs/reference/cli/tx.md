---
title: "hardkas tx commands"
sidebar_label: "hardkas tx"
description: "Reference for the hardkas tx commands (profile, batch, plan, sign, status, send, receipt, wait, verify, compare), with their arguments, options and defaults."
---

# `hardkas tx`

## `hardkas tx profile`

### Synopsis (Generated)

**Purpose:** Show detailed mass and fee breakdown for a transaction plan stable

#### Arguments

- `&lt;path&gt;` (Required): 

#### Options

- `--json` (Default: `false`): Output as JSON

---

## `hardkas tx batch`

### Synopsis (Generated)

**Purpose:** Process a batch of payments: one transaction per payment, sent in order, or all of them in one transaction (--one-transaction) stable

#### Options

- `--file &lt;path&gt;`: Path to JSON file containing batch payments
- `--network &lt;name&gt;`: Network name
- `--one-transaction` (Default: `false`): Pay every payment of the file in ONE transaction: one payer, one output per payment (in the file's order), one change output, one fee, one submission. Refused before anything is planned, signed or sent when the file has payments from more than one payer (TX_BATCH_MULTIPLE_PAYERS), a payment without from, to or amount (TX_BATCH_PAYMENT_INVALID), or more recipients than fit in one standard transaction (TOO_MANY_OUTPUTS, which says how many fit). Without it, each payment is its own transaction
- `--workspace &lt;path&gt;`: Override workspace root directory
- `--password-env &lt;env&gt;`: Read the keystore password of the batch's encrypted payers from this environment variable (read once, before the first payment)
- `--password-stdin` (Default: `false`): Read the keystore password of the batch's encrypted payers from stdin (read once, before the first payment)
- `--yes` (Default: `false`): Confirm the broadcast. Required unless the network is simulated or simnet: without it the batch (every payment of it) is refused (NOT EXECUTED, exit 3, TX_SEND_CONFIRMATION_REQUIRED) and nothing is sent or written
- `--json` (Default: `false`): Output as JSON

---

## `hardkas tx plan`

### Synopsis (Generated)

**Purpose:** Build a transaction plan artifact stable

#### Arguments

- `&lt;from&gt;` (Optional): 
- `&lt;to&gt;` (Optional): 

#### Options

- `--target &lt;name&gt;`: Named execution target from hardkas.config.ts
- `--from &lt;accountOrAddress&gt;`: Sender account name or address (default: alice)
- `--to &lt;address&gt;`: Recipient address or account name (default: bob). Repeat it as --to &lt;recipient&gt;=&lt;kas&gt; (no --amount) to pay several recipients in one transaction: one output each, in the order given, one change output and one fee
- `--amount &lt;kas&gt;`: Amount in KAS, up to 8 decimals (default: 1)
- `--network &lt;name&gt;`: simulated, simnet, devnet, testnet-10, testnet-12 or mainnet (default: the config's default target)
- `--fee-rate &lt;sompiPerMass&gt;`: Whole sompi per gram of mass, at least 1 (default: 1 in the simulator, live node getFeeEstimate on real networks bounded by maxFeeRate)
- `--max-fee &lt;sompi&gt;`: Total fee limit in sompi: the plan is refused (FEE_EXCEEDS_MAX) above it, and the limit is recorded in the plan and enforced again at sign and send. The workspace's networks[&lt;net&gt;].maxFeeSompi also applies; the lower one wins. No limit by default
- `--change &lt;accountOrAddress&gt;`: Change destination (account name or address); default: the sender
- `--lock-time-daa &lt;n&gt;`: Absolute lock time as a DAA score (below 500000000000): the transaction is valid only once the node's virtual DAA score is above it; `tx send` refuses to broadcast it earlier (LOCK_TIME_NOT_REACHED, nothing sent). Not with --lock-time-ms; not on the simulator
- `--lock-time-ms &lt;t&gt;`: Absolute lock time as milliseconds since the epoch (at or above 500000000000): valid only once the node's past median time is above it; `tx send` refuses to broadcast it earlier. Not with --lock-time-daa; not on the simulator
- `--confirm-distant-lock-time` (Default: `false`): Plan a lock time more than about a day past the node's position (864000 DAA, or 86400000 ms); refused without it (LOCK_TIME_DISTANT_UNCONFIRMED)
- `--allow-new-payment-after-unknown` (Default: `false`): Plan this payment although an earlier submission of the same payment (same sender, recipient and amount) recorded in this workspace has an unknown outcome: you state that a separate second payment is intended. Without it such a plan is refused (PAYMENT_OUTCOME_UNRESOLVED), because the node may hold the first transaction: check `hardkas tx status &lt;txId&gt;` first. Node networks only
- `--provider &lt;type&gt;` (Default: `auto`): Provider mode (auto, rpc, simulated)
- `--url &lt;url&gt;`: Node wRPC URL (default: the network's rpcUrl in hardkas.config.ts; without one, ws://127.0.0.1:18210 for simnet and ws://127.0.0.1:18610 for devnet)
- `--out &lt;path&gt;`: Save plan as artifact JSON
- `--save &lt;path&gt;`: Alias for --out (Save plan as artifact JSON)
- `--workflow-id &lt;id&gt;`: Optional deterministic workflow ID override
- `--assumption-level &lt;level&gt;`: Optional assumption level override
- `--wait-lock` (Default: `false`): No effect, kept for compatibility: the command takes no lock of its own, and each store write waits for the store (up to 30 s)
- `--lock-timeout &lt;ms&gt;` (Default: `30000`): No effect, kept for compatibility (see --wait-lock)
- `--json` (Default: `false`): Output as JSON

### Semantic Contract (Curated)

- **Environments:** Simulator, Localnet, RPC
- **Reads:** Workspace config, Kaspa node RPC (for real-node path)
- **Writes:** TxPlanArtifact json file
- **Produces:** TxPlanArtifact
- **Accepted Identifiers:** 
- **Evidence Semantics:** Proves that a geometrically valid, fee-paying transaction was possible using available UTXOs at a specific virtualDaaScore.
- **Planner Path:** The kaspa-wasm Generator on every path: a real node (`KASPA_WASM_GENERATOR`) and the simulator (`SYNTHETIC_SIMULATOR`, over its identities).

#### Known Limitations
- A payment that needs more than one transaction is refused (`MULTI_TRANSACTION_PLAN_REQUIRED`): consolidate the UTXOs first.

#### Related
- Concept: /concepts/transaction-lifecycle.md
- Concept: /guides/transactions/fees-and-mass.md
- Guide: /guides/transactions/plan-sign-send.md

---

## `hardkas tx sign`

### Synopsis (Generated)

**Purpose:** Sign a transaction plan artifact stable

#### Arguments

- `&lt;planPath&gt;` (Required): 

#### Options

- `--account &lt;name&gt;`: Account name to sign with
- `--out &lt;path&gt;`: Save signed artifact JSON
- `--fixture` (Default: `false`): Sign with the built-in fixture test key (any network except mainnet)
- `--threshold &lt;number&gt;`: Synthetic multisig threshold for tests (no Kaspa multisig script is produced)
- `--required-signers &lt;list&gt;`: Comma-separated signers, no spaces (with --threshold above 1)
- `--append` (Default: `false`): Append signature to a partially signed transaction
- `--target &lt;name&gt;`: Named execution target from hardkas.config.ts
- `--password-env &lt;env&gt;`: Read the encrypted account's keystore password from this environment variable
- `--password-stdin` (Default: `false`): Read the encrypted account's keystore password from stdin
- `--foreign-plan` (Default: `false`): Sign a node-network plan not made by this user here (another machine or person, or edited after planning); read the outputs the refusal lists first
- `--wait-lock` (Default: `false`): No effect, kept for compatibility: the command takes no lock of its own, and each store write waits for the store (up to 30 s)
- `--lock-timeout &lt;ms&gt;` (Default: `30000`): No effect, kept for compatibility (see --wait-lock)
- `--json` (Default: `false`): Output as JSON

### Semantic Contract (Curated)

- **Environments:** Simulator, Localnet, RPC
- **Reads:** TxPlanArtifact, Local private keys / deterministic simulator keys
- **Writes:** SignedTxArtifact json file
- **Produces:** SignedTxArtifact
- **Accepted Identifiers:** `filepath`, `canonical artifactId`
- **⚠️ Side Effects:** Cryptographic signing operations
- **Evidence Semantics:** Proves authorization. Cryptographically asserts that the holder of the private keys approved the exact geometric bounds in the plan.

#### Related
- Concept: /concepts/security-model.md
- Guide: /guides/transactions/plan-sign-send.md

---

## `hardkas tx status`

### Synopsis (Generated)

**Purpose:** Show the derived state of a txId (SUBMITTED, MEMPOOL_ACCEPTED, ACCEPTED, CONFIRMED, FINALIZED, REORGED, …) from the workspace evidence plus one new observation, or the signature coverage of a plan/signed artifact path

#### Arguments

- `&lt;txIdOrPath&gt;` (Required): 

#### Options

- `--no-observe`: Derive from the evidence already in the workspace; take no new observation
- `-n, --network &lt;network&gt;`: Network whose configured node observes (default: the network of the recorded submission)
- `--since &lt;chainBlockHash&gt;`: Scan the node's virtual chain from this chain block (64 hex; it must precede the tx's acceptance) — for a tx sent outside this workspace
- `--address &lt;address&gt;`: Locate the transaction first through the history of an address it pays or spends from (a bounded window of the node's selected chain: from --since, else the last --lookback chain blocks); found, the new look scans from the chain block before its acceptance (also when its outputs were spent since)
- `--lookback &lt;chainBlocks&gt;`: With --address and no --since: the history's window, in chain blocks back from the node's sink (default 1000, at most 100000)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas tx send`

### Synopsis (Generated)

**Purpose:** Broadcast a signed transaction or send directly stable

#### Arguments

- `&lt;signedPath&gt;` (Optional): 

#### Options

- `--target &lt;name&gt;`: Named execution target from hardkas.config.ts (signed-artifact mode: it must match the artifact and never redirects the send)
- `--from &lt;accountOrAddress&gt;`: Sender (shortcut mode)
- `--to &lt;address&gt;`: Recipient (shortcut mode)
- `--amount &lt;kas&gt;`: Amount in KAS (shortcut mode)
- `--network &lt;name&gt;`: Network name
- `--fee-rate &lt;sompiPerMass&gt;`: Fee rate in sompi per mass (shortcut mode)
- `--lock-time-daa &lt;n&gt;`: Shortcut mode: Absolute lock time as a DAA score (below 500000000000): the transaction is valid only once the node's virtual DAA score is above it; `tx send` refuses to broadcast it earlier (LOCK_TIME_NOT_REACHED, nothing sent). Not with --lock-time-ms; not on the simulator
- `--lock-time-ms &lt;t&gt;`: Shortcut mode: Absolute lock time as milliseconds since the epoch (at or above 500000000000): valid only once the node's past median time is above it; `tx send` refuses to broadcast it earlier. Not with --lock-time-daa; not on the simulator
- `--confirm-distant-lock-time` (Default: `false`): Shortcut mode: Plan a lock time more than about a day past the node's position (864000 DAA, or 86400000 ms); refused without it (LOCK_TIME_DISTANT_UNCONFIRMED)
- `--password-env &lt;env&gt;`: Shortcut mode: read the sender's keystore password (an encrypted account) from this environment variable
- `--password-stdin` (Default: `false`): Shortcut mode: read the sender's keystore password (an encrypted account) from stdin
- `--provider &lt;type&gt;` (Default: `auto`): Provider mode (auto, rpc, simulated; signed-artifact mode only)
- `--url &lt;url&gt;`: RPC URL (optional override)
- `--wait` (Default: `false`): After the node accepts the send, wait until the transaction is CONFIRMED, as `hardkas tx wait &lt;txId&gt;`, on the same node (--url, else the network's configured one). Not reaching it in time is TX_SEND_WAIT_FAILED (exit 1): the transaction was still submitted
- `--wait-timeout &lt;seconds&gt;`: With --wait: how long to wait, in seconds or with a unit (500ms, 60s, 2m) (default: 60)
- `--yes` (Default: `false`): Confirm broadcast. Required unless the network is simulated or simnet (in shortcut mode, unless --network simulated or simnet is given): without it the send is refused (NOT EXECUTED, exit 3, TX_SEND_CONFIRMATION_REQUIRED) and nothing is written
- `--wait-lock` (Default: `false`): No effect, kept for compatibility: the command takes no lock of its own, and each store write waits for the store (up to 30 s)
- `--lock-timeout &lt;ms&gt;` (Default: `30000`): No effect, kept for compatibility (see --wait-lock)
- `--json` (Default: `false`): Output as JSON
- `--track &lt;label&gt;`: Signed-artifact mode: after an accepted broadcast, record a deployment with this label
- `--preflight` (Default: `false`): Payments: right before the broadcast, check every input at the node (unspent, as planned, no covenant id, not pending in its mempool) and verify each input's signature against the node's UTXO; anything it cannot verify refuses the send. One node's view, not a consensus validation
- `--allow-unplanned` (Default: `false`): Signed-artifact mode: send a signed transaction that names no plan of this workspace (signed elsewhere). HardKAS then cannot check that it is a planned transaction nor its fee limit: you take both on yourself. Without it such a send is refused (SEND_PLAN_UNRESOLVED). Never on mainnet (MAINNET_UNPLANNED_SEND_REFUSED)

### Semantic Contract (Curated)

- **Environments:** Simulator, Localnet, RPC
- **Reads:** SignedTxArtifact
- **Writes:** The simulator: a TxReceipt json file. A node send: a TxSubmission json file (`hardkas.txSubmission.v1`). Both under .hardkas/artifacts/receipts/
- **Produces:** TxReceipt (simulator), TxSubmission (node send)
- **Accepted Identifiers:** `filepath`, `canonical artifactId`
- **⚠️ Side Effects:** Submits transaction to network mempool or mutates local simulator state.
- **Evidence Semantics:** Proves submission acceptance by the target environment (mempool inclusion or simulator mutation). DOES NOT prove finality. With `--wait`, the command also waits until the transaction is CONFIRMED on the same node.

#### Known Limitations
- The printed next steps name the receipt's canonical artifactId (`hardkas explain <artifactId>`); the txId is reported as `txId` and is looked up with `--tx`.

#### Related
- Concept: /concepts/transaction-lifecycle.md
- Guide: /guides/transactions/plan-sign-send.md

---

## `hardkas tx receipt`

### Synopsis (Generated)

**Purpose:** Show transaction receipt stable

#### Arguments

- `&lt;txId&gt;` (Required): 

#### Options

- `--json` (Default: `false`): Output as JSON

---

## `hardkas tx wait`

### Synopsis (Generated)

**Purpose:** Wait until the derived state of a txId reaches ACCEPTED or CONFIRMED (blue-score depth ≥ the HardKAS policy), observing the configured node, then until that node's UTXO view reflects it stable

#### Arguments

- `&lt;txId&gt;` (Required): 

#### Options

- `--until &lt;target&gt;` (Default: `confirmed`): accepted or confirmed
- `--timeout &lt;seconds&gt;` (Default: `60`): Timeout in seconds
- `--interval &lt;seconds&gt;` (Default: `2`): Seconds between observations
- `-n, --network &lt;network&gt;`: Network whose configured node observes (default: the network of the recorded submission)
- `--url &lt;url&gt;`: Node wRPC URL that observes, instead of the network's configured one (as tx send --url)
- `--since &lt;chainBlockHash&gt;`: Scan the node's virtual chain from this chain block (64 hex; it must precede the tx's acceptance) on the first look — for a tx sent outside this workspace
- `--address &lt;address&gt;`: An address the tx pays (repeatable), for a tx sent outside this workspace with no --since: the scan starts at the node's sink when the wait starts; an output of the tx listed there before that point makes the wait walk back along the node's selected chain (--lookback) and scan from there, else it ends (TX_WAIT_ACCEPTED_BEFORE_CURSOR); the UTXO view is checked there
- `--lookback &lt;chainBlocks&gt;`: With --address: chain blocks the wait may walk back from the node's sink (getBlock, selected parent) to find a tx accepted before it started (default 1000, at most 10000, 0 = never); the acceptance is the node's own virtual-chain answer from there. Given explicitly, the wait starts at the sink even when this workspace stored looks at the txId
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas tx verify`

### Synopsis (Generated)

**Purpose:** Perform deep semantic verification of a transaction plan preview

#### Arguments

- `&lt;path&gt;` (Required): 

#### Options

- `--json` (Default: `false`): Output as JSON

---

## `hardkas tx compare`

### Synopsis (Generated)

**Purpose:** Compare simulated vs real receipts for fidelity stable

#### Arguments

- `&lt;simulatedPath&gt;` (Required): 
- `&lt;realPath&gt;` (Required): 

---

