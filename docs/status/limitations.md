---
title: Limitations and Boundaries
description: What HardKAS deliberately does not do, and the known gaps in the current release.
---

# Limitations and Boundaries

These are product boundaries, not footnotes. HardKAS is built so that the things
it does not do are visible rather than implied, and so that a workflow fails
loudly at a boundary instead of quietly crossing it.

The machine-readable values behind everything on this page — what is `READY`,
what is `NOT_CLAIMED`, what is `BLOCKED_BY_POLICY` — are generated from the code
in [Release Claims](./claims.generated.md). Read this page for the reasoning;
read that one for the current values.

## What HardKAS is not

| HardKAS is not | Because |
| :------------- | :------ |
| **A wallet** | The keystore exists for local, automated, reproducible workflows. It does not manage seed phrases for end users and is not a place to import mainnet keys. |
| **A custody system** | There are no secure enclaves and no HSM integration. Nothing here is built to hold real capital. |
| **A consensus layer** | HardKAS reaches no distributed agreement. It works offline, trusting the deterministic hash of artifacts on your own disk. |
| **A replacement for a Kaspa node** | Network state comes from Kaspa RPC nodes. HardKAS does not index the global DAG. |
| **A smart-contract VM** | It orchestrates workflows and enforces determinism around external computation. It runs no Turing-complete state machine of its own. |

## What HardKAS is

- A **deterministic transaction workflow layer**: identical inputs on Windows, macOS, or Linux produce byte-identical transactions and hashes.
- An **artifact integrity system**: artifacts cannot be silently mutated, reordered, or replayed out of sequence without detection.
- A **CLI and SDK framework** for building verifiable pipelines.
- A **local-first verification environment** you can exercise fully before touching any real network.

## Product boundaries

### 1. Local-first, with explicit doors to public networks

HardKAS is built around `network: "simulated"`. The real-node baseline verified by the release checks
is a local Toccata simnet with rusty-kaspad v2.1.0 (pinned by digest). It covers
Docker funding, the standard transaction lifecycle, SilverScript P2SH deploy and
spend through the official silverc v1.0.0, and 1:1 auth-bound covenants.

The boundary differs per network:

| Network | Default | What opens it |
| :-- | :-- | :-- |
| Kaspa L1 **testnet** | closed | `network.allowPublic: true` in `hardkas.config.ts` (which also requires `experimental: true`), or `policy: { allowPublic: true }` when creating the SDK. Once open, the CLI and SDK can plan, sign and send on testnet. HardKAS has not qualified that path for this release. |
| Kaspa L1 **mainnet** | **experimental, read-only** in 1.0.2 (1.0.1 and earlier refuse every mainnet connection, signature and broadcast) | Reads: a mainnet node you name, over `wss://` when it is on another machine; `doctor` and the SDK also need the public opt-in. Nothing opens signing or sending: HardKAS 1.0.2 refuses every mainnet signature (`MAINNET_SIGNING_DISABLED`: `tx sign`, a wallet connection, `prepareWalletPayment`, `pskt export`, message signatures) and every mainnet send (`MAINNET_BROADCAST_DISABLED`: `hardkas tx send`, `sdk.tx.send`, the mobile client's `submitTransaction`, `WalletToolkit`): no wallet is asked and no transaction is handed to a node. HardKAS's RPC clients never submit to mainnet (`MAINNET_DIRECT_SUBMIT_REFUSED`). These are constants in `core/src/mainnet-policy.ts`, not settings. The code of the mainnet send is in the release, switched off, and tested only in an internal validation profile that is not published: when it is on, it sends standard L1 payments that an external wallet signed, planned on this computer (`MAINNET_FOREIGN_PLAN_REFUSED` otherwise), only through `hardkas tx send <signed.json>` (`sdk.tx.send(signed, { confirm: "terminal" })`), after the preflight and once the code shown by the question at this computer's console is typed back, one approval per transaction (`MAINNET_CONFIRMATION_REQUIRED` otherwise). Always refused: a HardKAS key on mainnet (`accounts real generate\|import`, `kaspa wallet create`, `wallet hd`, `tx sign`, `accounts consolidate`: `MAINNET_SIGNING_DISABLED`; no mainnet key enters the account store), plaintext mainnet keys (`PLAINTEXT_MAINNET_FORBIDDEN`), unplanned sends (`MAINNET_UNPLANNED_SEND_REFUSED`), starting or managing a mainnet node, and SilverScript, covenants, KCC-20, escrow, ZK and version-1 transactions. A Toccata ZK spend counts as signed (its signature script is the authorization): `buildR0Groth16Transaction` / `buildR0Groth16Plan` refuse mainnet with `MAINNET_SIGNING_DISABLED`, and no mainnet lock is built (`zk toccata build-scripts` / `buildR0Groth16Scripts`). HardKAS's tests reach mainnet only through local stand-in nodes, and HardKAS has no Ledger signer of its own. Limit: every observed state, `FINALIZED` included, is what one node reported (`tx status` and `tx wait` mark a `FINALIZED` that one node reported as "one node's view, not corroborated by another node"). Limit: a Kaspa signature names no network, so a key (or recovery phrase) imported for a test network that also holds mainnet funds signs transactions that are valid on mainnet too, under the test network's label; `accounts real import` and `wallet hd import` therefore require `--acknowledge-key-reuse` (`KEY_REUSE_ACK_REQUIRED`). Limit: an endpoint declared as another network whose node answers mainnet is refused after that one identity answer (`getServerInfo`), with nothing else asked. Limit (of the switched-off send): the console question does not prove that a person typed the code, and none of the mainnet send's rules is a boundary against code running in the same process or as the same user ([security model](../concepts/security-model.md#mainnet)). |
| **L2** mainnet (Igra mainnet, chain id 38833, or any profile marked mainnet; l2 extension) | **locked down**: writes and connections blocked | Nothing. `allowMainnet: true` (SDK) and `--allow-mainnet` (CLI) no longer authorize anything (`packages/l2/src/network-guard.ts`: `L2_MAINNET_WRITE_BLOCKED`; an L2 client bound to a mainnet profile or chain, or whose node answers a mainnet `eth_chainId`, is refused `MAINNET_CONNECTION_DISABLED`). Limit: an unbound L2 client given a raw URL is identified only when it asks `eth_chainId` (every HardKAS L2 write binds a chain). |

Do not route high-value transactions through HardKAS.

### 2. No built-in state machine VM

HardKAS proves artifact determinism and workflow integrity. It does not execute
a general smart-contract VM, so L2 and bridge logic depend on their own runtime.

HardKAS no longer has a Silver simulator: SilverScript verdicts come from the
local runner (UNVERIFIED) or from a node. Full Kaspa VM or consensus equivalence is
not claimed.

### 3. The query store is a projection, not the truth

The SQLite query store can lag, be rebuilt, or be corrupted independently of the
artifacts it describes. The filesystem artifacts remain the source of truth. If
the projection drifts:

```bash
hardkas query store sync
hardkas query store doctor
hardkas query store rebuild
```

### 4. Legacy artifacts may be rejected rather than upgraded

Strict readers can refuse older artifacts instead of silently migrating them.
Artifacts of hash version 4 or lower are read with the `LEGACY` authentication
scope, which no decision path accepts. Treat that as a safety barrier: migration
should be explicit and auditable (`hardkas artifact migrate <path> --to 5`), not
implicit.

### 5. The dev-server is mostly observational

The dev-server exposes transaction endpoints, but it is primarily an
observability surface. The canonical local workflow is CLI-first or SDK-first.

### 6. The ZK surface is local-only and experimental

What exists (all `experimental`, no on-chain claim, mainnet `BLOCKED_BY_POLICY`):

- **Fixture coherence** (`zk proof verify`, corpus): manifests, content hashes,
  public inputs and key metadata agree. The digests are unkeyed and live in the
  same directory, so this coherence is **self-attested**: it catches accidents and
  swapped files, never provenance.
- **Groth16 pairing check** (`zk proof verify-math`, snarkjs 0.7.6 over BN254).
  `ZK_GROTH16_MATH_VERIFIED` is returned only when the verification key is
  **anchored**: pinned by the caller (`--expect-vk-hash <fingerprint>`, a value
  obtained from a source you trust) or pinned in code (`PINNED_GROTH16_VERIFICATION_KEYS`).
  A passing pairing against any other key is `ZK_GROTH16_MATH_VALID_UNANCHORED_VK`
  (exit 1): the proof is consistent with that key, whose maker may know its
  trapdoor. The weak-key check is an accident detector, not a boundary.
  Non-canonical encodings, off-curve points and G2 points outside the subgroup are
  rejected before snarkjs.
- **RISC Zero Groth16 receipts** (`zk toccata verify-receipt`): local snarkjs check
  against the pinned RISC Zero verifying key, control root and BN254 control id
  (risc0 v3.0.4, as used by rusty-kaspa 2.1.0). Generic zkVM receipts remain
  inspect-only (`RISC0_LOCAL_VERIFICATION_NOT_IMPLEMENTED`).
- **Toccata L1 scripts and transactions** (`zk toccata build-scripts`, SDK
  `buildR0Groth16Transaction`): built with the kaspa-wasm 2.1.0 `ZkScriptBuilder`
  for `OpZkPrecompile` (`0xa6`, Groth16 tag `0x20`). Building them sends nothing;
  `zk toccata spend` sends a lock's spend through HardKAS's send (below), and nothing is
  ever built for mainnet (`MAINNET_SIGNING_DISABLED`: a ZK spend needs no signature, so
  the built transaction would be complete). `zk toccata verify-scripts` takes the lock
  as hex (`--redeem-script`, `--sig-script`) or as the record `build-scripts --json`
  prints (`--scripts <record>`, whose P2SH script and addresses it checks against the
  redeem script). It accepts a lock only over the pinned RISC Zero verifying key, control root and control id,
  and says `consensusEnforced: true` only for an output-bound lock byte-identical
  to the one HardKAS builds for the outputs it carries (payout, change, one input,
  input limit); any other script is `ZK_REDEEM_SCRIPT_NOT_CANONICAL` and gets no
  claim. The receipt's claim is cross-checked against (imageId, journalHash). The
  Groth16 precompile costs 140,000 grams (14,000,000 SU) for the tag plus
  250,000 SU per verifying-key element; the compute budget must cover that
  (minimum 1550 for RISC Zero, default 1600) and fit the 500,000 block
  compute-mass limit.
- **ZK facts** (`hardkas.zkVerificationFact.v1`): records with the real image id,
  the SHA-256 of the proof bytes and no clock in their identity. `verifiedOffChain`
  is set only by HardKAS's own verifier; "not verified off-chain" is not a failure.

Limits that stay:

- **Authorization models.** `IMAGE_ID_ONLY` (`proof-only`, the default): the R0
  lock binds the image id only. Anyone holding a valid receipt of the program
  spends, to any outputs, on any network; replay and front-running are properties
  of this upstream design. HardKAS never returns testnet/mainnet addresses for a
  public test vector, and asks for an explicit acknowledgement otherwise.
  `IMAGE_ID_AND_OUTPUTS` (`proof-and-output-bound`): the redeem script also checks,
  by output introspection, the output count and the payout's (and change's) script
  public key and amount, requires exactly one input, and refuses an input above
  the bound outputs plus `maxFeeSompi`; fund it with `requiredFundingSompi`.
  Anyone with a valid receipt can still trigger that spend, but only to those
  outputs.
- **Not bound in either model:** the spent outpoint (a redeem script cannot name
  it, because the funding transaction's id commits to the P2SH; HardKAS refuses it
  as `ZK_UTXO_BINDING_UNSATISFIABLE`) and the journal (supplied by the unlocking
  script, never checked on-chain). The `HKZ1` layout of
  `createZkOutputBindingJournal` is an off-chain convention: its fields mean
  something only if the guest program enforces them. Binding a proof to its
  transaction beyond the outputs needs another script design and external
  cryptographic review.
- Off-chain (snarkjs) and on-chain (arkworks) verifiers differ in format and in
  validation details; a local VERIFIED does not predict node acceptance. No
  snarkjs Groth16 key is bridged to the precompile.
- On-chain acceptance is evidenced by the simnet suites against a
  harness-raised rusty-kaspad v2.1.0 (`zk-toccata-l1.simnet`,
  `zk-output-bound-l1.simnet`: the SDK's proof-only and bound spends accepted;
  wrong outputs, two inputs and an oversized input rejected), and by Testnet-10
  runs on 2026-11-13 with test funds, sent with the RPC client directly (the
  transaction ids are in `fixtures/toccata-v2/zk/r0-groth16-hardkas/README.md`).
  Never on mainnet.
- No proof generation, no trusted-setup provenance, no bridge or trustless exit.
- `snarkjs` and its curve libraries are GPL-3.0. snarkjs is an optional peer
  dependency of `@hardkas/sdk` and is not installed with it: until it is
  installed next to the SDK, the pairing checks above return the error status
  with `ZK_ENGINE_UNAVAILABLE` (see `packages/sdk/README.md` §7).
### 7. vProgs is inspect-only

The vProgs surface inspects local artifacts and reports capabilities and status.
It claims no vProgs runtime, no API stability, no on-chain ZK verification, no
bridge support, no trustless exit, and no testnet or mainnet readiness.

## Known gaps in this release

### SilverScript: what is real, and what is not proven

SilverScript is no longer simulation-only. `hardkas silver compile` runs the
official silverc v1.0.0, which starts from a verified private copy. `deploy` and
`spend` fund and spend P2SH contracts, and `covenant genesis|transition` build
Toccata transaction-v1 covenants. All of these run against a real rusty-kaspad
v2.1.0 node, with per-capability evidence in `fixtures/toccata-v2/silver`. The
limits:

- only **1:1 auth-bound** covenant transitions are a corpus capability with real-node evidence. 1:N, N:M
  (with a delegate, the signed KCC-20 example included) and termination, built by the SDK's v1 engine, are
  accepted by a real rusty-kaspad on simnet and their invalid variants refused (`covenant-topologies-node.simnet`);
  they are not a corpus capability. On Testnet-10 they were exercised in dated runs with test funds, through the SDK's
  engine on 2026-11-11 and from the CLI on 2026-11-22 (rows 12, 39 and 40 of the
  [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md)), not with 1.0.0 or later.
  `silver covenant genesis|transition` stay 1:1; `silver covenant start|advance` reach the other topologies from the CLI;
- `deploy`, `spend`, `covenant genesis|transition` and `escrow rescue-v1` run on
  the canonical localnet or on any other node that proves its identity by what it
  reports (`--url`, or the one the workspace declares). Apart from its identity,
  the node must say it is synced, the canonical localnet included
  (`NODE_NOT_SYNCED`). The real-node evidence is simnet (the canonical localnet,
  and nodes of the caller's own) and devnet (an own `rusty-kaspad --devnet` mined
  by the upstream CPU miner); `testnet-<n>` is accepted behind the payments'
  opt-in, and its only evidence is the dated Testnet-10 runs with test funds
  listed in the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md)
  (deploy, spend and a 1:1 covenant on 2026-11-11 with 0.13.0-rc.1; the other
  commands between 2026-11-21 and 2026-11-24): no release check runs on
  Testnet-10. Records evidenced by a node
  HardKAS does not manage say `mode: "rpc"` (earlier ones said `localnet`);
- `artifact verify` checks integrity offline on every network (mainnet included)
  and, on request, the network level (`NETWORK_OBSERVED`) and a
  confirmation by the declared policy (`CONSENSUS_CONFIRMED`, not finality) on a
  node of the artifact's own network. A transaction older than the node's pruning
  point is seen only through an output still in its UTXO set; a spent one, an old
  submission (it names no output) or one beyond the look's read window cannot be
  observed there: `NOT_OBSERVED` with reason `NOT_OBSERVABLE_HERE` and its causes
  (a limitation of that node, never evidence that the transaction does not exist);
  `NOT_FOUND` only when the whole window from a start that precedes any acceptance
  was read. `--address` (with `--lookback`) first looks for the transaction in that address's
  history over a bounded window of the node's chain, which also finds one whose outputs were
  spent since; outside that window it stays `NOT_OBSERVABLE_HERE`;
- `hardkas doctor` diagnoses the workspace's node (or `--url` / `--network`): one
  bounded getServerInfo (`--timeout`, default 8000 ms), a public network (a
  testnet, or mainnet: experimental, read-only in 1.0.2) only with
  the payments' opt-in, the
  canonical localnet only when it is the workspace's node and Docker reports it
  running. It reads what the node REPORTS (network, version, sync, UTXO index):
  a node that lies consistently passes the endpoint checks; only the managed
  localnet is proven by container and image digest. Without a node the diagnosis
  is `partial` and says why;
- the SilverScript runner (`SCRIPT_VM`, cli-debugger) has no official binary to
  pin and is always `UNVERIFIED`. It runs a scenario transaction, not the signed
  one: that transaction is version 1 and declares 100 signature operations,
  while a real v0 `silver spend` declares 1 to n. A runner pass therefore says
  nothing about the declared count or the node's standardness rules. The
  `@hardkas/testing` covenant matchers require `CONSENSUS_SIMNET` by default and
  answer "NOT VERIFIED" below it. A local runner build cannot be checked against
  the commit CI builds from: the binary does not name its source commit, its
  `toolchain.json` is written by whoever built it, and no reproducible build of
  that commit exists to compare with;
- `silver test --on-node` asks a node instead of the runner: each case HardKAS
  can reproduce becomes the transaction it describes (its own coin at the
  contract's P2SH, then the real v0 spend, or v1 through the SDK's engine), sent
  through HardKAS's send machinery, and the record carries the node's verdict
  (`CONSENSUS_SIMNET` on simnet) and the txid. These cases are not reproducible
  and have no verdict: a case without `tx` (the runner's default scenario),
  covenant entries and covenant fields, several inputs, an input at a stated
  outpoint or under another script, a literal `sig` (it signs the runner's
  scenario; name the account with `{"signature":"<account>"}`), an output without
  an address, and any case HardKAS's builder or send machinery refuses before the
  broadcast (a fee below the node's minimum or above the fee limit, a lock time
  not reached; on v1 also a signer whose key is not the one the contract checks,
  `SIGNER_SLOT_KEY_MISMATCH`). An expected failure that the node refuses for a
  reason outside the script (fee, storage mass, lock time, sequence lock) has no
  verdict (`SILVER_TEST_INCONCLUSIVE`). A verdict is one node's mempool and chain
  at one moment, and each reproducible case spends its own funded coin;
- `silver spend` does not read the redeem script for time locks or signature
  operations. The input's sequence is `--sequence` (default 0) and the declared
  signature operations are `--sig-op-count` (default: the number of signature
  arguments, at least 1). A wrong value is refused by the node and nothing is
  lost, but a branch that checks a signature argument against several keys, or
  that uses `checkMsgSig`, may need a higher `--sig-op-count` than the default.
  Without `--sig-op-count`, `silver spend` warns when the redeem script counts
  more signature operations than it declares. A contract above 15 signature
  operations is refused at `silver deploy` and `silver covenant genesis`: a node
  refuses every spend of it;
- Silver and covenant commands refuse mainnet (`SILVERSCRIPT_MAINNET_NOT_ENABLED`):
  no custom script is sent there, and no Silver or covenant command contacts a
  mainnet node.

### The escrow contracts: what the script itself does not enforce

The three escrow contracts (`EscrowFull`, `EscrowSplit` and the legacy `Escrow`,
in `packages/escrow/src/escrow-source.ts`) are unchanged in this release:
changing a byte of a contract changes the address of every escrow built from it,
so a stricter contract needs a new contract version. What the scripts do not
enforce, and what HardKAS does about it in the tool:

- **Outputs are fixed amounts, not the coin's value.** Every `EscrowFull` and
  `EscrowSplit` branch pays exactly the principal (or the two allocations). The
  fee is whatever the coin holds above that. A coin worth less than the
  principal cannot be spent by any branch. A coin worth more pays the excess as
  miner fee. The dev server funds exactly the principal plus the fee budget it
  states, refuses to fund an escrow whose fee budget is below the node's minimum
  for one of its branches (`ESCROW_FEE_BUDGET_BELOW_MINIMUM`), and refuses to sign
  a spend whose fee is above its cap, so it never burns an excess; a coin sent to
  the escrow address by anything else is not spent by the tool.
- **No one-input rule.** No branch requires `tx.inputs.length == 1`. Two coins
  at the same escrow address could be spent together against one output set, and
  the second would become fee. Only the signers can build that transaction
  (every branch needs two of the three signatures). HardKAS's builders spend one
  input, the dev server refuses a second active escrow at the same address, and
  the per-order nonce of the v2 contracts makes each address unique. The legacy
  v1 contract has no nonce: the same parties and amounts give the same address.
- **No timeout or recovery branch.** Each escrow is two of three. If two of the
  three keys are lost, the coin cannot be spent. `escrow rescue-v1` recovers a
  legacy v1 escrow through its `mutualRelease` branch, so it needs both the
  buyer's and the seller's keys.
- **The legacy v1 `mutualRelease` pins nothing**: buyer and seller together
  decide the outputs. This is by design.
- **The release is prepared from the escrow record.** The dev server marks an
  escrow funded when it broadcasts the funding, and prepares the release from the
  recorded outpoint without asking the node again. A release of a funding the
  node has not accepted yet is refused by the node; nothing is lost.

The SilverScript Counter fixture used by the covenant demos
(`fixtures/toccata-v2/silver/covenant-counter-transition/current.sil`) has no
signature and no value check: anyone can advance it and choose the successor's
value. `silver audit` says so (`COV-VALUE-001`). It is a demonstration, not a
pattern to copy.

### ZK spends, address watch, escrow, covenant topologies, KCC-20, HD wallets: their limits

- **ZK spends.** The hook that lets the v1 send check accept a ZK lock's input (`V1EngineFacts.p2shUnlock`) is experimental and set only by the SDK's ZK spend; the v1 engine never signs such an input. `zk toccata spend` rebuilds the lock from the receipt, so the receipt is needed even with `--scripts`. The CLI does not verify the receipt off chain (the fact says `NOT_PERFORMED`); the node verifies the proof. `zk toccata observe` uses the workspace's ZK fact only when exactly one matches the txId; otherwise pass `--fact`. The command is proven on simnet, and was run on Testnet-10 on 2026-11-21 and, with 1.0.0, on 2026-11-24, on a proof-and-output-bound lock (row 47 of the [evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md)).
- **`hardkas watch`** reports what kaspa-wasm's `UtxoProcessor` reports: a spend of a watched output appears when upstream reports it, and a disconnected interval only as one `resync`.
- **Escrow lifecycle.** The SDK's records (`.hardkas/escrows/`) and the dev server's journal are separate stores: an escrow created through one is not seen by the other.
- **Covenants and KCC-20.** A token's outputs are found through this workspace's records of the covenant (a node cannot be asked by covenant id): a transfer made by another workspace is not seen, only its effect. Balances count only outputs the node lists unspent and whose state commits to their address. Owners `p2pk-schnorr` and `p2pkh-schnorr` sign; `p2pkh-ecdsa`, `p2sh` and `covenant-id` owners are not offered (`KCC20_OWNER_SCHEME_UNSUPPORTED`). Minting beyond the genesis (the reference's PublicMint and TokenSeed programs) is not offered: they are not in the pinned checkout. The reference KCC-20 program carries no silverc covenant declaration, so the SDK gives the v1 engine its covenant shape from KCC-20 and its artifact; the engine checks everything else, and the node is the final judge. The unsigned draft plan of each transfer stays in the workspace next to the final plan.
- **Address history.** A node keeps no address history: `hardkas history` reads a window of the node's selected chain (by default the last 1000 chain blocks, never before its pruning point) and lists what was accepted in it. Nothing before the window's start, after its end, before the pruning point or still in a mempool is covered, and every result says so. One node answer holds a batch of chain blocks with their transactions at high verbosity: on a busy network it can be large, and the WebSocket limit applies. Proven on simnet. On Testnet-10 (2026-11-22) the default window listed a payment made minutes before; a longer window did not finish there: the walk back to the window's start costs one request per chain block (about 20 a second against that node), and those runs ended with exit code 0 and no output. A long look-back on a public network is not evidenced.
- **Browser wallets.** HardKAS's tests drive KasWare, Kastle and Kaspire through faithful fakes. On 21-nov-2026 the [probe](../start/browser-wallets.md#check-your-wallet-with-the-probe) was run against the real extensions on Testnet-10 (KasWare 0.11.6, Kaspire, Kastle): payments signed through KasWare and Kaspire, messages through all three. Kastle's payment path (its own `signTx(networkId, txJson, scripts)`; Kastle has no `signPskt`) has not been run against the real extension yet. A wallet signs for its own Schnorr P2PK address only. Kastle is offered version-0 payments only: a contract request or a transaction that is not version 0 is refused before Kastle is asked (`WALLET_COVENANT_SIGNING_UNSUPPORTED`), and a Ledger inside Kastle refuses to sign without sending. Kaspire and Kastle are held to their own `getNetwork()` answer when they offer it, re-read before every signature.
- **HD wallets.** The scan looks at UTXOs only: an address whose outputs were all spent counts as unused for the gap limit (default 20); the wallet's recorded indices extend the scan over every address it handed out. Phrases are 12 or 24 English words. The BIP39 passphrase is used byte for byte, as rusty-kaspa does: with a non-ASCII passphrase, BIP39 tools that normalise it may derive another wallet. `balance` lists every address the wallet's index handed out, receive and change, with a zero balance where it was emptied (each entry of `used` says `handedOut`), plus any funded address the scan finds. Without the password, `list`, `describe` and `balance` read the public header as written (`verified: false`); watch-only wallets are always unverified. The next-index state is not authenticated, by design. A payment is one v0 transaction from one account. `WalletToolkit` has no HD mode.

### The simulator is an approximate model

`@hardkas/simulator` (and the `kaspa-simulator` bin) is **experimental**. It is
useful for fast loops, but its verdicts are not consensus evidence:

- it identifies itself as `2.1.0-kaspa-simulator`; the canonical-node identity
  check refuses it, and `HARDKAS_SIMULATOR` / `HARDKAS_ALLOW_SIMULATOR_NODE` no
  longer have any effect;
- the 2026-11-06 repair aligned its script VM and covenant rules with rusty-kaspa
  v2.1.0: CLTV/CSV with Kaspa semantics, clean stack, push-only signature
  scripts, recomputed genesis covenant ids, coinbase maturity 1000. They were
  checked against a real node on its simnet level;
- known divergences remain. `OpZkPrecompile` and `OpChainblockSeqCommit` fail
  closed. The relay-fee rule and mempool standardness (script class, P2SH sigop
  limit) are not modelled by the validator. Time-based finality uses the wall clock unless a past median time is
  passed. The GHOSTDAG, reorg and accepting-block behaviour is an approximation,
  not a port of consensus;
- **`WrongMass` (the storage-mass commitment) is a known divergence, UNVERIFIED.** The
  simulator replaces the mass a client commits with the storage mass it computes (as the
  node's mempool does, `TxValidationFlags::SkipMassCheck`) and refuses to mine a block
  whose transaction commits another value (`check_mass_commitment`, `TxRuleError::WrongMass`).
  That rule is ported from the rusty-kaspa v2.1.0 source and is tested only against the
  simulator itself (`packages/simulator/test/mass-commitment-sim07.test.ts`). Against a
  real node only the mempool half has evidence, and for HardKAS's own builder, not for
  the simulator: `packages/testing/test/covenant-storage-mass-l1-04.simnet.test.ts`
  shows rusty-kaspad keeping its own mass instead of the one sent, and
  `construction-vectors-node.simnet` V-10 shows the same for a mass committed off by one
  (the mempool replaces it and the node mines the transaction with its own value). The block half has no
  node vector: the simulator accepts no external block, and no simnet suite submits a
  block that commits a wrong mass. A simulator `WrongMass` verdict is not consensus
  evidence;
- confirm anything that depends on timelocks, covenants, mass, fees or ordering
  on simnet before you rely on it.

### HardKAS's own transaction construction against a real node

`construction-vectors-node.simnet` (INT9) builds transactions with HardKAS itself (the
SDK's payment planner and signer, the v1 engine) and lets a rusty-kaspad v2.1.0 on simnet
judge them: txids, fees at the node's minimum (one sompi less is refused), storage mass,
Schnorr signatures, coinbase maturity at the exact DAA boundary, relative time locks
(sequence) and contract signature slots agree with the node. Known gaps:

- a signed **v0 payment commits storage mass 0**, on purpose: payments stay v0 and their
  signed bytes, txids and artifacts do not change (owner decision, 26-oct). The node's
  mempool sets its own value, which is HardKAS's computed one (tx-builder, the node's
  formula), and mines the transaction with it under the same txid: the transaction id does
  not cover the storage-mass field, in v0 or in v1 (official kaspa-wasm 2.1.0). A payment
  sent through a node is therefore unaffected; the signed artifact is not byte-for-byte the
  mined transaction (that one field differs). Evidence: `v0-storage-mass-compat-rc1-d1`
  pins a fixture payment's txid, fee and mass and the committed 0; rusty-kaspad v2.1.0 on
  simnet holds and mines the computed value, with the exact fee, the exact output value and
  the signed txid (`send-sync-v0-mass-rc1.simnet`, `construction-vectors-node.simnet` V-01).
  The v1 engine commits the node's value. Changing the v0 representation needs a new,
  versioned format and the owner's decision; none is proposed for this release;
- **absolute lock times (CLTV)** are built for payments (`tx plan|send --lock-time-daa |
  --lock-time-ms`) and SilverScript spends, and proven on a node (`cltv-ecdsa-node.simnet`):
  `tx send` refuses a transaction whose lock the node has not passed (`LOCK_TIME_NOT_REACHED`,
  nothing sent or recorded) and sends the same transaction later. A plan's lock time is bound
  into it (`SIGNED_PLAN_MISMATCH` for any other). The simulator and consolidations keep lock
  time 0 (`LOCK_TIME_NOT_SUPPORTED`). Before planning, HardKAS reads an entry's top-level
  `require(tx.daa >= x)` / `require(tx.time >= t)` and refuses a lock of the other kind or below
  an x it can read; conditional, looped or helper statements and delegate entries are the
  node's to judge, and on transaction v0 the constructor values are not known. `silver covenant
  transition|advance` take the same options (proven on the node through the SDK's
  `planTransition`). A transaction signed elsewhere and sent with `--allow-unplanned` goes to the
  node as it is;
- **ECDSA:** payments from ECDSA accounts are planned, signed (RFC 6979, low-S, with HardKAS's
  own signer: kaspa-wasm 2.1.0 has none) and verified by the preflight, proven on a node. The
  simulator, consolidations and v1 transactions stay Schnorr-only (`ECDSA_SPEND_NOT_SUPPORTED`).
  No external wallet is known to sign ECDSA Kaspa inputs. An input under a key of the other
  scheme is refused before signing (`INPUT_KEY_SCHEME_MISMATCH`). An unlocking script the
  caller makes itself and hands the signer (a signature-script authorization, as for a P2SH
  input) is used as given: HardKAS signs nothing for it. Design and evidence:
  `docs/proposals/cltv-and-ecdsa-spends.md`.

### `@hardkas/pskt-native` is on hold

The native PSKT bridge comes with no guarantee:

- its prebuilt binary is built from rusty-kaspa **2.0.1** crates (`Cargo.toml`
  pins rev `78257f27`), not v2.1.0. That PSKT format already carries the
  transaction-v1 covenant fields (`covenantId` on an input's UTXO, `covenant` on an
  output). It has no compute budget: inputs carry only `sigOpCount`;
- it ships for **win32-x64 only**, and its provenance file records no hash of the binary;
- `index.d.ts` is empty: a TypeScript consumer that imports the package does not compile;
- its signer signs with the sighash type the PSKT carries, decides key ownership
  from the PSKT's own derivations and does not review outputs (audit HK-13);
- the CLI cannot load it: no `hardkas` command registers the native adapter;
- it is not published (`private: true`), and `@hardkas/sdk` does not depend on it
  (L1-CORE-1 B5).

Rebuilding or fixing it is **BLOCKED** while the package is on hold, pending the
owner's authorization. PSKT sessions run on the SDK's default adapter instead
(`kaspa-wasm-local`, experimental), which implements export, import, inspect,
sign, combine, finalize and extract; the CLI cannot load the native one, and
`hardkas pskt` is hidden (its `import`, and signing with `--account`,
`--keystore` or `--key-stdin`, refuse with `PSKT_NOT_IMPLEMENTED`). Outside win32-x64 `hasNativeBinding` is false. In the SDK,
`pskt.registerNativeAdapter()` loads `@hardkas/pskt-native` from where the SDK is
installed; when it cannot, it returns `false` and the native adapter reports
`NATIVE_ADDON_NOT_INSTALLED`. Since the SDK no longer declares the package, that is
also the case inside this repository for code that runs the SDK's `dist` (the
`labs/bl-001-offline-multisig` and `labs/bl-002-escrow-multisig` suites, outside
every gate).

### Skipped tests that hide known gaps

The canonical gate keeps no test skipped with a `[known gap: …]` label (the last one, the `localnet fund` race, is
covered at its own level by `packages/cli/test/localnet-treasury.simnet.test.ts` and `cli-lifecycle.simnet.test.ts`, on a
real isolated simnet node). A skipped test with that label documents a defect that is known and not fixed yet; each one
is listed here so that none of them reads as a silent pass. `node scripts/check-known-gaps.mjs` fails
when a label in a test file is missing from this table.

| Known gap (label text) | Ticket | Test |
| :-- | :-- | :-- |

### Test levels: what the canonical gate does not run

`pnpm test` (`vitest.config.ts`) runs `packages/*/test`, `examples/*/test` and
`labs/testnet-runner/test` with no Docker, no node, no silverc and no network.
Everything else runs at its own level, or in no gate at all:

| Suites | Where they run | Why not in the canonical gate |
| :-- | :-- | :-- |
| `*.simnet.test.ts` (packages and examples) | `vitest.simnet.config.ts` (`pnpm test:simnet`); CI: `test-levels.yml`, job `simnet-level` | a real kaspad, started in Docker by the harness |
| `*.silverc.test.ts` (packages and examples) | `vitest.silverc.config.ts` (`pnpm test:silverc`); CI: `test-levels.yml`, job `silverc-level` | the pinned silverc installed in `HARDKAS_HOME` |
| `*.silver-runner.test.ts` | `vitest.silver-runner.config.ts` (`pnpm test:silver-runner`); CI: `test-levels.yml`, job `silver-runner-level`, with a cli-debugger built there from kaspanet/silverscript at the pinned commit | a local SilverScript runner (UNVERIFIED by policy); upstream publishes no binary |
| `*.localnet.test.ts`, `*.e2e.test.ts` | `vitest.localnet.config.ts`, `vitest.e2e.config.ts` | the managed localnet in Docker |
| `*.anvil.test.ts`, `*.foundry.test.ts`, `*.live.test.ts` | their own configs | Anvil, the pinned Foundry assets, public L2 endpoints |
| `labs/bl-001-offline-multisig/*.test.ts`, `labs/bl-002-escrow-multisig/*.test.ts` | no gate (`pnpm --filter @hardkas/example-bl-001-offline-multisig test`) | they write their outputs into tracked files of the lab, load the win32-only `@hardkas/pskt-native` binary (on hold), pin vitest 1.x, and `bl-001-b` / `bl-002-r` start a kaspad in Docker |
| `labs/showcase-suite`, `labs/02-merchant-checkout` | no gate | they have no test files |
| `packages/cli/test/examples-acceptance.node.ts` | `pnpm --filter @hardkas/cli test:examples` (node:test) | outside every gate |
| the example programs 01 to 06 (`pnpm example:*`) | `.github/workflows/hardkas-examples.yml` | programs, not test suites; they run on the in-memory simulator and each one fails its CI step |

`.github/workflows/simulator-parity.yml` runs the simulator's suites on their own when the
simulator or what it depends on changes: its typecheck and hermetic unit suite (the canonical
gate's config) on Ubuntu, macOS and Windows, and its `*.simnet.test.ts` (the simnet level's
config) against rusty-kaspad v2.1.0 in Docker on Ubuntu only. The canonical gate and
`test-levels.yml` still run the same suites. That workflow has not run in CI yet.

The three CI jobs of `test-levels.yml` and the `docs-gates` job of `ci.yml` (the docs
checks, `pnpm version:check`, `pnpm docs:check-apps-cli` and `pnpm check:licenses`) first ran
in CI on 2026-11-09. The `docs-gates` job passed. The three levels, the semantic job, the
Docker suites and the canonical gate on Ubuntu and macOS stopped while installing the pinned
toolchains: GitHub answered anonymous release downloads with 504 that morning, and macOS was
asked for a silverc that is not pinned there. The canonical gate on Windows ran and failed 3
tests, all on the runner's 8.3 short temp path (`C:\Users\RUNNER~1\…`). The examples workflow
failed its typecheck on a checkout with no `dist/`. The fixes (cached toolchains with a
retried download, kaspa-wasm only on macOS, a long-name temp directory on Windows, a build of
`@hardkas/testing` before the simulator's typecheck) have **not** run in CI yet, so none of
those suites has a CI result. The KCC-20 suites of these levels need
`HARDKAS_TEST_KCC20_REFERENCE` (a checkout of argent-lang/kcc20-reference at its pinned
commit, which CI makes) and fail without it.

The simnet harness keeps a node's data in a host directory only when asked: with
`HARDKAS_TEST_SIMNET_DATA_ROOT` (or a suite's `dataRoot`) under that root, and with a
suite's `persistData` and no root under the OS temp directory, which on Windows is on
the system drive. Those directories are left in place for inspection: nothing removes
them. Set `HARDKAS_TEST_SIMNET_DATA_ROOT` to keep node data elsewhere (CI sets it to the
runner's temp directory). With `KASPAD_BIN` (a kaspad binary instead of Docker) the data
goes to the OS temp directory and the harness removes it when the node stops. `HARDKAS_TEST_SIMNET_LABELS` adds `key=value`
labels to every container the harness starts.

The release gates that are not part of `pnpm test` (`pnpm check:artifacts`,
`pnpm artifact:corruption`, `pnpm templates:verify`, the corpora, the docs checks)
are listed with their state in `docs/status/release-claims.md`. The fixture gates
verify the corpus with `HARDKAS_TEST_IGNORE_STALENESS=1`, so their verdict does not
depend on the date; the 30-day staleness rule is tested with an injected clock.

### No L2 production tooling

The L2 extension (`@hardkas/ext-l2`, experimental and, like `@hardkas/l2`, not published in this release) covers
local and test networks (Anvil, Igra Galleon). There is no "deploy to
production" tooling for L2 sequencers or indexers, and HardKAS performs no bridge
operations.

### No mainnet propagation guarantees

A transaction that passes local simulation has been checked for structural and
lineage coherence against HardKAS's own rules. That is **not** a consensus
validity check — `vmConsensusEquivalence` is `NOT_CLAIMED`, and real nodes may
reject a locally valid transaction under their own mempool policies. Test
against Docker `simnet` before drawing conclusions about real-network behaviour.

### Waiting for a transaction sent outside the workspace

A Kaspa node has no lookup of a transaction by id: its acceptance is found by
scanning the node's virtual chain from a chain block before it (the cursor).
`hardkas tx wait <txId>` has one when the workspace recorded the submission, or a
look at the txId (`tx status --since`). For a transaction sent elsewhere it has
none, and the scan starts at the node's pruning point (days of chain on
testnet-10). Two ways in:

- `--since <chain block hash>`: a chain block you know precedes the acceptance;
- `--address <an address it pays>` (INT9 · C3): the scan starts at the node's
  sink when the wait starts, which finds a transaction **accepted after the wait
  started**. Each look that has not found it yet reads the UTXOs at that address:
  an output of the transaction carries the DAA score of its accepting chain block
  (checked on a rusty-kaspad 2.1.0 simnet). Once the target is reached the UTXO
  view is checked at the address, outputs only (the inputs are unknown here).
- a transaction **accepted before the wait started** (RC1 · D2): when that output's
  DAA score is at or below the sink cursor's, the wait walks back from the cursor
  along the node's selected chain (`getBlock`, then the block's
  `verboseData.selectedParentHash`), one chain block at a time, to the first chain
  block whose DAA score is below the output's, and scans the virtual chain from
  there (`getVirtualChainFromBlock` with accepted ids). The acceptance is then the
  node's own chain answer, sealed in the observation like any other: never the
  UTXO row, never the mempool. The walk is bounded: `--lookback <chain blocks>`,
  default 1000, at most 10000, `0` = never walk. Each step is one `getBlock`
  request (under a second for 1000 steps against the loopback stand-in node of the
  tests; a remote node costs one round trip per step). Past the bound, with `--lookback 0`, behind an explicit `--since`
  (never moved), or when the node does not serve a block of the walk, the wait ends
  at once with `TX_WAIT_ACCEPTED_BEFORE_CURSOR`: no state is claimed, and the
  message gives the output's DAA score, the cursor's, the distance, how far the walk
  went and what to pass (`--since <a chain block before that DAA score>`, or a larger
  `--lookback`). `--json` gives `cursor.origin: "lookback"` and `cursor.lookback`
  (the start, the steps, the bound, the output) when the walk found the scan start.
  A wait stores its looks, so a second wait in the same workspace continues the
  stored window forward; an explicit `--lookback` starts again from the sink (the
  remedy the error names works in the same workspace).
  Checked first on a real node: the output's DAA score is its accepting block's, the
  verbose data names the selected parent with `includeTransactions: false`, and the
  chain from the walked-to block names the accepting block (R1 probe, simnet).
- An output spent before it was seen leaves only the forward scan, which then
  times out if the acceptance was before the wait.

Evidence: simnet (rusty-kaspad 2.1.0, `cli-lifecycle.simnet`: a payment accepted
~700 DAA before the watcher's wait is CONFIRMED in the sender's own accepting
block; `--lookback 5` gives the typed error) and a loopback stand-in node
(`tx-wait-address-c3-int9`, C3-1 to C3-8). The bound is in chain blocks: one per
DAA score on a single-miner simnet; fewer than the DAA distance on a busy network.
On Testnet-10 it was exercised in dated maintainer runs with test funds: on
2026-11-11 with 0.13.0-rc.1 (a wait started before the send, and one after the fact
with `--lookback 10000`, both CONFIRMED) and on 2026-11-13 (outputs spent since, with
`--since`): rows 8 and 30 of the
[evidence index](../community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md).

### Snapshots do not capture remote node state

Snapshot tooling branches, tests, and merges **local** state. Against a real
remote backend such as the RPC plugin, snapshots capture metadata and stubs
only; they do not snapshot the remote node's DAG. Time-travel debugging stops at
the local simulation boundary.

### The RPC backend plugin is a V1

`@hardkas/plugin-rpc-backend` routes `balance()`, `history()`, and `utxos()`
reliably, but has no resilient connection pooling and no retry jitter. If the
node disconnects, restart the script. It is a workspace package: it is not
published in this release ([Versioning](./versioning.md#not-published)).

`KaspaWrpcClient.onNotification` (`@hardkas/kaspa-rpc`) receives the events of
the connection opened by `connect()` only. When that connection is replaced
without a new `connect()`, events stop without an error, and they are not
checked against the node's identity. No HardKAS command uses them; an
application that needs live events should call `connect()` again after a
disconnect, or use the watch in `@hardkas/toolkit`, which re-subscribes and
reports the gap.

### One address's UTXO list: at most about 277,000 UTXOs

HardKAS reads at most 100 MiB in one RPC message (`SDK_WEBSOCKET_MAX_PAYLOAD_BYTES` in
`@hardkas/kaspa-rpc`). A node lists an address's UTXOs in one answer, about 378 bytes
each, so an address holding more than about 277,000 UTXOs cannot be read: the answer is
refused unread and the request fails with `RPC_RESPONSE_TOO_LARGE`, which says the node
is fine and is never retried. The limit is not raised because, close to it, one read
already costs about a minute of CPU and over 1 GB of memory in the client, and V8's
string limit comes next.

- **Fail, typed:** `tx plan`, `tx flow`, `tx batch`, `accounts consolidate`,
  `rpc utxos`, `sdk.observe.address`, the SDK's `tx.plan`, `utxos.waitForSpendable*`
  and `tx` waits, and `node.fundDevWallets`. Less likely to meet it, but with the same
  code: `silver`, `escrow` and `zk toccata spend` on such an address, the toolkit
  wallet, and `PaymentToolkit.check` (as `PAYMENT_CHECK_NODE_FAILED`). A broadcast that
  meets it is an unknown outcome, never a rejection.
- **Degrade and go on:** `accounts balance` reports the node's total and leaves
  `utxoCount`, `spendableSompi`, `covenantBoundSompi` and `covenantUtxoCount` empty
  (`null`, with a `note`); `tx wait` lists the address in `utxoView.tooLargeToRead`
  and takes the state from the chain; `localnet fund` still funds.
- **How an address gets there locally:** `localnet fund --keep-miner` leaves the miner
  paying the account, about one UTXO per block; at the default miner throttle it passes
  the limit after about two hours (the command warns about it).
- **Upstream:** paginated UTXO reads (`getUtxosByAddressesV2`, rusty-kaspa #991) were
  merged on 2026-10-15 but are in no rusty-kaspa release (the latest is v2.1.0).

Use another address, consolidate before an address grows that large, or start the
localnet over (`hardkas localnet reset`).

### Node on Windows: the SDK uses the `ws` WebSocket

HardKAS talks to the node through the official kaspa-wasm `RpcClient`. That
client opens its connection through the global W3C `WebSocket`. With Node's
built-in `WebSocket` on Windows, a process that opens and closes four or more
connections and then calls `process.exit` aborts
(`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`). We reproduced this
with the bare SDK, without HardKAS code. So `@hardkas/kaspa-rpc` sets the global
to the `ws` package's `WebSocket`, as kaspa-wasm's Node instructions do, unless
something else replaced the global after HardKAS loaded. The shim also sets the
per-connection message limit explicitly to 100 MiB (`SDK_WEBSOCKET_MAX_PAYLOAD_BYTES`;
kaspa-wasm's own 1 GiB request never applied) and records each answer it refused for
its size, so the request gets `RPC_RESPONSE_TOO_LARGE` (see the UTXO limit above)
instead of a bare disconnect. This is a compatibility
shim, not a HardKAS transport: the SDK still drives the connection. It comes out
once the upstream combination is fixed (see
`packages/kaspa-rpc/src/upstream/node-websocket-compat.ts`).

### Rough edges on the start path (found running it as written)

Running [Build on your own simnet](../start/build-on-simnet.md) as written, with
the packages installed from this release's tarballs, found these. None blocks the
path; the start pages work around each one. Four others it found are fixed in
this release: `--state-map` takes a file path too and refuses an invalid value
with `SILVER_ARGS_INVALID`; the plain-text `tx receipt` of a network submission
shows its sender, recipient, amount and fee; a `getMempoolEntry` lookup answered
"not found" is no longer logged as an error; `artifact inspect` of a plan no
longer prints an invented receipt reference.

| Rough edge | Workaround on the start pages |
| :-- | :-- |
| Some refusals print no error code in plain text (`tx send` of an edited artifact, `tx plan` with nothing to spend). | `--json` shows the `code`. |
| `hardkas init` in a directory that already has a `package.json` adds no test script or test dependencies, yet its hint says `npm test`. | The install page adds `@hardkas/testing`, vitest and the script. |
| No CLI command prints an account's x-only public key, which a SilverScript `pubkey` constructor argument needs as a list of bytes. | A short helper reads `.hardkas/accounts.real.json`. |

## Related

- [Release Claims](./claims.generated.md) — the generated, authoritative values.
- [Capability Matrix](./capability-matrix.md) — what a release must prove.
- [Security Claims](./security-claims.md) — what artifact validation does and does not protect against.
- [Versioning](./versioning.md) — which surfaces are stable, preview, or experimental, and how to tell them apart.
