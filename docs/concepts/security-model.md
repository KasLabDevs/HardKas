---
title: Security Model
description: What HardKAS protects (keys, artifacts, workspace, execution boundaries), what it does not, and what it does and refuses on mainnet.
---

# Security Model

HardKAS is developer infrastructure, not a custody solution and not a consensus-security layer. It protects your
inputs, your plans, your keys on disk and your local workspace. Kaspa consensus alone decides whether a transaction is
valid on the network: a transaction HardKAS planned and signed correctly can still be rejected by a node, for example
when an input was spent in the meantime.

## Mainnet

> [!WARNING]
> Mainnet support is experimental and read-only. HardKAS 1.0.2 reads mainnet; it signs nothing, asks no wallet to sign
> and sends nothing there, on any route. HardKAS 1.0.1 and earlier refuse mainnet entirely. HardKAS's own tests reach
> mainnet only through local stand-in nodes.

**Reads.** HardKAS reads mainnet only from a node you name: a network entry of `hardkas.config.ts`, or `--url`
(otherwise `NETWORK_ENDPOINT_REQUIRED`). A node on another machine must use `wss://`. Plaintext `ws://` is accepted on
loopback only, unless you opt in (`--insecure-transport` on the read commands, `allowInsecureTransport` in the
config), and the record then says plaintext. The SDK opens mainnet only with `allowPublic: true`, as it does a public
testnet. A status read from one node is that node's view: `FINALIZED` from one node rests on its word alone
(`Trust: single-observer`). `hardkas tx status` and `hardkas tx wait` add "one node's view, not corroborated by another
node" to such a state, and `tx status --json` carries `trust` (`scope`, `observerCount`, `corroboratedFinality`).

**No signature and no send.** Every mainnet signature and send is refused before a wallet is asked or a node is sent
anything:

- `MAINNET_SIGNING_DISABLED`: a transaction signature (`hardkas tx sign`, `sdk.tx.sign`), a wallet connection,
  `prepareWalletPayment`, `hardkas pskt export` and message signatures;
- `MAINNET_BROADCAST_DISABLED`: `hardkas tx send`, `sdk.tx.send`, the mobile client's `submitTransaction` and
  `WalletToolkit`.

HardKAS's RPC clients never submit to mainnet either (`MAINNET_DIRECT_SUBMIT_REFUSED`). `hardkas capabilities` shows
"Mainnet experimental: reads from a node you name; no signing, no broadcast", and `hardkas doctor` reports a payment
flow on mainnet as `MAINNET_TRANSACTIONS_DISABLED`.

**HardKAS never uses a key of its own.** It never creates, imports, unlocks or signs with a key it holds
(`MAINNET_SIGNING_DISABLED`). `hardkas accounts real import`, `hardkas accounts real generate`,
`hardkas kaspa wallet create` and `hardkas wallet hd` refuse a mainnet network or address before any key exists or is
read. This rule is permanent.

**The mainnet send, switched off.** The code of the mainnet send is in the release, switched off. It is tested only in
an internal validation profile that is not published (`node scripts/mainnet-sends-validation.mjs`), against local
stand-in nodes, and it may be switched on in a later release. In this release no rule below gets as far as a wallet
or a node: a mainnet signature is refused with `MAINNET_SIGNING_DISABLED` and a send with
`MAINNET_BROADCAST_DISABLED`. When it is on, it sends only standard L1 payments signed
by an external wallet: a [browser wallet](../start/browser-wallets.md) (KasWare, Kastle, Kaspire) or a transaction
signed outside HardKAS. Ledger and other hardware wallets are not supported. Its rules:

- **No input from a HardKAS key.** A mainnet transaction is never signed, handed to a wallet or sent when an input
  spends from a key HardKAS manages for the workspace (`MAINNET_HARDKAS_KEY_REFUSED`): the dev accounts, keystores,
  real accounts, configured keys and HD wallets. Keys are compared by key, never by address or label, because a Kaspa
  signature names no network.
- **Only plans made here go out.** A mainnet transaction is sent only with the plan that authorized it, read from this
  workspace's store. HardKAS's own planner must have made that plan for this user on this computer
  (`MAINNET_FOREIGN_PLAN_REFUSED`), every address it names must be a mainnet address (`SEND_NETWORK_MISMATCH`), and
  HardKAS checks the signed transaction against it and its fee limit, in the reading the node gets
  (`SIGNED_PLAN_MISMATCH`). A plan made elsewhere, or changed after it was planned, is refused, and no option lifts that
  on mainnet. A send without a plan is refused (`MAINNET_UNPLANNED_SEND_REFUSED`). `recordAuthoredPlan` does not record
  mainnet plans (`MAINNET_PLAN_AUTHORSHIP_REFUSED`), and a record it writes never counts on mainnet. The double-payment
  rule takes the time the planner recorded the plan, never the plan's `createdAt`, which is not part of its identity.
- **A wallet gets the stored plan, and only the transaction HardKAS checked.** The hidden, experimental
  `hardkas pskt export` and `hardkas pskt sign --external-signed` run the send's plan checks on the stored copy of the
  plan, never on the file's, and print a review read back from the PSKT: every output, the change and the fee. The
  PSKT is compared field by field with the transaction those checks passed, and that the import verifies the
  signatures against; otherwise nothing is exported (`MAINNET_REVIEW_UNREADABLE`).
- **A browser wallet is asked only after its request is checked.** The request is read once, and the transaction is
  read from the very text the wallet is handed: a version-0 payment of the session's address, every input signed in
  order and finalized by the wallet. Its summary (`MAINNET_SUMMARY_REQUIRED`) must state every output with its role,
  the change and its address, and the fee, exactly as the transaction does (`WALLET_SUMMARY_MISMATCH`). A page that
  knows what the person asked for holds the transaction to it (`expect`). The Node side checks the transaction against
  the plan when it builds the request and again when it completes the payment (`WALLET_REQUEST_MISMATCH`).
- **One route sends.** `sdk.tx.send(signed, { confirm: "terminal" })` is the only route that would put a transaction
  on mainnet; `hardkas tx send <signed.json>` and the dev server's send route call it. HardKAS's RPC clients refuse every
  mainnet submit (`MAINNET_DIRECT_SUBMIT_REFUSED`), whoever holds them: `sdk.rpc`, a `hardkas run` script, an
  exported client. A script that `hardkas run` starts, and the task `hardkas task` runs, can read mainnet but never
  sign there, ask a wallet to sign, or send (`MAINNET_RUN_READ_ONLY`). The rule covers the process until it ends, what
  the code leaves running after it returns, and the processes it starts with its environment. Removing
  `HARDKAS_RUN_MAINNET_READ_ONLY` does not lift it: the process also carries a mark that its code cannot remove.
- **The person at this computer's console confirms that exact transaction.** In order, the send:
  1. refuses before anything is read when the caller did not ask for the question (`confirm: "terminal"`), turned the
     preflight off, or runs without a terminal on stdin (`MAINNET_CONFIRMATION_REQUIRED`, `MAINNET_PREFLIGHT_REQUIRED`);
  2. checks the plan, then runs the preflight: every input read at the node, unspent and as the plan states it, and
     every signature verified. If the node cannot list an input, nothing is sent;
  3. compares the inputs' keys with the keys HardKAS manages, and asks the node which network it serves;
  4. asks at the console device itself (`\\.\CONIN$` and `\\.\CONOUT$` on Windows, `/dev/tty` elsewhere), never on
     the process's stdin or stdout. The review shows only what HardKAS read: the network as the node names it, the
     node, the plan, the txId, the inputs and what they hold as the node lists them, every output with its role
     (payment or change), and the fee. Only the six-digit code drawn for that question confirms, within 180 seconds;
  5. after the answer, reads again everything that depends on the node: the double-payment rule, the lock time, what
     the node holds, and the preflight, whose inputs must be the ones shown (`MAINNET_INPUTS_CHANGED`);
  6. opens its own connection to the node, asks it again (mainnet, synced), and submits once, never retried. The
     approval is bound to the txId, the transaction's exact bytes, the plan, the network and the node, and one submit
     uses it up.

  `--yes`, `--json`, a terminal that is not interactive, and an option set to `true` are refused.

**What these rules are not.** They are rules of HardKAS's own routes, not a boundary against code you run:

- The question does not prove that a person typed the code. Any program that drives the console (terminal
  automation, a remote desktop) can type it. A process with no console cannot be asked, and its send is refused; a
  program given a pseudo-terminal passes that check, which only asks whether a terminal is attached.
- Code that runs in the same process or as the same user is outside these rules. It can open the console device,
  replace HardKAS's modules (TypeScript module privacy is no barrier), write authorship records, the planner's
  included (the HardKAS home, or `HARDKAS_AUTHORED_PLANS_DIR`, holds the key that authenticates them), edit the stores
  the key check reads, or build its own kaspa-wasm client and submit without HardKAS.
- The read-only rule of `hardkas run` and `hardkas task` binds HardKAS's own APIs only. Code under it can still:
  - start a process or a worker without the variable: that one is outside the rule (its mainnet send still needs the
    person at the console, and HardKAS's RPC clients still never submit to mainnet);
  - sign and submit with its own kaspa-wasm or socket code, outside HardKAS;
  - run before the rule exists: code that loads before HardKAS (a `--require` or `--import` preload, `NODE_OPTIONS`)
    can replace what the mark is read with, and the top-level code of `hardkas.config.ts` and its plugins runs when the
    CLI starts, before `hardkas task` enters the rule.
- A browser wallet's check runs in the page. A page whose own code is compromised can skip it and hand the wallet
  anything; without `expect`, a request whose transaction and summary were changed together passes it. HardKAS will
  not complete or send that transaction, but whoever changed the request holds the wallet's signature and can
  broadcast it without HardKAS. Read the wallet's own window before you approve.
- The preflight and the review read one node. A node that lies about the inputs or its network can mislead both: use
  a node you trust.
- The key check knows the keys this workspace's stores name, and HD keys up to each account's next index plus 20. A
  key HardKAS never saw (another workspace, another tool) is not recognised.
- None of this replaces an independent external audit.

**Still refused on mainnet:** SilverScript covenants, KCC-20 tokens, escrow, ZK and version-1 transactions; plaintext
keys (`PLAINTEXT_MAINNET_FORBIDDEN`); starting or managing a mainnet node.

These are constants in `packages/core/src/mainnet-policy.ts`, not settings: no flag, option, environment variable or
configuration changes them. Public testnets are opt-in and experimental (see
[execution worlds](./execution-worlds.md#rpc-a-public-testnet)).

## Authority: who may spend

Authority comes from the operation, not from a label on an identity. Three roles are kept apart:

- **Funding authority** creates value. On localnet, `hardkas localnet fund <identifier>` mines to the account (or the
  localnet Treasury pays it). The miner assigns the new outputs to the address and gains no authority over it.
- **The recipient** is an address in a transaction's outputs. Receiving needs no signing authority: an address HardKAS
  cannot sign for (an `external-wallet`) is a valid recipient.
- **The signer** holds the key that satisfies the script of each input it spends.

Each step proves less than the next one needs:

- **A plan is not an authorization.** A `TxPlan` maps inputs to outputs; making one needs no key (`tx plan --from`
  takes a bare address). Signing fails if HardKAS does not hold the key.
- **A signed transaction is not node acceptance.** It shows that the authority was exercised. The node can still refuse
  it: an input already spent, a fee below its floor, a lock time not reached.
- **Node acceptance is not finality.** A node send records a `TxSubmission` with its `txId`; acceptance can still be
  undone by a reorg until the transaction is final. `hardkas tx wait <txId>` waits for a confirmation depth set by
  HardKAS's policy, which is not finality.

### When HardKAS does not hold the key

A cold wallet, a multisig quorum or an external custodian signs outside HardKAS. `hardkas pskt` is hidden and
experimental in this build (see [PSKT](./pskt/index.md)). An external key signs outside HardKAS, or through a
[browser wallet](../start/browser-wallets.md) (KasWare, Kastle, Kaspire; experimental): the wallet signs what HardKAS
planned and HardKAS checks what comes back. `hardkas tx sign --threshold` is a synthetic multisig for tests: it
produces no Kaspa multisig script.

## Keys on disk

**The rules:**

1. **Development keys are public.** The dev accounts alice…erin and the localnet Treasury have deterministic keys
   that anyone can compute. They exist for the simulator and simnet only.
2. **An address is not a key.** HardKAS can plan for and fund an address it cannot sign for.
3. **Never commit `.hardkas/`.** It holds keystores, and plaintext keys if you created any. `hardkas init` writes a
   `.gitignore` for it.

**Encrypted keystores.** `hardkas accounts real generate` and `hardkas accounts real import` encrypt the key with a key
derived by Argon2id and AES-256-GCM, which also authenticates the keystore's metadata (network, address). The envelope
is a file in `.hardkas/keystore/`; `.hardkas/accounts.real.json` keeps a reference to it (`keystoreRef`), not the key.
The password comes from `--password-env <env>` or `--password-stdin`, and the key is decrypted only to sign: planning
never loads it.

**Plaintext keys.** `--unsafe-plaintext` (on `accounts real generate` and `accounts real import`) and
`hardkas localnet account create` write the raw key into `.hardkas/accounts.real.json`. Anyone who can read the
workspace can spend with it. The CLI warns and asks for confirmation (unless `--yes`), refuses plaintext for a mainnet
key, and `hardkas doctor` reports plaintext keys (`PLAINTEXT_KEYS_FOUND`). Use it for disposable simnet accounts only.

**Intentional export.** Some commands reveal a key on purpose, so that you can load a development key into a wallet:
`hardkas dev accounts reveal <alias>` (simnet only), `hardkas dev accounts export kasware`, and
`hardkas kaspa wallet create --show-private-key` (which stores nothing). Without the explicit command or flag, listing
and configuration commands (`hardkas config show --json`, `hardkas kaspa wallet list --json`) never print a secret.

**Recovery phrases.** `hardkas wallet hd` keeps BIP39 recovery phrases encrypted in `.hardkas/wallets/`
(experimental). `accounts real import` takes a private key, never a phrase.

**Imported keys and mainnet.** A Kaspa signature does not name its network, and HardKAS derives keys as rusty-kaspa does
(coin type 111111 on every network). A key or phrase you import for a test network therefore also controls its mainnet
addresses, and a transaction signed with it can be valid on mainnet. The network label guard holds, but it cannot tell a
reused key. `accounts real import` and `wallet hd import` say so and require `--acknowledge-key-reuse` before the key or
phrase is read (`KEY_REUSE_ACK_REQUIRED`). Import only keys that hold no mainnet funds; for testing, make fresh ones
(`accounts real generate`, `wallet hd create`).

### The WASM key boundary

The Kaspa WebAssembly module makes `PrivateKey` objects that point into process-local memory (`__wbg_ptr`). HardKAS never
passes such an object across a process, worker, browser or serialization boundary. A key travels as a validated hex
string, is pushed into WASM for the duration of the signature, and is released right after.

## Workflow protections

HardKAS checks a transaction at several stages before a node sees it. These are local development protections, not
properties of the Kaspa protocol.

- **Maturity filtering.** The planner leaves out outputs that are not mature yet (coinbase outputs above all), which a
  node would refuse.
- **Pending spends.** On a node, the planner reads the node's mempool and leaves out every outpoint that a pending
  transaction of the sender already spends.
- **Selected-input re-check.** At the end of planning, every selected input must still be unspent at the node and
  not spent in its mempool; otherwise planning retries and then fails (`SELECTED_UTXO_INVALIDATED`). New blocks alone
  never invalidate a plan.
- **Fee limits.** `--max-fee` (and a network's `maxFeeSompi`) is recorded in the plan and enforced again at sign and
  at send (`FEE_EXCEEDS_MAX`).
- **Execution guard.** A plan made for one world or network is refused in another, and a synthetic simulator account
  cannot sign for a node (see [the execution guard](./execution-worlds.md#the-execution-guard)).
- **Preflight.** `hardkas tx send --preflight` checks every input and its signature against the node right before the
  broadcast; in the mainnet send (switched off in 1.0.2) it always runs. It is one node's view, not consensus
  validation.
- **Workspace locks.** Store writes are atomic and coordinated by lock files in `.hardkas/locks/`, so two processes
  (or two terminal tabs) do not corrupt the same store.

Each public send route and what it checks is listed in [send routes](../status/send-routes-security.md).

<!-- qualification: workspaceLocks -->

## Artifact integrity

An artifact's identity is its content hash (see the [artifact lifecycle](./artifact-lifecycle.md)).
`hardkas artifact verify <path>` and `hardkas verify` recompute that hash and compare it with the recorded
`contentHash`; changing an amount, a recipient, a network or an input after the fact makes verification fail.

That hash is **integrity, not authentication**: it has no key, so whoever can write the workspace can also write an
artifact that verifies. What stops a forged transaction is the signature, which the node checks, and the binding of a
signed transaction to its plan. The [security claims matrix](../status/security-claims.md) lists what is protected and
what is not.

### Stored evidence is write-once

An artifact is stored under its identity once:

- Writing the same identity again keeps the stored copy byte for byte, and that stored copy is what the command returns
  or prints. Its `createdAt` and other fields outside the identity stay those of the first write.
- If the stored copy no longer verifies as that identity (it was edited), is not that identity, or is not JSON, the
  write fails with `ARTIFACT_IDENTITY_CONFLICT` and the file is left exactly as it is. A second write never repairs
  edited evidence, so the edit stays visible to `hardkas verify`.

## Credentials in URLs

An RPC URL may carry a credential. HardKAS records and shows it without the credential:

- the userinfo (`user:password@`) is removed;
- the value of every query parameter named as a secret is replaced by `REDACTED`. The names are compared without case,
  and `_` and `-` are ignored: `token`, `accessToken`, `authToken`, `apiKey`, `key`, `auth`, `access_token`, `api_key`,
  `sig`, `signature`, `password`, `passphrase`, `secret`, `secretKey`, plus the structured secret field names such as
  `privateKey` and `mnemonic`;
- the scheme, host, port, path and the other query parameters are kept as they are.

This applies to what is written into evidence and state (`txSubmission.rpcUrl` and its recorded submit error,
`txPlan.rpcUrl`, `txObservation.rpcUrl`, the fork source in `localnet.json`) and to everything the CLI prints,
including error messages and the dev server's access log. Lock files record the command, never its arguments.

> [!NOTE]
> A credential embedded in an opaque path segment (for example `https://provider.example/v3/<key>`) cannot be
> identified generically without knowing the provider, and is kept as it is.

Evidence written before this rule is never rewritten. `hardkas kaspa wallet create` stores nothing, so without
`--show-private-key` it refuses before generating a key, and points to `accounts real generate --password-env` for a
stored, encrypted account. It refuses a mainnet network in any spelling or config alias (`MAINNET_SIGNING_DISABLED`),
with or without `--show-private-key`, before any key exists: HardKAS never holds a mainnet key.

## Operator traps

- **Plaintext keys.** `--unsafe-plaintext` puts the raw key in `.hardkas/accounts.real.json`: a stray commit or a
  compromised dependency can sweep it. Keep it to disposable simnet accounts; use an encrypted keystore on a testnet.
- **The wrong network.** HardKAS refuses an account or a plan of another network (`ACCOUNT_NETWORK_MISMATCH`,
  `EXECUTION_NETWORK_MISMATCH`) and checks that a node serves the plan's network before a send. A raw transaction you
  extract and submit to a node yourself gets none of these checks. Bind the workspace's targets
  (`execution.default` and `execution.targets` in `hardkas.config.ts`) to the networks you mean.
- **Signing what you have not read.** Check the amounts and recipients of a transaction someone else built before you
  sign it, with a tool that decodes it. HardKAS cannot import a PSKT in this build, and `hardkas pskt inspect` shows a
  session file's metadata only: it decodes no payload and is no pre-signing check.
- **The wrong workspace.** With several workspaces open in several terminals, a send can go out from the wrong one.
  Check `hardkas status` and `hardkas config show` before a state-changing command. `hardkas env check` checks only
  the `HARDKAS_*` environment variables.
- **Deleting evidence.** Deleting `.hardkas/artifacts/` does not touch the chain, but it loses the link between your
  sources (for example a SilverScript `.sil` file) and what you deployed. Treat artifacts as records and back them up.

## Invariants

These are the rules the system keeps as it grows:

1. **Artifacts.** Changing a meaningful field after creation (amounts, recipients, network, inputs, outputs, payloads,
   lineage) invalidates verification. Tool metadata may change; financial or network intent may not.
2. **Signer.** Private keys never cross a process, worker, browser or serialization boundary as live WASM objects.
3. **Providers.** Simulated execution and node execution are different modes. Moving from the simulator to simnet is
   always explicit (a target, a network or a provider).
4. **Network.** A transaction artifact belongs to exactly one network. The network chosen at planning is part of the
   intent: if the target network changes, make a new plan.
5. **UTXOs.** Wallet size and transaction size are separate. The planner selects the inputs one transaction can carry;
   the signer never receives a whole wallet.
6. **RPC.** What can be checked locally (artifact integrity, network, addresses, signature structure) fails locally,
   before a node is asked.
7. **Mainnet.** HardKAS never signs with a key of its own. HardKAS 1.0.2 signs and sends nothing on mainnet; its
   switched-off send would send only a transaction planned on this computer, through one route, after the person at
   this computer's console confirmed that exact transaction ([above](#mainnet)).

## Limits

- HardKAS does not provide absolute safety, and it does not replace custody.
- It cannot detect a stolen key, sandbox a malicious dependency, or stop you from signing a payment to the wrong
  address on purpose.
- A planned and signed transaction is not guaranteed to be included: fees and reorgs are resolved by Kaspa consensus.
- If a feature is not in the capability report (the SDK's `capabilities.get()`, derived from the checks the features
  themselves use), do not assume it exists.
