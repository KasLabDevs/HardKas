## [Unreleased]

### Added
- **The custom node in CI.** The job "Custom node" of `docker-suites.yml` (Linux, a disposable Docker engine) runs `packages/cli/test/custom-node.e2e.test.ts` with the built CLI. It builds an image from the pinned official node plus one label, so the image has an id of its own, and checks that `hardkas localnet start` refuses it named by tag (`NODE_IMAGE_DIGEST_REQUIRED`), runs it named by id as a verified node with `custom: true`, lets `hardkas rpc call` reach it, confirms a payment on it, and that `rpc call` is refused on the official node (`RPC_CALL_CUSTOM_NODE_ONLY`) and while the custom image is named but the official node runs (`NODE_IDENTITY_UNVERIFIED`). The suite runs only with `HARDKAS_TEST_E2E_CUSTOM_NODE=run`, because it starts, stops and resets the canonical localnet of the engine it reaches.
  - Not covered: the derived image runs the official node's code, so no method a fork adds is called (that was run by hand, with a rusty-kaspa branch that adds one); the job runs on Linux only.

## [1.0.2] - 2026-12-15

### Added
- **Mainnet, read-only.** HardKAS reads a mainnet node you name. On mainnet it signs nothing, asks no wallet to sign and sends nothing, on any route. 1.0.1 and earlier refuse every mainnet connection, signature and broadcast. The switches are constants in `packages/core/src/mainnet-policy.ts` (reads on; wallet signing and broadcast off), not settings: no flag, option, environment variable or configuration turns signing or sending on.
  - Reads (`rpc *`, `doctor`, `tx plan|status|wait`, `history`, `watch`, the network levels of `artifact verify`, the SDK opened on mainnet) go to a node you name (`--url` or a declared endpoint; `NETWORK_ENDPOINT_REQUIRED` otherwise), over `wss://` when it is on another machine. The SDK and `doctor` also need the public opt-in (`experimental: true`, `network.allowPublic: true`).
  - A finality that only one node reported says so: `tx status` and `tx wait` add `one node's view, not corroborated by another node` to a `FINALIZED` state, and `tx status --json` carries `trust` (`scope`, `observerCount`, `corroboratedFinality`). `corroboratedFinality` needs two observers that each saw the finality; two observers of which only one did no longer count.
  - Refused on mainnet, with no wallet asked and no transaction handed to a node (`MAINNET_SIGNING_DISABLED`, `MAINNET_BROADCAST_DISABLED`): `hardkas tx send` (a signed file, `--network` in any spelling, the workspace's own network, `--from`/`--to`), `hardkas tx sign`, `hardkas pskt export` and the PSKT sessions, `sdk.tx.send`, `prepareWalletPayment`, `connectBrowserWallet` (KasWare, Kaspire, Kastle), `verifyWalletMessageSignature`, the dev server's wallet probe, `WalletToolkit` spends, and the `submitTransaction` of `@hardkas/sdk/mobile`, whose client opened for mainnet keeps reading after it. `hardkas doctor` reports the payment flow on mainnet as `MAINNET_TRANSACTIONS_DISABLED`, and `hardkas capabilities` says "no signing, no broadcast".
  - HardKAS's RPC clients never submit to mainnet (`MAINNET_DIRECT_SUBMIT_REFUSED`): `sdk.rpc`, the client of a `hardkas run` script, the exported clients. Scripts that `hardkas run` starts, and the task `hardkas task` runs, read mainnet only (`MAINNET_RUN_READ_ONLY`): in their process HardKAS signs no mainnet transaction, asks no wallet to sign one and sends none, until the process ends, in what the code leaves running and in the processes it starts with its environment. Removing `HARDKAS_RUN_MAINNET_READ_ONLY` does not lift it, and a rule mark that something else set first, saying something other than read-only, stops the task (`MAINNET_RUN_READ_ONLY_TAMPERED`) or the script. The client `officialRpcFactory` builds is read-only on every network (`OFFICIAL_RPC_FACTORY_READ_ONLY`). A policy refusal keeps its code: `LoadBalancedRpcProvider` does not ask its next node after one, and the Silver commands no longer report it as `SILVER_SUBMIT_NOT_SENT`. They hand no block to a mainnet node either: `submitBlock` refuses on a client opened as mainnet, before any connection, and on any client whose node said it serves mainnet.
  - **In the release and switched off: the mainnet sends.** Their code is kept for a later release and is tested in an internal validation profile that is not published: `node scripts/mainnet-sends-validation.mjs` and the CI job "Mainnet sends" run the tests that need the switches on, with the switches turned on inside that test run only. What that code does with the switches on: one route sends to mainnet, `sdk.tx.send(signed, { confirm: "terminal" })`, which `hardkas tx send` and the dev server's `POST /api/tx/send` call; a payment is planned with `hardkas tx plan` and signed by an external wallet, whose request must carry the summary HardKAS derives from its transaction (`MAINNET_SUMMARY_REQUIRED`, `WALLET_SUMMARY_MISMATCH`). The send checks the transaction against its plan, which must come from this workspace's store, have been planned by this user on this computer with HardKAS's own planner (`MAINNET_FOREIGN_PLAN_REFUSED`; no option lifts it on mainnet) and name only mainnet addresses (`SEND_NETWORK_MISMATCH`). It checks the transaction as it would be sent, in the reading the node gets (`SIGNED_PLAN_MISMATCH`, `MAINNET_V1_SEND_REFUSED`): on mainnet that reading must also carry nothing a payment plan does not state and the question does not show (no payload, the native subnetwork, no gas, every input at sequence 0 with one signature operation and no compute budget). Its double-payment rule (`PAYMENT_OUTCOME_UNRESOLVED`) takes the time the planner recorded the plan, never the plan's `createdAt`. It runs the preflight every time (`MAINNET_PREFLIGHT_REQUIRED`: every input read at the node, every signature verified), and refuses an input that spends from a key HardKAS manages for the workspace, compared by key (`MAINNET_HARDKAS_KEY_REFUSED`). Then it asks at this computer's console device, never on the process's stdin or stdout. The review shows the network and node, the plan, the txId, the inputs as the node lists them, every output with its role (payment or change), and the fee; only the code drawn for that question confirms it. After the answer the send checks the node again, then submits once on its own connection, with an approval bound to the transaction's exact bytes, the plan, the network and the node. `--yes`, `--json`, a terminal that is not interactive, and a send that does not ask for the question refuse (`MAINNET_CONFIRMATION_REQUIRED`).
  - With the switches on, the wallet route (`hardkas pskt export`, `hardkas pskt sign --external-signed`, `tx.checkMainnetWalletPlan`; hidden and experimental) works on the stored plan with the send's checks and prints a review read back from the PSKT. The PSKT it hands a wallet is exactly the transaction those checks passed and the import verifies the wallet's signatures against, compared field by field; otherwise nothing is exported (`MAINNET_REVIEW_UNREADABLE`). `recordAuthoredPlan` refuses mainnet plans (`MAINNET_PLAN_AUTHORSHIP_REFUSED`), and a record it writes never counts on mainnet. A plugin that says it is not mainnet ready is refused under any spelling of mainnet, and under a config alias that declares it.
  - Removed: `confirmMainnetBroadcastAtTerminal` (`@hardkas/kaspa-rpc`) and `sdk.tx.send`'s `mainnetConfirmation` option (`SEND_OPTION_INVALID`), replaced by the question above.
  - Refused on mainnet whatever the switches say: any HardKAS key (`accounts real generate|import`, `kaspa wallet create`, `wallet hd`, `tx sign`, `accounts consolidate`: `MAINNET_SIGNING_DISABLED`), plaintext keys (`PLAINTEXT_MAINNET_FORBIDDEN`), unplanned sends (`MAINNET_UNPLANNED_SEND_REFUSED`), starting or managing a mainnet node, SilverScript (`SILVERSCRIPT_MAINNET_NOT_ENABLED`), covenants, KCC-20, escrow, ZK, version-1 transactions and `WalletToolkit` spends.
  - Not covered: HardKAS's tests reach mainnet only through local stand-in nodes; no mainnet node and no mainnet funds were used. The validation profile runs the sends' code with the switches on, which is not the build that is published; the published packages are checked to refuse (the packaging smoke installs the release tarballs and tries each route). Of the sends' code, for when it is switched on: the console question does not prove that a person typed the code (a program given a pseudo-terminal passes the terminal check), and none of these rules is a boundary against code running in the same process or as the same user ([security model](docs/concepts/security-model.md#mainnet)). The read-only rule binds HardKAS's own APIs only: a process started without the variable, code that signs and submits with its own kaspa-wasm client, a preload that runs before HardKAS, and the top-level code of `hardkas.config.ts` (it runs before `hardkas task` enters the rule) are outside it. The dev server's send route reports `TX_ALREADY_SUBMITTED`, and any refusal raised before the submit whose code is not on its list, as an unknown outcome (`TX_SEND_OUTCOME_UNKNOWN`): it errs towards not paying twice. There is no Ledger signer. A browser wallet's check runs in the page: a page whose own code is compromised can skip it, and without `expect` a request whose transaction and summary were changed together passes it. HardKAS's Node side checks the transaction against the plan again before it records or sends it, but whoever changed the request holds the wallet's signature. An observed state, `FINALIZED` included, is what the nodes asked reported; observers count as independent when their endpoints differ, and a balance or UTXO read is one node's answer, without a sync check or a label. Three outputs still describe mainnet as off: `hardkas security audit` reports `mainnetFirewall: BLOCKED_BY_POLICY`, the dev server's health route answers `MAINNET_CONNECTION_DISABLED` for a mainnet workspace without reading its node, and the capabilities report gives that code as the reason SilverScript, covenants and Igra are not checked on mainnet (they do stay off mainnet).
- **A custom node build on the managed localnet.** With `HARDKAS_KASPAD_IMAGE` set to an image pinned by its content (`<repository>@sha256:<digest>`, or the local image id `sha256:<hex>` of an image built on this machine), `hardkas localnet start` runs that image as the local node. HardKAS proves it by its container, its own digest, its endpoint and its network; the version it reports is recorded, not compared, and every identity record of it says `custom: true`, so it is never read as the official release. The official image's bytes under another name are still the official node.
  - `hardkas rpc call <method>` (`--params <json>` or `--params-file <path>`, `--timeout <ms>`) sends one request by method name to the local node, for the methods a custom build adds. It takes no other endpoint, and it is refused unless the managed localnet runs a verified custom node (`RPC_CALL_CUSTOM_NODE_ONLY`, `NODE_IDENTITY_UNVERIFIED`): with the official node, use the typed `rpc` commands. The function behind it, `rawWrpcJsonCall` (`@hardkas/kaspa-rpc`), connects only to this machine or over `wss://`, asks the node which network it serves first, and sends nothing else to a node that says mainnet (`RPC_RAW_CALL_MAINNET_REFUSED`) or does not say (`RPC_RAW_CALL_NODE_UNIDENTIFIED`).
  - Not covered: run by hand on Windows with a rusty-kaspa v2.1.0 branch that adds one RPC method; no CI job starts a custom node, and it was not run on Linux or macOS.

### Changed
- **Off mainnet, a wallet is handed only a plan made here, or one whose inputs your node lists.** A plan's network label and address prefixes are the file's own word, and a signature does not commit to a network: a plan that calls itself testnet-10 can spend a mainnet output, and a wallet's signature of it is valid on mainnet. `hardkas pskt export`, `hardkas pskt sign --external-signed` (a raw transaction with `--plan`) and `walletPaymentRequestOf` took such a plan on its label. They now take a plan this user made on this machine and that still hashes to its `contentHash`, with no flag and no node, as before. Any other plan is refused (`TX_PLAN_NOT_AUTHORED`) unless `--foreign-plan` (`allowForeignPlan: true`, new) is passed, and then only when your own node of that network lists every input as unspent: the CLI asks the node of `--network` (new on `pskt export`), else the workspace's, never the plan's label (`PSKT_SIGNER_NETWORK_REQUIRED`, `PSKT_NETWORK_MISMATCH`, `PSKT_INPUTS_UNVERIFIED`, `PSKT_INPUT_NOT_ON_NETWORK`); the SDK asks the node it is open on (`WALLET_INPUT_NOT_ON_NETWORK`). So a hand-written plan now needs the flag and a node, and a plan of the simulator (never recorded, no node) is no longer exported. `prepareWalletPayment` and the mainnet route are not changed.
- **A remote `ws://` node is refused on testnet too** (`INSECURE_TRANSPORT_FORBIDDEN`), as on mainnet: a node on another machine needs `wss://`. A node on this machine (`127.0.0.0/8`, `localhost`, `::1`) is not affected. Read commands (`rpc *`, `accounts balance`, `wallet hd balance`, `tx status`, `tx wait`, `history`, `watch`) accept `--insecure-transport` to allow plaintext; `tx plan`, `tx send` and the other send-side commands have no working opt-out yet.
- **The CLI's maturity labels follow the evidence.** In `--help`:
  - `silver compile` and `silver verify` are `stable`. `silver deploy` and `silver spend` are `stable` as transaction v0 (the default) and `preview` with `--tx-version 1`. They had no label.
  - `silver covenant` and `silver engine` (all their commands, `silver engine draft` included), `kcc`, `kcc20` and `wallet hd` are `preview`: `kcc`, `kcc20` and `wallet hd` were `experimental`, the others had no label. `silver test` names both of its levels: the SilverScript runner stays `experimental`, and `--on-node` is `preview`.
  - `accounts consolidate` is `preview` (it was `alpha`).
  - No command behaves differently because of its label.
- **Time limits have their own test level.** The canonical gate checked that 1000 atomic appends took less than 30 s (`soak-longrun`), which measures the disk as much as HardKAS: the same appends took 3.8 s on an SSD and 38 s on a hard disk. The gate now checks that the 1000 appends are written whole and in order, and the limit runs at its own level (`*.perf.test.ts`, `pnpm test:perf`), in CI's cross-platform job.
- **The docs say what was run on Testnet-10.** The status pages said that covenant shapes other than 1:1, the v1 engine from the CLI, KCC-20, `silver test --on-node`, HD wallets and ZK spends had no Testnet-10 evidence. They were run there with test funds between 2026-11-21 and 2026-11-24, the last run with 1.0.0. The [evidence index](docs/community/rc-0.13.0-rc.1/EVIDENCE_INDEX.md) now lists those transactions (rows 39 to 49) and what the runs did not cover: a browser wallet on a v1 input, a Kastle payment, an HD payment with 1.0.0 or later, `history` over a long window, a KCC-20 transfer with a delegator. They are dated maintainer runs, not release checks, and no run used a version later than 1.0.0.

### Fixed
- **`hardkas torture matrix` fails when a case fails.** The command (hidden) returned exit code 0 whatever its cases did, so the CI job that runs it could not fail; and 174 of its 300 cases did fail (seed 42; 176 with seed 999), in 1.0.1 too, because the artifacts its buckets write were of an older format that the verifier refuses. It now exits 1 (`TORTURE_MATRIX_FAILED`) after writing its report, and the buckets write their artifacts as the product seals them: 300 of 300 cases pass with both seeds.
- **`@hardkas/sdk/mobile` reconnects at once.** After `close()`, or after a handshake it refused, the old socket's late close event reached the client: `connect()` called right away lost its pending requests (`RPC_CONNECTION_CLOSED`) and its connected state. A socket the client has let go no longer acts on it. Seen on Linux and macOS CI; Windows' event order hid it.
- **A payment's real send checks the transaction as it will be sent.** `sdk.tx.send` (and so `hardkas tx send` and the dev server's send route) checked a signed payload against its plan with one reader, and every HardKAS client sends the node's reading of it. The two take `amount` and `value`, `scriptPublicKey` and `script`, `txId` and `transaction_id`, and a `tx` envelope in different orders, so a payload that carried both could pass the check as one transaction and go out as another. On every node network the transaction as it would be sent must now be the plan's: its inputs in order and their sequences, its lock time, its version, and every output's amount and script (the plan's outputs, then its change). Otherwise the send refuses with `SIGNED_PLAN_MISMATCH`, and nothing is sent or recorded.
- **A failed send says where it stood, and the dev server's send route reads that first.** An error's code alone does not say that nothing was sent: an error with any code can leave `sdk.tx.send` after its submit call started (a plugin's hook on the record, the event ledger, the lock's release). `sdk.tx.send` now marks every such error: `node-rejected` for the node's own refusal, `may-have-reached-node` for anything else. An error that cannot carry the mark comes out wrapped in `TX_SUBMISSION_OUTCOME_UNKNOWN`, whose `cause` is the original. `txSendFailureStage(error)` reads the mark (`before-submit` when there is none).
  - `POST /api/tx/send` answers `outcome`: `not-sent`, `rejected`, `already-submitted` or `unknown`, with `stage`, `sdkCode` and `txId`. After the submit call started, only the node's own refusal is `rejected`; anything else is `unknown`, whatever its code, and blocks the same payment as before.
  - The route used to trust a "not sent" code wherever it came from. It also reported as unknown some refusals raised before the submit, which are `not-sent` now: `RPC_CONNECTION_FAILED` and `RPC_TIMEOUT` (the node could not be read), `FEE_EXCEEDS_MAX`, `LOCK_TIME_NOT_REACHED` and `LOCK_TIME_UNVERIFIABLE`.
  - `ALREADY_SUBMITTED` (this call sent nothing, and the node already holds this very transaction) is `already-submitted`; `TX_ALREADY_SUBMITTED` stays `unknown`.
  - Escrow's release and `silver test --on-node` read the stage first too: an error after the submit call started is an unknown outcome, never "not sent".
- **A wallet is asked to sign only the transaction HardKAS checked.**
  - Browser wallets (`session.signTransaction`): the request is read once into a frozen copy, which every check and the wallet's call use. A payment's transaction is read strictly from the very text the wallet is handed (`readWalletPaymentTransaction`): every input must be the session address's, every output a standard address of the network, and the fee not negative (`WALLET_SIGN_REQUEST_INVALID`). Its summary is derived from it (`deriveWalletSignSummary`): every output with its role (payment or change), the change and its address, and the fee. Every field the request's summary states must be what the transaction does (`WALLET_SUMMARY_MISMATCH`).
  - On mainnet the summary must state all of them and every output, and only a version-0 payment of every input, signed in order and finalized by the wallet, with the public key of its address, is handed to a wallet (`WALLET_SIGN_REQUEST_INVALID`).
  - A page that knows what the person asked for passes it as `options.expect` (`payments`, `maxFeeSompi`): a request whose transaction and summary were changed together does not match it.
  - `prepareWalletPayment` and `walletPaymentRequestOf` check the transaction the payment signer built against the plan before a request is made (`WALLET_SIGN_REQUEST_INVALID`), and `completeWalletPayment` checks it again (`WALLET_REQUEST_MISMATCH`).
  - `hardkas pskt export` (hidden, experimental) built the PSKT from the plan's own fields, while HardKAS's signer reads its addresses. An input without a stated sequence was final (u64::MAX) in the PSKT and 0 in the signer's transaction, and an output that stated a script paid that script in the PSKT and the address in the signer's transaction. The PSKT now states what the signer reads, and it is compared with the signer's transaction field by field (a transaction id does not cover an input's compute budget). If they differ, nothing is exported (`WALLET_SIGN_REQUEST_INVALID`). A version-1 payment with a compute budget is refused there: a PSKT cannot carry the budget, so the wallet's signatures could never be accepted.
  - `hardkas pskt export` prints a summary read from the transaction. A plan HardKAS cannot read as one wallet's payment gets a notice instead.
- **A wallet holding one UTXO can be swept.** `WalletToolkit.sweep()`, `sdk.tx.createConsolidationPlan` and `sdk.tx.plan({ amount: "all" })` refused it with `UPSTREAM_PLANNER_EMPTY`. HardKAS planned every sweep with the kaspa-wasm Generator's compound mode, which builds nothing from fewer than two UTXOs. One UTXO to another address is now one output of its value less the network fee, which is taken from that output: 203,600 sompi at the relay minimum for one Schnorr P2PK UTXO (the Generator prices room for a change output). Two or more UTXOs are planned as before.
  - Asked to take from an output a fee that the output does not cover, the pinned Generator ends the Node process (`RuntimeError: unreachable`; no `try`/`catch` stops it). HardKAS computes that fee first and refuses before the Generator runs: `INSUFFICIENT_FUNDS_UPSTREAM` when the UTXO does not cover it, `OUTPUT_BELOW_STANDARD_AMOUNT` when what is left would be too small for a standard output.
  - One UTXO to the address that already holds it is `CONSOLIDATION_NOT_REQUIRED`. `WalletToolkit.consolidate()` refused any wallet holding a single UTXO, even towards another address, with an untyped "Not enough UTXOs to consolidate". It now leaves that case to the planner, as it already did when the coinbase filter or `maxUtxos` left one UTXO.
  - A sweep of two or more UTXOs whose value after the fee is dust is `OUTPUT_BELOW_STANDARD_AMOUNT`, like any other remainder too small for a standard output. It was `UPSTREAM_PLANNER_EMPTY`.
  - `WalletToolkit.sweep()` and `consolidate()` refuse with typed errors: `NO_SPENDABLE_UTXOS` when there is nothing to spend, and `INSUFFICIENT_FUNDS_UPSTREAM` with what the UTXOs hold and the fee (`metadata.totalSompi`, `metadata.feeSompi`). Both used to be plain errors without a code.
- **`wallet.utxos`' plans show the fee the wallet would pay.** `consolidate()` (and `plan({ strategy: "consolidation" })`), `mergePlan()`, `splitPlan()` and `sweepPlan()` priced their transaction with the toolkit's placeholder estimate (1,000 sompi per input and per output: 2,000 sompi for one UTXO, whose sweep pays 203,600 at the relay minimum). On a `WalletToolkit` each one is now planned by the wallet's own planner (the kaspa-wasm Generator), without signing or sending anything, at the wallet's fee rate (`feeRate`, else the node's estimate for `priority`, both new options) and with the planner's refusals, the wallet's fee limit included (`FEE_EXCEEDS_MAX`). The plan's new `feeRate` is the rate it was planned at. A `WalletUtxoApi` built without a planner keeps the estimate it was given.
  - `consolidate()` is the plan `wallet.consolidate()` would sign, with its options (`to` and `maxUtxos` are new here): the same selection (the smallest spendable UTXOs first, at most `maxUtxos`; the preview took 84) and the same refusals. `sweepPlan()` is the plan `wallet.sweep()` would sign. Both leave immature coinbase outputs out, as the spends do, and say so in `warnings`.
  - `mergePlan()` is a consolidation of exactly the named UTXOs into one output to the wallet. A UTXO named twice (by `txid` and by `txid:index`) is refused; it was counted twice.
  - `splitPlan()` plans the named UTXO alone with the wallet's payment planner: with `outputs`, those amounts and the change; with `intoCount`, the UTXO's value less the fee in that many parts, the last one being the change. Like a payment, it refuses a coinbase output that is not provably mature (`NO_SPENDABLE_UTXOS`), a covenant's UTXO, a part too small for a standard output and a UTXO that does not cover the outputs and the fee.
  - `estimatedSavings` of a consolidation or a merge compares its fee with spending each input alone (one input, two outputs) at the same rate.
- **`WalletToolkit.consolidate()` takes at most 70 UTXOs by default (it was 100).** 100 Schnorr P2PK inputs do not fit in one standard transaction, so `consolidate()` without `maxUtxos` refused any wallet holding 100 UTXOs or more with `MULTI_TRANSACTION_PLAN_REQUIRED`. 70 fit, and pay 7,876,600 sompi at the relay minimum, within the default fee limit (0.1 KAS) up to 126 sompi/gram. A wallet holding more consolidates over several calls. `maxUtxos` still sets the number, and `wallet.utxos.consolidate()` previews the same selection.
- **`hardkas accounts consolidate` batches 70 UTXOs by default (it was 256).** One standard transaction holds at most 88 Schnorr P2PK inputs, so with its default `--batch-size` the command failed at the first batch of any account holding 89 spendable UTXOs or more (`MULTI_TRANSACTION_PLAN_REQUIRED`; nothing was signed or sent), and the guides gave that command for wallets with thousands of UTXOs. 70 fit, as in `WalletToolkit.consolidate()`. The help no longer says "max 512": a `--batch-size` above what one transaction holds is refused when the batch is planned, before anything is signed. Not changed: the dry run only estimates the batches (no plan, no fee), and the last batch can leave fewer UTXOs than `--target-utxos`.
- **`hardkas accounts consolidate --execute` stops at a batch the node does not accept.** It took every answer of the send for a sent batch: a transaction the node rejected was printed as "Submitted batch", the batches after it were sent too, and the command ended "Consolidation complete." with exit code 0 and the rejected transaction among its `receipts`. It now stops at that batch with `tx send`'s codes and exit code 1: `TX_SUBMISSION_REJECTED` when the node refused the transaction, `TX_SUBMISSION_OUTCOME_UNKNOWN` when the submit call got no answer and the node may have received it. The message names the batch, its transaction, the transactions sent before it (they stay sent) and how many batches were left unplanned. Both codes are now in the [error reference](docs/reference/errors.md).
- **The simulator's DAG follows rusty-kaspa v2.1.0** (`@hardkas/simulator`, still experimental and not consensus-equivalent). Compared with a real node on an isolated simnet (10 BPS):
  - GHOSTDAG uses the node's K, 124 (it was 18, the 1 BPS value; `k` can still be passed), and colours blocks as the node does: on a 610-block DAG with parallel and red blocks, selected parent, blue score, blue work, blues and reds now equal the node's for every block (blue score matched for 71.8 % of them before). `@hardkas/localnet`'s simulated DAG also defaults to K = 124.
  - The DAA score is the node's (selected parent's + mergeset size − blocks outside the difficulty window; parallel blocks share it), not +1 per block, and the past median time uses the node's sampled window. Lock times and sequence locks are checked against the virtual's DAA score and past median time: the simulator accepted four of 15 boundary transactions the node refuses (lock time equal to the DAA score or to the past median time, one past it, a sequence lock one block short); it now gives the node's verdict on all 15.
  - Transactions of merged (non-chain) blocks are accepted by the chain block that merges them, double spends are resolved by chain order, and `reorganizeToTip` keeps them, and the faucet funds, instead of dropping them. The outputs of an accepted transaction, coinbase included, carry the accepting chain block's DAA score, as on the node.
  - Acceptance validates each merged transaction in UTXO context at the accepting block's DAA score, as the node's `calculate_utxo_state` does (missing inputs, coinbase maturity, amounts, mass commitment, sequence locks, covenants, scripts): an invalid one is left unaccepted instead of being applied. A block whose coinbase is not the expected one, whose first parent is not its selected parent or whose own transactions are invalid is disqualified from the chain, and the sink is the best qualified tip (`sink_search_algorithm`) instead of a pin.
  - The coinbase is the node's: the merging block pays each blue of its mergeset its subsidy plus the fees it accepted, red rewards go to the merging miner, with the node's payload and transaction id and the subsidy schedule (simnet: 50 KAS a block). A block's reward is therefore paid by the next chain block, as on the node. `blockRewardSompi` still overrides the subsidy.
  - Blocks follow the node's limits: up to 64 parents on simnet (16 on the other networks), mergeset of at most 248 blocks; the virtual picks its parents within them. `sim.submitBlock()` / `DagChain.submitBlock()` add a block built outside the template and check it in the node's order: a given timestamp (at most 132 s ahead of the clock, after the past median time), parents, a given DAA score and bits, mergeset size and merge depth; then the body (coinbase, every transaction in isolation, the block's compute, transient and storage masses, at most 50 lanes and 1,000,000,000 gas per lane, duplicates, double spends, chained transactions, lock times). Not checked: proof of work and the header fields a submitted block does not carry (version, blue score, blue work, indirect parents). The timestamp, mass, lane and gas rules follow rusty-kaspa's sources as read; no node recording covers them. The template takes only transactions whose mempool parents are already in a block (a child is mined in the block after its parent's), skips one that would open a 51st lane or exceed its lane's gas, and drops (from the mempool) those invalid in the virtual's UTXO state. Header version 2; `getBlock` reports the hash merkle root, children, mergeset blues and reds and `isChainBlock` from the DAG, `getBlockTemplate` the virtual's parents.
  - Verified: a 1305-block DAG recorded from the node replayed block by block gives the node's coinbase ids, chain flags, sink, virtual, accepted transactions and balances; live, node A's whole DAG replayed gives the same chain, accepted transactions and address balances; header hash and hash merkle root 1306 / 1306.
  - `OpZkPrecompile` with the RISC Zero succinct tag (0x21) verifies the receipt instead of failing with `SCRIPT_UNSUPPORTED_OPCODE`. The verdict comes from rusty-kaspa v2.1.0's own Rust verifier (`crypto/txscript/src/zk_precompiles/risc0`, risc0-zkp 3.0.4 and risc0-circuit-recursion 4.0.4, the node's lockfile versions) compiled to WebAssembly: `wasm/risc0-succinct-verifier.wasm` (474 KB, shipped in the package, loaded on the first 0x21 spend, ~30 ms per receipt), built in Docker from `packages/simulator/native/risc0-succinct-verifier`. On an isolated node, rusty-kaspa's own receipt is accepted and paid at the version 1 and version 0 metering boundaries (25,000,035 script units), and 29 invalid spends (metering, stack, every parse error, wrong claim, image id, journal or control id, corrupted seals) are refused with the node's texts, on the node and on the simulator.
  - CI: new workflow `simulator-parity.yml`, run when the simulator or what it depends on changes: the simulator's typecheck and hermetic unit suite on Ubuntu, macOS and Windows, and its live `*.simnet.test.ts` against rusty-kaspad v2.1.0 in Docker on Ubuntu (GitHub's macOS and Windows runners cannot start the node's Linux image). It has not run on CI yet.
  - Difficulty, merge depth and finality follow the node. Bits come from the node's sampled difficulty window and blue work from each block's bits; `submitBlock` refuses a header with another DAA score or bits (`UnexpectedHeaderDaaScore`, `UnexpectedDifficulty`) and a block that breaks the bounded merge depth (`ViolatingBoundedMergeDepth`); the sink respects the finality point. New options: `difficultyWindowSize`, `minDifficultyWindowSize`, `difficultySampleRate`, `mergeDepth`, `finalityDepth`. Verified on recorded node DAGs: 80 blocks with 37 distinct bits; two nodes at K = 4, merge depth 12, finality 40, 117 blocks with the same refused block, sink and virtual parents.
  - The sequencing commitment (KIP-21) is computed for every chain block and is its `acceptedIdMerkleRoot`; a chain block whose header carries another one is disqualified (`BadAcceptedIDMerkleRoot`). `OpChainblockSeqCommit` (0xd4) reads it, with the node's refusals. Verified: 154 chain blocks and the template of a node DAG, and 6 spends with the node's verdicts and texts.
  - `OpZkPrecompile` with the Groth16 tag (0x20) runs the pairing check with the node's costs and error texts: 34 spends (3 valid, 31 invalid) with the node's verdicts.
  - **The mempool follows `mining/src/mempool`, and its rejection codes changed.** A rejection now carries the node's text (`Rejected transaction <id>: <rule>`) and the upstream variant as `code`: for example `RejectTxRule` where it was `RejectScriptFailed`, `RejectDoubleSpendInMempool` where it was `RejectMempoolDoubleSpend`, and `RejectNonStandard` for an insufficient fee. Code that matched the old codes must be updated. Also new: `submitTransactionReplacement` replaces by fee (it answered `SIMULATOR_RBF_UNSUPPORTED`); orphans are kept when `allowOrphan` is passed and the simulator runs with `unsafeRpc: true`; outputs and inputs must be standard; a transaction whose gas exceeds 1,000,000,000 is refused (`RejectGas`); the fee estimate is computed as the node does. The 600-sompi dust rule is gone, as on the node: a tiny output fails its storage mass instead (`DUST_LIMIT_SOMPI` stays exported, deprecated and unused). Verified: 69 operations with the node's verdicts and texts.
  - Other changes a caller can see: the genesis's DAA score is 0 (it was 1); `clock` sets the simulator's clock (block timestamps, the future-timestamp rule); a snapshot revert also drops what was computed for the blocks it removes, so blocks mined after a revert no longer inherit the acceptance results of removed blocks with the same hash (before, the UTXO set, balances and commitments could come out wrong after `snapshots.revert()`).
  - Not covered: simulator block hashes are not the node's (no UTXO commitment or PoW-level parents), so hash tie-breaks can differ; no proof of work; no pruning; `devnet`, `testnet-10` and `testnet-11` start from simnet's genesis, so their bits and commitments are not those of a node of that network (`packages/simulator/README.md`, known divergences; `packages/simulator/docs/ghostdag-architecture.md`).

## [1.0.1] - 2026-11-30

### Added
- **Experimental: `@hardkas/core/portable` and `@hardkas/sdk/mobile`**, for apps where the Kaspa WASM SDK does not load (a React Native or Expo app, a WebView). Both are plain JavaScript on `@noble/curves` and `@noble/hashes`: no module they reach imports a Node built-in or uses `Buffer` (a test checks every one of them; the tests themselves run on Node).
  - `@hardkas/core/portable`: Kaspa addresses (encode, decode and check; Schnorr, ECDSA and P2SH), private keys, script pushes and signature scripts, transaction ids, Schnorr and ECDSA sighashes and signatures, and the covenant UTXO helpers. The tests compare its addresses, script pushes and v0 transaction ids with the pinned kaspa-wasm.
  - `@hardkas/sdk/mobile`: an account from a private key, `kaspa:` payment URIs, a planner and a signer for v0 payments (Schnorr or ECDSA) that leave covenant UTXOs out, a WebSocket RPC client, and PSKT sessions handed to a phone as a QR code, whose inputs, outputs and fee the app can show before it signs. Mainnet is refused, as everywhere.
  - The mobile signer signs only what the plan shows, with the main path's checks and codes: one payment, the one the plan's header names (`TX_PLAN_HEADER_MISMATCH`); change back to the key that signs, or to an `expectedChangeAddress` the caller gives (`TX_CHANGE_NOT_PAYER`); scripts that pay the addresses shown; inputs that pay exactly the outputs plus the stated fee (`TX_VALUE_NOT_CONSERVED`); a fee within 0.1 KAS unless `maxFeeSompi` allows more (`FEE_EXCEEDS_MAX`); and SIGHASH_ALL only.
  - The RPC client broadcasts only to a node that says it is synced and on the expected network. An answer that does not name the transaction the client computed, no answer, or a connection lost after the send is `TX_SUBMISSION_OUTCOME_UNKNOWN` (observe the transaction before trying again); the node's own refusal is `TX_REJECTED`; anything refused before the send is `SUBMIT_NOT_SENT`.
  - Not covered yet: the planner does not compute KIP-9 storage mass, so the node can refuse a payment whose payment or change output is very small; the RPC client is tested only against a stand-in node.
- **Experimental: PSKT sessions work.** The local kaspa-wasm adapter (`kaspa-wasm-local`, the SDK's default on Node) now implements every PSKT operation: export, import, inspect, sign, combine, finalize and extract; in `1.0.0` it implemented none. `@hardkas/sdk/mobile` signs a session with a pure-JavaScript adapter (`portable-js`). `hardkas pskt` stays hidden and experimental.

### Security
- **A plan changed after it was planned is not signed.** A plan's `contentHash` is not a signature: whoever can write a plan file can edit it and seal it again, and it still verifies. `tx sign` and `sdk.tx.sign` now refuse:
  - an amount that is not plain decimal sompi (`TX_PLAN_AMOUNT_INVALID`). The check of a plan's header against its outputs used to skip such a plan, so its first output could pay someone else while the header named the intended recipient;
  - change that does not go back to whoever pays (`TX_CHANGE_NOT_PAYER`): the signing account, or the address every input is spent from. `sdk.tx.sign` takes `expectedChangeAddress` for a change address the caller derives itself (an HD wallet's change chain);
  - on a node network, a plan this user did not make on this machine (`TX_PLAN_NOT_AUTHORED`). Every plan HardKAS makes is recorded by its `contentHash` under `HARDKAS_HOME/authored-plans` (or `HARDKAS_AUTHORED_PLANS_DIR`). A plan made on another machine, by someone else, by an earlier version, or edited after it was made is signed only with `--foreign-plan` (`allowForeignPlan: true`); the refusal lists every output, the change and the fee it would sign. The simulator is not affected.

  `tx sign` also prints every signed output, the change and the fee paid (its header still names the first payment only).

### Fixed
- **SilverScript on macOS and Linux arm64.** `hardkas toolchain install silverc` installs the official `silverc` v1.0.0 asset on macOS (Apple silicon and Intel) and on Linux arm64, checked against pinned SHA-256 digests like the Windows and Linux x64 ones. Before, those platforms had no compiler: every command that compiles SilverScript (`silver`, covenants, escrow, KCC-20) failed there with `SILVERC_PLATFORM_UNSUPPORTED`. CI now also runs these on macOS and Windows, not only on Linux: the install of the packed packages from their tarballs (running the CLI and the SDK from them), the silverc and SilverScript runner levels, the hermetic end-to-end suites of the CLI and the SDK examples. The suites that need a local node stay on Linux: GitHub's macOS and Windows runners cannot start the node's Docker images.

## [1.0.0] - 2026-11-24 - First stable release

### Changed
- **Fewer published packages (22 → 18):** `@hardkas/escrow` is part of `@hardkas/sdk` (`createEscrow`, `escrowResolution`, `ESCROW_SOURCE`… are exported by the SDK), `@hardkas/jobs` of `@hardkas/toolkit` (`JobRunner`, `JobStoreJson`…), `@hardkas/sessions` of `@hardkas/core`, and `@hardkas/node-orchestrator` of `@hardkas/node-runner`. The code is the same; import it from its new package. The four old packages get no new version; their earlier versions stay on npm.
- **`hardkas node` and `hardkas pskt` are hidden:** `node` is deprecated in favour of `hardkas localnet`; every `pskt` operation is unavailable in this build. Both still run when called.
- **The `full-stack-demo` template** no longer declares `@hardkas/jobs` (it never imported it).
- **Dependencies nobody imported are gone:** `@hardkas/cli` no longer declares `@hardkas/bridge-local` or `zod`, and `@hardkas/sdk` no longer declares `@hardkas/simulator`. The native PSKT addon's platform manifest is marked private, so it cannot be published by accident.

### Security
- **Mainnet, a permanent rule** (independent of the mainnet lockdown, which still refuses first): `tx send` never sends a mainnet transaction with `--yes` or from a non-interactive terminal (`MAINNET_CONFIRMATION_REQUIRED`). `@hardkas/core` exports it as `assertMainnetInteractiveConfirmation`, and the existing refusal of plaintext mainnet keys as `assertMainnetNoPlaintext` (`PLAINTEXT_MAINNET_FORBIDDEN`).

### Fixed
- **`scripts/bump-version.mjs` is safe for a final version (x.y.z).** A final version such as `1.0.0` is also the version of
  other things the repository cites (the pinned `silverc` v1.0.0, artifact and keystore formats, project templates,
  third-party packages). The script now rewrites only HardKAS's own references to it: workspace manifests, `@hardkas/*`
  specs, `hardkasVersion`, `HARDKAS_*VERSION`, and "HardKAS x.y.z" in prose. It lists every other occurrence it leaves,
  for review. A pre-release version (`-beta.N`, `-rc.N`) is still replaced everywhere it stands alone.
  - A version followed by a pre-release or build suffix (`1.0.0-alpha`, `release/<version>-notes`) is no longer
    rewritten as if it were the same version; the second case broke the docs sidebar.
  - The script no longer walks into other checkouts (`.worktrees/`, `.claude/worktrees/`), hidden tool folders or
    build output.
  - A dry run of 1.0.0 → 1.0.1 over the repository changes 1 file instead of 3,403.
- **The documentation** was checked line by line against the code: pages that said a shipped feature was missing or blocked, examples that did not compile or run as written, package READMEs (shown on npm) that described code that does not exist, and pages of the documentation site that showed an "Unknown capability" box.
- **`hardkas doctor` no longer waits forever on a Docker that does not answer.** Its `docker info`, and the read-only checks of the node runner and of `localnet` (`docker version`, `docker inspect`), now give up after 20 s (`DOCKER_PROBE_TIMEOUT_MS`, exported by `@hardkas/node-runner`). A Docker that did not answer is reported as unreachable (`DOCKER_UNREACHABLE`, or `DOCKER_UNAVAILABLE` from the runner), and the doctor says it did not answer. Operations such as `docker run` keep no limit.

## [0.13.0-rc.3] - 2026-11-15 - Release candidate

- Synchronize the coordinated package versions, runtime identity, scaffolds and current documentation to `0.13.0-rc.3` ([release notes](docs/release/0.13.0-rc.3-notes.md)).

Capabilities the SDK had and the CLI did not, and capabilities neither had. Every one is proven end to end on an isolated rusty-kaspad 2.1.0 node (simnet), refuses mainnet before any key is read or any connection is opened, and reaches a public testnet only behind the payments opt-in.

### Added
- **ZK spends through HardKAS's send:** `hardkas zk toccata spend` and `spendR0Groth16Lock` (SDK, also `sdk.experimental.zk.toccata.spend`) spend a RISC Zero Groth16 lock through `sdk.tx.send`: a plan, the signed transaction, the ZK fact and one submission per txId, recorded; node identity, synced node and the v1 preflight. `hardkas zk toccata observe <txId>` looks at a spend. Before, the SDK built the spend and nothing sent it: the v1 send check refused a P2SH input that is not a SilverScript contract, and the plan stated no storage mass. The check now accepts a ZK lock's unlock through an experimental hook, and still verifies itself that the redeem script hashes to the input's script.
- **`hardkas watch <address>`** (and `watchAddress` in the toolkit and the SDK): live UTXO changes of an address as JSON lines or text (added, removed, matured, resync after a reconnect, errors; covenant-bound outputs labelled).
- **The escrow lifecycle outside the dev server:** `sdk.escrow` and `hardkas escrow create|fund|status|prepare|sign|release|reconcile` for v2 escrows (`EscrowFull`, `EscrowSplit`), with the dev server's rules (fee floor and cap, one active escrow per address). Signers in other workspaces sign a release request file, checked against the escrow's own terms. A release is sent only once the node lists the funding unspent (`ESCROW_FUNDING_NOT_UNSPENT`). The dev server now calls the same module; its HTTP API is unchanged. `@hardkas/sdk` depends on `@hardkas/escrow`.
- **Covenants from the CLI:** `hardkas silver covenant start` (several covenant outputs, each in its own state) and `hardkas silver covenant advance` (1:N, N:M with leader and delegates, termination) on the SDK's v1 engine. `genesis` and `transition` are unchanged.
- **KCC-20 tokens:** `sdk.kcc20` and `hardkas kcc20 deploy|transfer|balance` (experimental): deploy a token, transfer it (the KCC-20 rules checked before any key is read; `transfer_delegator` inputs), and read a holder's balance, through the v1 engine. `kcc20OwnerKeyMatches` in `@hardkas/core`.
- **Recoverable HD wallets** (experimental): a BIP39 recovery phrase (12 or 24 English words, optional passphrase) and Kaspa's BIP32 derivation through the pinned kaspa-wasm, checked against the rusty-kaspa 2.1.0 and BIP39 vectors (`HdWalletManager` in `@hardkas/accounts`). They are kept in a new encrypted keystore, `hardkas.encryptedWalletKeystore.v1` (Argon2id and AES-256-GCM, the public header authenticated, the phrase only, the passphrase never stored; a watch-only variant from an account kpub). They spend: a gap-limit scan, one payment over the UTXOs of all the wallet's addresses with change to the next change address, each input signed with its own key, sent through `sdk.tx.send` (`HardkasHdWallets` in the SDK). CLI: `hardkas wallet hd create|import|import-watch-only|list|address|balance|send|reveal|change-password`.

- **The history of an address:** `hardkas history <address>`, `readAddressHistoryOnNode` (SDK) and `readAddressHistory` (`@hardkas/query`) read a bounded window of the node's selected chain (by default the last 1000 chain blocks, never before the pruning point) and list every accepted transaction that pays the address or spends from it, deduplicated, paged, with confirmations, merged with the workspace's own records; every result states what the window covered. `WalletToolkit.history()` works for a node wallet (with `historyPage()`). `artifact verify --address` and `tx status --address [--lookback]` find a transaction whose outputs were spent since.
- **Browser wallets sign, HardKAS checks** (experimental): `detectBrowserWallets`, `connectBrowserWallet` and `checkWalletSignedTransaction` (`@hardkas/sdk/client`, browser-safe) for KasWare, Kastle and Kaspire. HardKAS plans; the wallet signs exactly the inputs asked for (SIGHASH_ALL); HardKAS verifies that every one came back signed by the address's key and that nothing else changed; then it assembles and sends through its own send route (a wallet never broadcasts). The account and the network are checked before every request and an `accountsChanged` drops the session. Node side: `prepareWalletPayment`, `completeWalletPayment`, `verifyWalletSignedTransaction` (P2PK payments); `sdk.covenants.walletDraftRequest` and `fillDraftFromWallet` (a wallet signature fills its slot of a v1 engine draft; `finalizeDraft` assembles the unlock); v0 SilverScript spends signed by a wallet (`silverSpendUnsignedTransaction` in `@hardkas/accounts`, `finalizeSilverSpend` assembles the unlock); `verifyWalletMessage` for the three `signMessage` answer shapes. A dev server probe page, `/wallet-probe` (loopback only), lets you check a real wallet on simnet or Testnet-10; it sends only on an explicit click. The wallets' interfaces come from public field notes and are tested with faithful fakes: the real extensions are unverified until the probe is run ([browser wallets](docs/start/browser-wallets.md)).
- **Absolute lock times (CLTV):** `tx.plan({ lockTime: { daaScore } | { timestampMs } })` and `hardkas tx plan|send --lock-time-daa | --lock-time-ms` (with `--confirm-distant-lock-time` past about a day), SilverScript spends with a lock time (`buildSilverSweep`, `prepareSilverSpend`; `hardkas silver spend --lock-time-daa | --lock-time-ms`, transaction v0 and `--tx-version 1`, and the same options on `silver covenant transition|advance`; `sdk.covenants.planContractSpend({ lockTime })` and `planTransition({ lockTime })`) for contracts that require `tx.daa >= x` or `tx.time >= t`. HardKAS reads an entry's top-level `require(tx.daa >= x)` / `require(tx.time >= t)` and refuses, before planning, a lock of the other kind (`LOCK_TIME_KIND_MISMATCH`) or below an x it can read (`LOCK_TIME_BELOW_ENTRY_REQUIREMENT`); such spends used to be planned, signed and sent, and the node always refused them. The plan records the lock, the signer writes it with inputs at sequence 0 so it is enforced, and `tx send` refuses to broadcast before the node passes it (`LOCK_TIME_NOT_REACHED`): nothing is sent or recorded, and the same transaction is sent once the lock is reached. The node's rule (equal is not final) is proven both ways.
- **Spends from ECDSA addresses:** `accounts real generate|import --ecdsa` (the key scheme recorded with the account and authenticated in its keystore), payments signed with ECDSA (RFC 6979, low-S), mixed Schnorr and ECDSA inputs, and the payment preflight verifies ECDSA signatures. `@hardkas/core`: `signKaspaInputEcdsa`, `verifyKaspaInputSignatureEcdsa`, `kaspaEcdsaSignatureHash`, `ecdsaCompressedPublicKey` (kaspa-wasm 2.1.0 has no ECDSA input signer).
- **Several recipients in one transaction:** `sdk.tx.plan({ from, outputs: [{ to, amount }, …] })`, `hardkas tx plan --to <recipient>=<kas>` (repeatable) and `hardkas tx batch --one-transaction` pay several recipients with one transaction: one output per recipient in the order given, one change output, one fee, one submission. `tx.sign` and `tx.send` check every output against the plan (`SIGNED_PLAN_MISMATCH`). A batch with more than one payer is refused (`TX_BATCH_MULTIPLE_PAYERS`), and more recipients than fit in one standard transaction are refused before signing with how many fit (`TOO_MANY_OUTPUTS`: about 193 ordinary recipients; a simnet node accepted and mined a transaction to 193). A plan to one recipient is unchanged, byte for byte. Without the flag, `tx batch` still sends one transaction per payment.
- **SilverScript tests judged by a node:** `hardkas silver test --on-node` runs every case HardKAS can reproduce as the real transaction it describes (its own coin at the contract's P2SH, then the real v0 spend, or v1 through the SDK's engine, signed by the accounts the case names), sent through HardKAS's send machinery and judged by the node (`CONSENSUS_SIMNET` on simnet, with the txid). A case no real transaction reproduces is `NOT_REPRODUCIBLE`, with its reason, never a pass; a verdict against the expectation fails the run. New record `hardkas.silverNodeTest.v1`, verified by `artifact verify` (its summary and status must count its results). `planSilverNodeTests` in `@hardkas/core`. The runner mode is unchanged, and the runner stays UNVERIFIED: a local build cannot be tied to the commit CI builds from.

### Fixed
- **`tx batch` failed a later payment** (`PENDING_SPEND_ALL_EXCLUDED`, or insufficient funds) when the node accepted the batch's earlier payments between that payment's UTXO read and its next look; it now reads again and plans on their change. This was the intermittent `cli-lifecycle` failure on CI; the test was right.
- **An escrow release whose compute mass outweighs its storage mass** (one large output, such as 5 KAS to the seller) was refused by the send's economic check before anything was sent (`Mass mismatch`), and reported as an unknown outcome: its plan stated the draft's real mass, which the check does not recompute. The plan now states the figure the check recomputes; the fee is still priced on the real signed shape. Releases with small outputs were not affected.
- **`tx batch` on mainnet opened an encrypted payer's keystore** (it asked for and checked its password) before its plan step refused mainnet. The refusal (`MAINNET_BROADCAST_DISABLED`) now comes first, before the file is read.
- **The RPC ports in the documentation:** the simnet guide said the managed localnet uses 16110, 17110, 18110 and 18211 as well; it publishes 16210 (gRPC), 17210 (Borsh wRPC) and 18210 (JSON wRPC) on `127.0.0.1`, and 16110, 17110 and 18110 are the node's own defaults. The localnet examples in the troubleshooting and Hardhat guides used 16110 and 17110, and the `tx plan --url` help gave the simnet endpoint as devnet's default too (devnet's is `ws://127.0.0.1:18610`).

### Dependencies
- **zod 4.6.7** in `@hardkas/artifacts`, `@hardkas/core`, `@hardkas/escrow` and `@hardkas/cli` (was 3.25): GHSA-mrhx-c7xc-m3w5. The migration uses zod 4's own API (its `zod/v3` entry point is not fixed upstream). What HardKAS accepts and refuses is unchanged: 1,350 real artifacts gave the same verdict and the same parsed output under both versions, with no difference across 173,664 cross-schema parses; across 80,140 mutated documents the only differences are two tightenings no HardKAS writer can produce, now refused as `ARTIFACT_SCHEMA_INVALID`: a number field holding a non-finite value (JSON `1e999`) and an integer field above 2⁵³−1. A missing field still reads "Required"; other schema issue texts are zod 4's. The upstream fix protects only collections with a declared upper bound, and HardKAS's artifact arrays have none: a huge hostile file still costs work in proportion to its size.

### Security
- A signed lock time must equal the one its plan authorizes (`SIGNED_PLAN_MISMATCH`); a lock voided by a maximum sequence is refused (`LOCK_TIME_VOID_SEQUENCE`); a high-S or wrong-key ECDSA signature is refused by the preflight.
- Redaction and `security audit` also cover recovery-phrase and entropy fields and the Kaspa spellings of extended private keys; `maskSecrets` now masks a `passphrase` field.

### Changed
- **ZK spend plans** state the node's storage mass and mark their outputs as payments (they said 0 and "change").
- **`silver test` records say whose verdict each case has:** `verdictLevel: "SCRIPT_VM"` and the runner's trust on each result, and the level the run reached in its summary and last line.
- **`tx plan --to` given twice without amounts** is refused (`TX_PLAN_USAGE`); it used to keep the last one silently. Several recipients are given as `--to <recipient>=<kas>`.
- **A bare lock time** (`lockTime: 5`) is `LOCK_TIME_INVALID` (it was `LOCK_TIME_NOT_SUPPORTED`, which now remains for the simulator and consolidations). An ECDSA input under a Schnorr key or signer is `INPUT_KEY_SCHEME_MISMATCH` (it was `ECDSA_SPEND_NOT_SUPPORTED`, which now remains for the simulator, consolidations and v1 transactions).

## [0.13.0-rc.2] - 2026-11-14 - Release candidate

- Synchronize the coordinated package versions, runtime identity, scaffolds and current documentation to `0.13.0-rc.2`.
- Added: `hardkas localnet seed`, `localnet fund --treasury` and `localnet start --seed` (alpha): pay dev accounts an exact balance from a localnet treasury whose key is public by design and used on simnet only ([simnet node](docs/start/simnet-node.md#funding-dev-accounts-from-the-localnet-treasury-alpha)).
- Keep generated `@hardkas/*` dependencies pinned to the exact CLI version.
- Preserve the published `0.13.0-rc.1` notes and qualification evidence.

### Breaking
- **`tx sign --allow-mainnet-signing` removed** (owner decision 2026-11-11: HardKAS never signs on mainnet, so no flag may suggest it could). It had no effect since the mainnet lockdown; the CLI now rejects it as an unknown option. The `allowMainnetSigning` field of `runTxFlow`'s input (`@hardkas/cli/public`) is kept, deprecated and without effect, so existing callers still type-check.
- **`localnet fund` no longer reads every UTXO of the funded address** (LOCALNET-FUND-BOUNDED-READ-1). On a long-mined localnet the miner address holds one coinbase per block, and the full read timed out (`RPC_TIMEOUT getUtxosByAddresses`). The total now comes from `getBalancesByAddresses` and the immature part from a bounded walk back along the selected chain over the coinbase maturity window. JSON: `before.utxoCount`, `after.utxoCount` and `matureUtxoCount` are now `null` (rusty-kaspa 2.1.0 has no count RPC); a settle failure is `UTXO_SET_NOT_STABLE`.
- **`HARDKAS_KASPAD_IMAGE` must be pinned by digest everywhere a node is run from it** (`<repository>[:tag]@sha256:<64 hex>`), not only in `hardkas node start`: the node runner of `@hardkas/node-runner` (`localnet start`, `node restart`, the data-removal container of `node reset`, `sdk.node.start`) and `SimnetNodeHarness` of `@hardkas/testing` refuse a tag with `NODE_IMAGE_DIGEST_REQUIRED` before Docker is asked to run anything. An image given in code (`DockerKaspadRunner({ image })`) keeps its earlier rule. The rule is shared from `@hardkas/core` (`PINNED_IMAGE_REFERENCE`, `isPinnedImageReference`, `NODE_IMAGE_DIGEST_REQUIRED`).

### Security
- **An unplanned send is never allowed on mainnet** (`MAINNET_UNPLANNED_SEND_REFUSED`, `assertUnplannedSendNotOnMainnet` in `@hardkas/core`). `sdk.tx.send(signed, { allowUnplannedSignedTransaction: true })` (CLI `tx send --allow-unplanned`) involving mainnet in any identity is refused before any connection. The rule is permanent: it does not read the lockdown constant, so lifting the mainnet lockdown would not lift it. While the lockdown holds, `MAINNET_BROADCAST_DISABLED` still comes first ([errors](docs/reference/errors.md#mainnet_unplanned_send_refused)).

### Fixed
- **`tx wait --address` when the output at that address was spent since** (TX-WAIT-ADDRESS-SPENT-1). The wait found the acceptance (CONFIRMED) but then waited out its whole `--timeout` and ended `TX_WAIT_UTXO_VIEW_STALE`, because a spent output is never listed again. The UTXO view now also counts as reflecting the transaction when the node lists, at one of the `--address` addresses, an output of another transaction accepted at or after this one's accepting chain block (the index applies chain blocks in order), reported as `utxoView.indexPastAcceptance`. With nothing like that listed, the stale message now names both causes (an index that trails, or outputs spent to elsewhere) and the accepting block's DAA score.
- **A v1 spend sent before its relative time lock is met is refused before the broadcast** (ESCROW-REFUND-RETRY-1, `SEQUENCE_LOCK_NOT_YET_MET`, in the v1 send preflight). Before, the node rejected it (`SEQUENCE_LOCK_REJECTED`), that rejection became the transaction's one recorded submission, and the identical valid spend (the same txId: a v1 id covers neither signatures nor time) could never be sent later (`TX_ALREADY_SUBMITTED`); an escrow refund had to be re-planned with a different fee. Now nothing is sent or recorded, and the message names the DAA score from which it can be sent. A `TX_ALREADY_SUBMITTED` over an older time-lock rejection says how to send it now (re-plan for a new txId).
- **`replay verify` of a real-node send says what it is** (REPLAY-REAL-NODE-1). A TxSubmission's lineage, or a plan made for a node, was `REPLAY_MISSING_DEPENDENCY` "Lineage is missing a TxReceipt artifact". It is now `REPLAY_MODE_UNSUPPORTED`: replay replays simulator runs only, the submission (or plan) is named, nothing runs, and `hardkas verify` / `hardkas tx status` are pointed to.
- **`security audit` no longer reads a Kaspa node's data directory** (SECURITY-AUDIT-NODE-DATA-1). A directory named `.rusty-kaspa` under the workspace (the managed node's databases and logs) is skipped and named (`skippedNodeData` in JSON, a "Not searched" line in text); a 7.9 GB chain made the audit time out after 180 s.

### ZK (experimental)
- **H7: the receipt's verifier parameters are checked.** A RISC Zero Groth16 receipt names the verifier it was made for; HardKAS read that digest and compared nothing. It is now pinned (`R0_GROTH16_VERIFIER_PARAMETERS_DIGEST` = `73c457ba…eedc`, computed by risc0-zkvm's own `Groth16ReceiptVerifierParameters::default().digest()`, identical in 3.0.4 and 3.0.5), and `verify-receipt` / `verifyR0Groth16ReceiptLocal` and `build-scripts` / `buildR0Groth16Scripts` refuse another value (`ZK_RECEIPT_VERIFIER_PARAMETERS_MISMATCH`) before a lock is built.
- **H4: a second, independent receipt.** `fixtures/toccata-v2/zk/r0-groth16-hardkas` is a RISC Zero Groth16 receipt HardKAS made itself (its own guest program, risc0 3.0.5 crates with risc0-groth16 3.0.4 and recursion 4.0.4, the versions rusty-kaspa 2.1.0 pins), so the ZK checks no longer rest on the one public vector. The hermetic suite and the node suite (`zk-output-bound-l1.simnet.test.ts`, now run for both receipts) use it.
- **First ZK spends on Testnet-10** (test funds, the 0.13.0-rc.2 candidate tarballs, that receipt): two proof-and-output-bound locks funded and spent to their bound payout; the node rejected the payout one sompi short, another payee, a flipped proof byte, a valid proof of another program and the proof with another journal hash. HardKAS still has no command that broadcasts a ZK spend (the SDK builds it; the run submitted it through the RPC client), and claims no on-chain ZK verification of its own.
- **H6 documented:** Groth16 proofs are malleable ((A, B, C) → (r⁻¹·A, r·B, C) is valid too), so a ZK fact's `proofSha256` records bytes and is never an identity of a proof or a spend.

### Audit remediation (2026-11-13)

An internal review of the candidate (five areas: security, transaction lifecycle and evidence, ZK and covenants, docs against code, release) found no blocker in the code and 54 findings. This section lists what changed.

#### Breaking
- **`hardkas escrow rescue-v1 prepare` takes the escrow's seven constructor arguments**, all required (`--buyer-pk`, `--seller-pk`, `--arbiter-pk`, `--buyer-destination`, `--seller-destination`, `--refund-amount`, `--release-amount`). It compares the lock they compile with `--address` and with the listed UTXO before anything else (`RESCUE_ESCROW_ARGS_INVALID`, `RESCUE_LOCK_MISMATCH`). Before, it compiled placeholder keys and halved amounts, and could not rebuild a real v1 escrow.
- **`@hardkas/escrow`: a configuration without `version` is v2**, and a v2 full escrow without `principal` refuses different refund and release amounts (`ESCROW_CONFIG_INVALID`). `principal`, when given, is the principal, as before. `createEscrow` and `escrowResolution` used to read such a config differently, so the arbiter could never release to the seller. A legacy escrow says `version: "v1"`. `escrowTermsOf` is new.
- **`pskt sign` / `pskt.signSession` sign only for the signer's own network** (see Security).
- **`WalletToolkit.planSend()` and `sendSimulated()` throw `WALLET_TOOLKIT_METHOD_UNSUPPORTED`.** They returned placeholder data (an invented transaction id) and never planned or sent anything. `IndexerToolkit.ingestArtifact()` requires an artifact with a verified content hash (`INDEXER_ARTIFACT_IDENTITY_INVALID`) and takes an optional `{ filePath, tags }`.

#### Security
- **PSKT signing no longer trusts the session file's network.** A Kaspa signature does not commit to a network, so the session's `networkId` is only what its author wrote. `pskt sign` (`--network`, else the workspace's network) and `pskt.signSession` (new optional third argument `context`, and `pskt.assertSessionSignable`) refuse in this order:
  - a mainnet session or signer;
  - a missing signer network (`PSKT_SIGNER_NETWORK_REQUIRED`);
  - another network than the session's (`PSKT_NETWORK_MISMATCH`);
  - any input the signer's node does not list as unspent, failing closed when no node is configured (`PSKT_INPUTS_UNVERIFIED`, `PSKT_INPUT_NOT_ON_NETWORK`).

  All of this happens before the key file is read.
- **Endpoint credentials** (`user:pass@`, `?api_key=`) no longer appear in the errors and logs of `WalletToolkit.watch()`, `plugin-rpc-backend` and `sync-daemon`.
- **`WalletToolkit.watch()` identifies its node again on every reconnection**, and stops if it names mainnet or another network (`WALLET_WATCH_NODE_NETWORK_CHANGED`). `@hardkas/tx-builder` gains the `beforeResnapshot` hook this needs.
- **`hardkas rpc doctor` no longer reports an EVM mainnet** (chain id 1, 38833), or an endpoint the config declares as mainnet, as ready.
- **The "no plaintext key on mainnet" refusals** cover every mainnet spelling and config alias, not only the literal `mainnet`.
- **The dev server accepts `?token=` on GET/HEAD only**, and compares the token in constant time.
- **Release tarballs carry committed files only.** `check-release-tarballs.mjs --pack` refuses a packed file outside `dist/` that git does not track (`UNTRACKED_FILE`), and scans `.jsonl`, `.log` and `.csv` entries for private paths and tokens. A git-ignored event log with a local user path sat in the CLI's `templates/` of a working tree and would have been packed; it was moved out of the tree.

#### Changed
- **Evidence does not expire.** `hardkas artifact verify` reported an intact artifact older than 30 days as `INTEGRITY_FAILED` (exit 1). Age is now a warning that names it. The 30-day rule applies only before execution: signing a plan, and sending or simulating a signed transaction, refuse an artifact that old (`STALE_ARTIFACT_REFUSED`). Receipts, submissions and observations are never refused for their age.
- **v1 engine fees by omission are capped.** `sdk.covenants.planContractSpend` without `sweepTo`, and `planTransition` without a funder or a `"rest"` continuation, paid whatever the outputs left as fee, with no limit. A 100 KAS contract output spent with one 1 KAS payment paid 99 KAS to the miner. Without an explicit `maxFeeSompi` the fee is now limited to the larger of 0.1 KAS and the node's floor (`V1_REMAINDER_FEE_ABOVE_LIMIT`); `hardkas silver engine plan` gets the same protection.
- `hardkas deploy init` refuses to overwrite existing profile files unless `--force` (`DEPLOY_INIT_FILE_EXISTS`), and writes the pinned reference node image instead of `kaspanet/kaspad:latest`.
- `scripts/bump-version.mjs <old> <new> [--dry-run]` takes both versions and never rewrites `CHANGELOG.md`, `docs/release/`, `docs/community/` or `docs/internal/`.
- The `apps/merchant-backend` example binds 127.0.0.1 and requires `DATABASE_URL` (no default password).

#### Fixed
- **`hardkas localnet seed`, `localnet fund --treasury` and `localnet start --seed`** (added in this candidate, alpha):
  - They can no longer hang: the settle wait after mining is bounded (`LOCALNET_DAG_SETTLE_TIMEOUT`), and the miner's stop is verified. Plain `localnet fund` is bounded the same way; when it fails it keeps its own error and restarts the liveness miner unless `--stop-miner`.
  - A run that fails midway restarts the liveness miner (unless `--stop-miner`), and its error lists the transactions already broadcast and the accounts already funded.
  - A broadcast without an answer is an unknown outcome. It is recorded in `HARDKAS_HOME/localnet/treasury-pending.json` (one journal per machine, like the localnet), and the next run, from any workspace, sends that same transaction again. It never pays twice, and it pays the rest of a split payment.
  - `--timeout` and amounts are validated (exit 2).
  - The treasury broadcasts to the node whose identity was checked.
  - A large amount is split over several transactions.
- `TX_ALREADY_SUBMITTED` for a transaction the node no longer holds names the way out: check `tx status`, then re-plan with a different fee or amount for a new txId. HardKAS never re-sends it.
- `tx send --from/--to/--amount` honours `--target`, and its JSON `meta.network` and `Network:` row name the network it really ran on (they said `simulated` for a real send).
- `tx wait --timeout` / `--interval` refuse values that are not numbers, are negative or are infinite (`TX_WAIT_USAGE`, exit 2), and accept `500ms`, `60s` and `2m`. `60s` used to make the wait endless.
- `hardkas rpc doctor` exits 1 when any endpoint is not ready (`RPC_DOCTOR_NOT_READY`).
- `hardkas doctor` no longer fails on a missing pnpm, or on an unreachable Docker when the workspace's default target is the simulator.
- `hardkas verify` reports a v0 plan whose stated fee differs from inputs − outputs − change.
- `sdk.replay.verify` no longer says lineage `valid`, determinism `verified` or contamination `clean` for a replay it declined (`REPLAY_MODE_UNSUPPORTED`); those fields are `not-run`.
- The `tx wait --address` UTXO-view row states only what is proven: the node's index is at or past the accepting block.
- A v1 send with an enabled relative time lock whose DAA score cannot be read is refused before the broadcast (`SEQUENCE_LOCK_UNVERIFIABLE`).
- `accounts real import` refuses an `--address` that is not the key's own (`ACCOUNT_ADDRESS_KEY_MISMATCH`).
- Dev-server: the session routes that do nothing answer 501 (`SESSION_OPERATION_UNSUPPORTED`), and `POST /api/simnet/mine` bounds `blocks` (1–100) and reports the DAA score before and after.
- `IndexerToolkit.watch()` without a backend that lists UTXOs starts no polling timer (it kept the process alive, watching nothing) and warns once (`HARDKAS_INDEXER_WATCH_INACTIVE`).
- `hardkas torture` passes the CLI's own entry to its cases, so its local bucket runs under pnpm's isolated layout (`CLI_ENTRY_NOT_FOUND` otherwise).
- npm metadata of `@hardkas/jobs`, `@hardkas/observability`, `@hardkas/toolkit` and `@hardkas/escrow`.

#### ZK (experimental)
- **HardKAS's own receipt is now a public test program.**
  - `PUBLIC_R0_TEST_VECTORS` is keyed on the image id and lists both receipts.
  - A proof-only lock of a public program gets no public-network address.
  - A proof-and-output-bound lock of one is built, with `ZK_PUBLIC_PROGRAM_PAYOUT_TRIGGERABLE`: its funds can only reach the bound outputs, but anyone can trigger that payout. Before, the official vector's output-bound lock was refused and HardKAS's own proof-only lock was built.
- `verifyR0Groth16Scripts` refuses a canonical output-bound lock that can never be spent (`ZK_BOUND_LOCK_UNSPENDABLE`).
- `buildR0Groth16Transaction` derives `consensusEnforced` from the redeem script, not from the scripts object's label (`ZK_BINDING_LABEL_NOT_ENFORCED`).
- A receipt whose claim cannot be cross-checked (unpruned) gets no public-network address (`ZK_RECEIPT_CLAIM_UNCHECKED_PUBLIC_NETWORK_REFUSED`).
- Known limit, now in the lock's warning: the output-bound script does not constrain the outputs' covenant binding. A real node accepts a payout output declared as a covenant genesis, which HardKAS payments then skip.

#### Release, CI and docs
- `--pack` packs a committed tree only. It refuses:
  - a release build stamped dirty (`RELEASE_BUILD_DIRTY`) or made at another commit (`RELEASE_BUILD_WRONG_COMMIT`);
  - a tree with uncommitted changes (`RELEASE_TREE_DIRTY`);
  - a folder outside git (`RELEASE_GIT_UNAVAILABLE`);
  - a `--dir` holding anything but tarballs (`PACK_DIR_INVALID`), which it used to empty.

  The report gives each tarball's sha512 `integrity` and whether the run is `publishable`. `--allow-dirty` is for local proofs only. CI's consumer smoke now installs exactly the audited tarballs (`packaging:smoke --tarballs`).
- New CI job `static-checks`: `pnpm lint`, the dev-server and query-store security checks, and the SilverScript no-shell-exec scan. That scan now covers the files that really start silverc and the runner, and fails on a missing path.
- The forbidden-claims check also scans `README.md`, `CHANGELOG.md`, `site/` and `apps/docs/`, and catches certification wording. "Certified" headings now read "verified by the release checks": nobody certified HardKAS.
- The ISO 25010 self-assessment folder (`compliance/`) was removed from the public tree: it held facts that were false at this commit, and local paths.
- Docs:
  - the README quickstart works as written;
  - the two covenant guides that taught `planDeploy` / `planSpend` (which always throw) and a script-executing simulator were rewritten;
  - the error reference gained the codes above and the common first-hour ones;
  - the landing page's stale rows were corrected.
- New tests for `@hardkas/observability`, which had none.

#### Dependencies
- `@hono/node-server` raised to `^1.19.19` (GHSA-jpvv-r467-5p4w). The other advisory on 1.x (GHSA-rmxm-3fg6-px4f, `serveStatic`) is fixed only in 2.x; HardKAS does not use `serveStatic`.
- `zod` stays on 3.x in this candidate. GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized collections) is fixed only in zod ≥ 4.6.6. In HardKAS it is reachable only by validating a hostile local file, which can stall that one process. Moving to zod 4 changes the module that decides which evidence is accepted, so it is planned for the next candidate with a full re-validation.

### Node-rule review (2026-11-14)

HardKAS was compared with public field notes on rusty-kaspa 2.1.0, Toccata, SilverScript, PSKT and wallets. Every node rule changed here was first checked against an isolated rusty-kaspad 2.1.0 node on simnet, both ways (accepted at the limit, refused one step past it). The rules: the minimum relay fee is 100 sompi per gram of compute mass (or normalized transient mass, when larger), never of storage mass; storage mass is limited to 500,000 g, not 100,000; this holds for transaction versions 0 and 1.

#### Fixed
- **`silver deploy` and `silver covenant genesis` refuse a contract above 15 signature operations** (`SILVER_SIG_OPS_ABOVE_STANDARD`, exit 2), before any key is read or anything is funded. A node's mempool counts them over the whole redeem script, helpers inlined, and refuses every spend of such a P2SH output, for transaction versions 0 and 1 (checked on the node at 15, 16 and 17). Before, the contract was funded and its first spend refused.
- **ZK output-bound locks with a small bound output** (`zk toccata build-scripts`, `buildR0Groth16Scripts`): a lock whose funded spend would have a storage mass above 500,000 g (a payout or change of about 0.01 KAS) was reported as ready to fund, and could then never be spent. It is now refused with `ZK_BOUND_OUTPUT_STORAGE_MASS_ABOVE_LIMIT`, naming the smallest amounts that fit, and nothing is returned to fund. `verifyR0Groth16Scripts` refuses such a lock too. A warning, `ZK_BOUND_LOCK_OVERFUNDING_UNSPENDABLE`, says when a UTXO larger than asked would pass the limit.
- **ZK spends price their fee as the node does** (`buildR0Groth16Transaction`): the floor no longer counts storage mass, and the storage limit is 500,000 g (`ZK_TX_EXCEEDS_BLOCK_STORAGE_MASS_LIMIT`). Spends of 0.02–0.17 KAS bound outputs, which the node accepts, are no longer refused by HardKAS's own builder. New result fields: `nodeComputeMass`, `minimumRelayFeeSompi`, `storageMass`, `spendStorageMass`, `minimumBoundAmountsSompi`.
- **SilverScript v0 spends and fundings, and covenant genesis and transitions,** are priced at the node's minimum relay fee and bounded by its limits. Small contract outputs were refused, or charged the SDK's storage-inclusive figure (up to 60 times the minimum). New in `@hardkas/tx-builder`: `measureBuiltTransactionNodeMass`, `priorityFeeRate`.
- **Dev-server escrow:** an `EscrowFull` below about 1.5 KAS can now be released through its 50/50 mutual release. A fee budget below the node's minimum for one of the escrow's branches is refused before funding (`ESCROW_FEE_BUDGET_BELOW_MINIMUM`), instead of leaving a funded escrow that cannot be released. `ESCROW_FEE_BELOW_MINIMUM` names the node's minimum, not a fixed 10,000 sompi.
- **`silver spend --to`, spend drafts and `escrow rescue-v1 prepare --to` refuse an address of another network** (`NETWORK_ADDRESS_MISMATCH`).
- **A SilverScript funding whose change is too small** says so (`CHANGE_BELOW_STANDARD_OUTPUT`, or `OUTPUT_BELOW_STANDARD_AMOUNT`) instead of `TX_MASS_ABOVE_STANDARD_LIMIT`.
- **`@hardkas/toolkit` `PaymentToolkit`:** invoice amounts are kept exactly in sompi (`amountSompi`; 0.5 KAS was stored as 0). `check()` asks the node given in the new `options.rpc` and counts plain KAS only, one coin for one invoice; without a node it throws `PAYMENT_CHECK_NO_NODE` instead of returning the stored flag.
- **`@hardkas/query` `checkPaymentStatus`** no longer counts covenant-bound coins, lists every paying transaction (`txIds`, `outpoints`), and derives depth from `blockDaaScore` and the caller's `virtualDaaScore` (`depthKnown`, `confirmationSource`). A paid invoice no longer stays "mempool" for ever behind a node.
- **The payment-service and merchant-checkout templates** record the amount found (an overpayment included), not the invoice amount.
- **`WalletToolkit.watch()` bounds its node calls** (`WALLET_WATCH_NODE_TIMEOUT`), and `createUtxoContext` bounds each re-snapshot call after a reconnect (`resnapshotTimeoutMs`, `KASPA_WALLET_ADAPTER_RESNAPSHOT_TIMEOUT`). A node that kept the socket open and stopped answering blocked every later reconnect, and `unwatch()` never returned.
- **`WalletToolkit.history()`** on a wallet that reads through a node only throws `WALLET_HISTORY_UNSUPPORTED` instead of an empty history. With a query provider it returns the provider's items (it returned the provider's whole result object), and a failing provider throws `WALLET_QUERY_PROVIDER_UNAVAILABLE`.
- `escrow rescue-v1 prepare` and `accounts balance` show KAS exactly (they rounded above 2⁵³ sompi).
- **A re-send refused over a script time-lock failure** (`TX_ALREADY_SUBMITTED` over `SCRIPT_LOCK_UNSATISFIED`) says to build the spend again with the sequence the lock needs; it no longer suggests waiting.

#### Changed
- **`silver audit`:** a path guarded only by a hash or a time lock, with no signature, is HIGH (MEDIUM when its outputs are pinned); it was LOW, and a time lock was not detected at all. A revealed secret can be copied from the mempool by anyone. New rules: `COV-INPUT-001` (no single-input rule), `COV-SIGOPS-001` (more than 15 signature operations), `COV-LOCKTIME-001` (lock time read without CheckLockTimeVerify).
- **Node rejection classes:** `SCRIPT_LOCK_UNSATISFIED` (a script time-lock check failed; the hint names `--sequence`) and `STORAGE_MASS_ABOVE_LIMIT` are new. A script time-lock failure is no longer `LOCK_TIME_REJECTED`.
- **`escrow rescue-v1`:** the fee limit is 2,500,000 sompi (was 500,000). The default fee of 400,000 is raised to the node's minimum when that is higher, and a `--fee` below the minimum is refused with it (`FEE_BELOW_NETWORK_MINIMUM`).
- **The receipt of an invoice marked paid by `PaymentToolkit.simulatePay()`** says `schema: "hardkas.synthetic.paymentReceipt.v1"`, `synthetic: true` and `settlement: "simulated"`, with no transaction. It used to look like a real receipt. A receipt of an invoice checked on a node keeps `paymentReceipt.v1` and names its transactions.

#### Security
- **`pskt sign` / `pskt.signSession` read back what the signer returned** before recording it: an input asked for without the signer's signature (`PSKT_SIGNATURE_MISSING`), a transaction that is not the one sent (`PSKT_SIGNED_TRANSACTION_CHANGED`), or a payload that cannot be read (`PSKT_SIGNED_PAYLOAD_UNREADABLE`) is refused and nothing is recorded. The native extract refuses a transaction with an empty signature script (`PSKT_EXTRACTED_INPUT_UNSIGNED`).
- **`WalletToolkit.watch()` builds its client through `@hardkas/kaspa-rpc`'s guarded factory,** so closing a connection after a timed-out handshake cannot end the process on Windows.

#### Added
- `accounts balance` reports `spendableSompi`, `covenantBoundSompi` and `covenantUtxoCount` (JSON), and prints the covenant-bound and spendable amounts when there are covenant-bound coins: they are part of the node's balance, but no payment spends them.
- `silver deploy` warns when the contract's P2SH address already holds outputs (count and amount), before funding.
- `silver spend` warns when the redeem script counts more signature operations than the spend declares, and `--sig-op-count` was not given.
- `countScriptSigOps` (`@hardkas/tx-builder`) and `MAX_STANDARD_P2SH_SIG_OPS` (`@hardkas/core`).
- Optional signed webhooks in the payment-service template: with `WEBHOOK_SECRET` set, each delivery carries an HMAC-SHA256 signature and a timestamp, and `verifyWebhookSignature` shows the receiving side's check.

#### Documented
- The escrow contracts are unchanged, because a changed byte changes every escrow address. What their scripts do not enforce (fixed amounts instead of the coin's value, no single-input rule, no recovery branch) and what the tool does about it are in [limitations](docs/status/limitations.md#the-escrow-contracts-what-the-script-itself-does-not-enforce).
- `silver spend` takes the input's sequence and the declared signature operations from the caller; the SilverScript runner's scenario transaction declares 100 signature operations and is version 1, so a runner pass says nothing about either.
- `KaspaWrpcClient.onNotification` stops receiving events when its connection is replaced without a new `connect()`. No HardKAS command uses it.

## [0.13.0-rc.1] - 2026-11-02 - Covenant engine v1, L2 extension, experimental simulator

Published on npm on 2026-11-10 (22 packages): `latest` and `next` both point to `0.13.0-rc.1`. The
release publishes 22 packages, listed with the reason for each in
[docs/status/versioning.md](docs/status/versioning.md#published-packages); `@hardkas/ext-l2` (never published),
`@hardkas/pskt-native` (on hold), `@hardkas/l2` (until its API is reviewed) and the 8 packages no published package
depends on (`@hardkas/client`, `@hardkas/react`, `@hardkas/wallet-adapter`, `@hardkas/simulator-adapters`,
`@hardkas/plugin-local-indexer`, `@hardkas/plugin-rpc-backend`, `@hardkas/sync-daemon`, `@hardkas/storage-postgres`)
are `private` (L1-CORE-1 B5, INT9 and the pre-release round, below). A project that `hardkas init` scaffolds pins
`@hardkas/*` to this exact version, so it installs from the registry only once all packages are published. Upgrade
notes: [docs/migrations/0.12-to-0.13.md](docs/migrations/0.12-to-0.13.md).

### Breaking
- **Artifact hash version 5.** New artifacts are written with `hashVersion: 5` (`CURRENT_HASH_VERSION`). Artifacts of hash version 4 or lower are still read, but with the `LEGACY` authentication scope. A decision path such as a replay verdict refuses that scope, so re-issue those artifacts with `hardkas artifact migrate <path> --to 5`.
- **Node.js 24.22.1 exactly.** The packages that declare `engines` (root, `@hardkas/cli`, `@hardkas/core`, `@hardkas/testing`, `@hardkas/pskt-native`) require `24.22.1`. `hardkas doctor` passes on 24.22.1, warns on another 24.x and fails on other major lines. Earlier documents said "22.5 or newer" or "18": both were wrong.
- **Dashboard retired.** `apps/dashboard`, its Express server (port 3333), the `runDashboard` export of `@hardkas/cli/public` and the `express` dependency of `@hardkas/cli` are gone. Local development runs headless on `@hardkas/dev-server` (REST, SSE, file watcher, SQLite query store). The CLI no longer registers the `dev-server` command group.
- **`@hardkas/testing` covenant matchers require node evidence by default** (SC-04, in the repair below). `toPassCovenantTransition()` now defaults to `minEvidence: "CONSENSUS_SIMNET"`. `toPreserveCovenantId()` and `toProduceSuccessor()` fail as "NOT VERIFIED" below that level. Pass `{ minEvidence: "SCRIPT_VM" }` to keep the old acceptance on purpose.
- **`hardkas doctor` exits 1 when a check fails** (3-nov L-02, in the integration below). Warnings and skips keep exit 0, and the report is unchanged. A script that ran `doctor` only for its report and ignored failed checks now stops there.
- **`@hardkas/sdk` no longer installs `snarkjs`** (L1-CORE-1 B5, below). snarkjs (GPL-3.0) is an optional peer dependency. Until it is installed next to the SDK, a Groth16 pairing check (`verifyGroth16Math`, `verifyZkProofMath`, `verifyR0Groth16ReceiptLocal`, `hardkas zk proof verify-math`, `hardkas zk toccata verify-receipt`) returns the error status with the issue `ZK_ENGINE_UNAVAILABLE`. Migration: `npm install snarkjs@0.7.6` in the project that uses the SDK or the CLI.
- **Mainnet total lockdown: no connection to mainnet, reads included** (owner decision 2026-11-09; it revokes the read exception of SDK-MAINNET-BROADCAST-GUARD-1, "reading and planning on mainnet stay allowed", and closes the known open item that left it pending). One common layer refuses it before any connection: `assertMainnetConnectionsDisabled` / `MAINNET_CONNECTIONS_ENABLED = false` in `@hardkas/core`, the endpoint authority (`resolveNodeEndpoint` of `@hardkas/config`: a mainnet network — the name asked for or the network its entry declares, `mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet`, any case — gets no endpoint, before `--url` or `rpcUrl` is read) and the RPC transport (`@hardkas/kaspa-rpc`: a client used as mainnet never connects; every connection, with or without an expected network, asks the node its network once before anything else and is closed when it answers mainnet, and never reconnects). The new typed code is `MAINNET_CONNECTION_DISABLED`; signing and broadcasting keep `MAINNET_SIGNING_DISABLED` / `MAINNET_BROADCAST_DISABLED` (raised first by their own guards). What changes: `rpc *`, `accounts balance`, `tx plan`, `tx wait`, `tx status` (no look taken), `doctor` (its skip code is now `MAINNET_CONNECTION_DISABLED`, was `MAINNET_NOT_CONTACTED`), `rpc compare`, `localnet fork`, `run`, `kaspa wallet send --dry-run`, Silver (the node of `--network mainnet` and its aliases is `MAINNET_CONNECTION_DISABLED`, was `MAINNET_TRANSACTIONS_DISABLED`; `SILVERSCRIPT_MAINNET_NOT_ENABLED` now covers every mainnet spelling) and, in the SDK, a mainnet instance opens offline (`rpc`, `tx.plan`, observations and waits, `accounts.getBalance`, `fees.estimate`, `observe.address`, `wallet.open`, `node.fundDevWallets`); `WalletToolkit.watch`, `verifyEndpointIdentity`, `readNodeSet`, the dev-server health check and the capabilities' Igra probe never contact mainnet either. A node that answers mainnet where another network was expected is now `MAINNET_CONNECTION_DISABLED` instead of `NODE_NETWORK_MISMATCH`. L2: `allowMainnet: true` / `--allow-mainnet` no longer authorize Igra mainnet writes (`L2_MAINNET_WRITE_BLOCKED`), and an L2 client bound to a mainnet chain, or whose node answers one, is refused `MAINNET_CONNECTION_DISABLED`. No option, flag, environment variable or configuration lifts any of it. Offline operations remain (`artifact verify` of a mainnet record checks integrity, network level `NOT_CHECKED` / `MAINNET_NETWORK_CHECK_BLOCKED`). The one unavoidable limit: an endpoint declared as another network (or a raw `--url`) is known to be mainnet only from its node's identity answer, after which nothing else is asked ([limitations](docs/status/limitations.md), [errors](docs/reference/errors.md#mainnet_connection_disabled)).
- **`tx send` of an already-submitted transaction** (L1-CORE-1 B2, below) answers `outcome: "already-submitted"` with `code: "ALREADY_SUBMITTED"` and sends nothing. It used to say `outcome: "submitted"` with `alreadySubmitted: true`. With `--preflight`, a spent input is `INPUTS_SPENT_UNATTRIBUTED` (it was `INPUT_NOT_UNSPENT`). Without a local record, a payment the node already holds is not sent again either (INT9, below).

### Changed
- Updated the coordinated package versions, runtime identity, scaffolds and current release documentation to `0.13.0-rc.1`.
- Kept scaffolded `@hardkas/*` dependencies pinned to the CLI's exact release version.
- Scoped abbreviated RC comparisons to their release line so historical `0.12.0` references remain valid after the minor-version bump.

### Added
- **Covenant engine v1 (Toccata, transaction v1).** `hardkas silver engine plan|sign`, `hardkas silver covenant genesis|transition|inspect`, and the SDK's `hardkas.covenants` (`planGenesis`, `planTransition`, `planContractDeploy`, `planContractSpend`, `history`, `lineage`, `inspect`, `getState`) plan, check (F1.4), sign with kaspa-wasm and send through the payment preflight. A real rusty-kaspad v2.1.0 node has accepted 1:1 auth-bound transitions, and on simnet also 1:N, N:M and terminating ones (INT9, below). There is no TN10 evidence for the topologies other than 1:1.
- **Transaction version policy.** Payments, batches and consolidations stay transaction v0 by default. v1 is used for covenants or when asked for explicitly (`--tx-version 1`), never as a silent migration.
- **L2 extension (`@hardkas/ext-l2`, experimental).** `hardkas extension install l2` adds the L2 commands, the Igra profiles (`igra-galleon` chain id 38836, `igra-mainnet` 38833; `igra-caravel` deprecated) and managed Foundry (Anvil) and solc toolchains. Like the core toolchains, these are pinned and verified file by file. L2 mainnet writes are refused whatever `allowMainnet` / `--allow-mainnet` say, and Kaspa L1 mainnet is locked down with no flag (see Breaking, "Mainnet total lockdown"). The package is not published in this release (`private`, L1-CORE-1 B5), so `extension install l2` cannot fetch it from a registry yet.
- **`@hardkas/simulator` (experimental) and the `kaspa-simulator` bin.** An in-memory UTXO/DAG simulator with a script VM and a wRPC server. It is an approximate model with known divergences from rusty-kaspa v2.1.0, so its verdicts on timelocks, covenants or mass are not consensus evidence ([limitations](docs/status/limitations.md#the-simulator-is-an-approximate-model)). It identifies itself as `2.1.0-kaspa-simulator`, never as a canonical node.
- **Pinned node.** The local node is `kaspanet/rusty-kaspad:v2.1.0` pinned by digest (`KASPAD_REFERENCE_IMAGE`). The managed toolchains are kaspa-wasm 2.1.0 and silverc 1.0.0.
- **ZK output-bound locks (experimental).** `buildR0Groth16Scripts({ bindingPolicy })` and `hardkas zk toccata build-scripts --mode proof-and-output-bound --payout-address … --payout-amount … [--change-address … --change-amount …] [--max-fee …]` build a lock whose authorization model is `IMAGE_ID_AND_OUTPUTS`: after the Groth16 verifier the redeem script checks the output count and the payout/change script public key and amount by introspection, exactly one input, and an input of at most the bound outputs plus `maxFeeSompi`. Results carry `requiredFundingSompi` and `maxInputSompi`. The default stays `proof-only` (`IMAGE_ID_ONLY`). `hardkas zk toccata verify-scripts` reports which of these rules a script pair enforces. `createZkOutputBindingJournal` writes the `HKZ1` journal layout, an off-chain convention that no lock checks. A real rusty-kaspad v2.1.0 accepts the SDK's bound spend and rejects wrong outputs, two inputs and an oversized input (`zk-output-bound-l1.simnet`); nothing is signed or broadcast by HardKAS. The corrections to the first version are in the integration below.

### Fixed
- Exact integers in on-chain JSON: constructor arguments and covenant state no longer go through a JS number (ISSUE-ONCHAIN-JSON-PRECISION-1).
- `hardkas run` resolves `tsx` from the CLI's own dependencies and runs without a shell (no `npx`, paths with spaces work).

### Fixed in the 2026-11-06 repair (audit HK-xx / counter-audit CA-xx)
- **Simulator identity (HK-01, HK-05; agent S2).** The simulator reports `2.1.0-kaspa-simulator` and no canonical path accepts it. `HARDKAS_SIMULATOR` and `HARDKAS_ALLOW_SIMULATOR_NODE` no longer have any effect. Silver records store the OBSERVED image digest (`node.imageDigest`) plus the new `kind` and `expectedImageDigest` fields (CA-TX-04). The simulator's default port is now 19110, it refuses mainnet and it refuses browser Origins by default. Its relay fee minimum is 100 sompi/gram (it was 1). `acceptedTransactionIds` are now the merged ids, and unknown RPC methods return an error. The help text of `hardkas simulator start` changed (`docs/reference/cli*` must be regenerated).
- **Simulator consensus rules (HK-02, HK-03, HK-08, CA-SIM-01/03; agent S1).** CLTV/CSV follow Kaspa semantics: the Bitcoin pattern `<t> CLTV DROP …` now fails, as on the node. Clean stack and push-only signature scripts are enforced. Genesis covenant ids are recomputed: invented ids are rejected with `WrongGenesisCovenantId`. Script units are required on every input, and coinbase maturity rises from 100 to 1000. Errors carry stable `TX_*` / `SCRIPT_*` codes plus the node's text, with new `code` / `scriptCode` / `usedScriptUnits` fields. `validateTransactionScripts` takes an optional fourth parameter and accepts transactions without outputs (consensus does; the mempool still refuses them). `extractSignatureFromSignatureScript` requires the 0x41 push, and `decodeScriptNum` throws `ScriptError`. 56 of 56 vectors match a real rusty-kaspad v2.1.0 node at the new simnet level. Migration: Bitcoin-style simulator scripts must consume their operand, and tests that invent covenant ids must compute them (`kaspaCovenantId`).
- **Fees (HK-09, CA-TX-01, CA-TX-03, TX-05; agent T).** The default fee no longer overpays. HardKAS passed the 100 sompi/gram minimum to the Generator as a fee rate, and the Generator charged it on the storage mass too; rusty-kaspa v2.1.0 applies the relay minimum to max(compute, normalized transient) mass. A 0.2 KAS payment now pays 203,600 sompi instead of 5,000,000, and a 1 KAS payment 203,600 instead of 1,000,000 (plan hashes change accordingly). A fee rate at or below the minimum means "the minimum". `getFeeEstimate` is read in its real shape (`{ estimate: { priorityBucket, normalBuckets, lowBuckets } }`), `evidence: "dynamic"` only when the node's value was used, and the CLI now asks the node. A node rate above 10,000 sompi/gram (`maxFeeRate`, configurable per network) is refused with `FEE_RATE_ABOVE_BOUND`. A default ceiling of 0.1 KAS per transaction applies at plan, sign and send unless `maxFeeSompi` / `--max-fee` / `networks[<net>].maxFeeSompi` raises it (`FEE_EXCEEDS_MAX`). `calculateDynamicFeeRate` takes an `options` parameter and reports `source`, `nodeFeeRate` and `bucket`; its floor defaults to 100.
- **Send binding (HK-11, CA-TX-02).** `tx.send` requires the signed transaction's plan: `SEND_PLAN_UNRESOLVED`, `SEND_PARENT_NOT_PLAN` and `SEND_PLAN_UNREADABLE` refuse what used to be sent without the plan comparison and the plan's fee ceiling. `allowUnplannedSignedTransaction` (CLI `tx send --allow-unplanned`) is the explicit exception. `sdk.artifacts.verify({ strict: true })` propagates `strict` (hash version ≤ 3 → `migration_required`).
- **Signing policy (HK-12, CA-TX-05).** No `@hardkas/accounts` path signs mainnet: `allowMainnet` on the accounts signer, `KaspaWasmPrivateKeySigner` and the v1 engine is deprecated and has no effect, and the Silver/covenant builders refuse mainnet with `MAINNET_SIGNING_DISABLED`.
- **Native PSKT adapter (HK-13, TX-09).** Without touching `@hardkas/pskt-native` (on hold), the SDK's native adapter refuses before calling the binary any input whose sighash is not SIGHASH_ALL, any input whose UTXO script is not the signing key's, an unknown network and mainnet; its `trustProfile` no longer claims authentication or encryption. `hardkas pskt sign` works again and takes `--inputs`.
- **Planning and addresses (HK-10, HK-14, L1-03..L1-11).** Consolidations leave out immature coinbases (`CONSOLIDATION_IMMATURE_ONLY`) and the CLI keeps `isCoinbase`/`blockDaaScore`; devnet maturity is 1000. Devnet addresses are `kaspadev:`; an unknown network fails closed (`NETWORK_UNKNOWN`); `kaspa:sim_*` is accepted only by the simulator. The Generator planner refuses `version: 1` (`GENERATOR_V1_UNSUPPORTED`). The legacy covenant builders commit storage mass with covenant plurality and pass `covenant_id` to kaspa-wasm. `buildKaspaUri` no longer doubles the prefix. RPC health picks the protocol by scheme and no longer assumes `isSynced: true`. A numeric `amount` warns that it is read as KAS. The dust (600) and 100,000-gram limits are documented as wallet policy, not node rules.
- **Keystore 2.1.0 (TX-07, 3-nov L-01).** New keystores authenticate `network` and `address` as AES-GCM additional data and bound the KDF parameters (`KEYSTORE_KDF_PARAMS_OUT_OF_BOUNDS`); 2.0.0 keystores are still read. New codes: `KEYSTORE_UNLOCK_FAILED`, `KEYSTORE_METADATA_MISMATCH`.
- **Dev-server and escrow (TX-06, CA-TX-06).** Auto-signing is the server's decision (`HARDKAS_DEV_SERVER_AUTOSIGN=1` outside the simulator/simnet), never the HTTP client's. `hardkas escrow rescue-v1` shows and signs the same draft and proves the node's network and identity before `broadcast` (`--network`, default the draft's).
- **Send-route documentation (TX-08).** `docs/status/send-routes-security.md` lists every route that ends in `submitTransaction`, `escrow rescue-v1` and unplanned signed transactions included; `security-claims.md` no longer calls an unkeyed hash a "mathematical" protection.
- **Silver records (HK-01, CA-TX-04).** The record schema accepts only a `rusty-kaspad` node `kind` and the new `expectedImageDigest`; a simulator or unverified node no longer validates as a Silver record's node.
- **Merchant compatibility evidence (HK-07, SIM-12, CA-EV-06, CA-EV-07, HK-26).** The v1 battery (`scripts/run-merchant-compatibility-battery.mjs`) is retired: it wrote PASS rows with fixed texts for operations it never ran. The v2 battery records a PASS only for an operation a declared executor ran, with its command, a measured duration, the stored observed response and checks that the semantic checker re-evaluates. Everything else is `NOT_EXECUTED`; `OFFLINE_PASS` and the other non-run statuses are gone. Its node is the reference rusty-kaspad by digest on 127.0.0.1, and each run writes its own directory instead of the repository. The results already in the repository (`logs/`, `merchant-compatibility-*`) are marked as invalid evidence (`logs/README.md`).
- **silverc runs from a verified private copy (SC-02).** `compileSilverScript` and the AST parser hash the pinned silverc, copy those bytes to `HARDKAS_HOME/run/silverc/…`, hash the copy again right before the start and run the copy, never the toolchain path. The SilverScript runner already worked this way. New error codes: `SILVERC_CHANGED`, `SILVERC_START_FAILED`.
- **Covenant matchers (SC-04).** The matchers no longer pass by default on results that no node checked (see Breaking).
- **Hermetic gate (HK-06 / CA-EV-03).** `scripts/gate-hermetic.mjs` refuses loopback connections to 16210, 17210, 18210 and 18211 by default, so a local kaspad or simulator cannot change the gate's verdict. `--allow-local-node-ports` turns this off for diagnosis only.
- **CI (HK-22).** Every workflow installs with `--frozen-lockfile`, pins its actions by commit SHA and runs with `permissions: contents: read`. The canonical gate (`pnpm test`) runs on Ubuntu, Windows and macOS, and the simulator's simnet level runs where CI has Docker.
- **CLI (HK-27).** The `sandbox` banner check accepts the dev-server API line (the `dev-server` command group is no longer registered: see Breaking).
- **Documentation (HK-21, HK-23, HK-25, SC-05, TX-08, L-07, L-10, CA-EV-11).** Fixed: the Node.js requirement everywhere; rusty-kaspad v2.1.0 and hash version 5 in the status and reference docs; the real state of `@hardkas/pskt-native`; covenant and SilverScript status; testnet (`allowPublic`) and L2 mainnet (`allowMainnet`) boundaries; the skipped "known gap" tests listed in `docs/status/limitations.md`; the README `sdk.replay.verify(receipt.contentHash)` example; the local verdaccio token in `.npmrc` commented.

### Fixed in the 2026-11-06 repair · ZK (audit HK-04, HK-16..HK-20, ZK-07..ZK-15; counter-audit CA-ZK-02..07, CA-EV-10)
- **No "verified" without an anchored verification key (HK-04).** `verifyGroth16Math`, `verifyZkProofMath` and `hardkas zk proof verify-math` return `ZK_GROTH16_MATH_VERIFIED` only when the key is anchored: `expectedVerificationKeyHash` / `--expect-vk-hash`, or a key pinned in code (`PINNED_GROTH16_VERIFICATION_KEYS`). Without an anchor a valid pairing returns `ZK_GROTH16_MATH_VALID_UNANCHORED_VK` with `ok: false` (CLI exit 1, `ZK_GROTH16_VK_UNANCHORED`). A valid pairing means "valid against this key"; a key controlled by the prover can always be forged against, and no weakness heuristic can detect that. Migration: pass the key's fingerprint (`summary.verificationKeyFingerprint`) or legacy digest, taken from a trusted source.
- **Canonical points only.** Non-canonical encodings (z ≠ 1, non-canonical infinity), points off the curve and G2 points outside the subgroup are refused (`ZK_POINT_NOT_CANONICAL` / `NOT_ON_CURVE` / `NOT_IN_SUBGROUP`) before the weakness filter and before snarkjs, so the key that is judged is the key that is verified.
- **Renamed.** Binding `FIXTURE_COHERENCE` → `FIXTURE_COHERENCE_SELF_ATTESTED`; claims `GROTH16_SNARKJS_BN254_FIXTURE_BOUND` / `_MATH_ONLY` → `…_PINNED_VK` / `…_UNANCHORED_VK`; capability `SNARKJS_BN254_FIXTURE_BOUND` → `SNARKJS_BN254_PINNED_VK_ONLY`. The corpus pins its key with `pinnedVerificationKeyId` and can no longer grant itself `allowWeakVerificationKey`.
- **RISC Zero receipts (HK-17, HK-19, CA-ZK-03).** New `verifyR0Groth16ReceiptLocal` and `hardkas zk toccata verify-receipt`, with the verification key of rusty-kaspa v2.1.0 (checked against risc0 v3.0.4 `verifier.rs`) and the control root and BN254 control id of risc0 v3.0.4. The claim digest is recomputed from the image id and journal; a mismatch is refused (`ZK_RECEIPT_CLAIM_MISMATCH`). `mathVerified` is deprecated and ignored: only a real local verification sets `offChainVerification`.
- **Toccata lock semantics (HK-16).** Every result states its lock's `authorizationModel` and carries the matching warning. A proof-only lock (the default) carries `ZK_LOCK_BINDS_IMAGE_ID_ONLY`: it is spendable by anyone holding a valid receipt of that program (upstream design). An output-bound lock carries `ZK_LOCK_BINDS_IMAGE_ID_AND_OUTPUTS`. Only the simnet address is returned by default; testnet/mainnet addresses need `addressNetworks` (plus `acknowledgeImageIdOnlyLock` for a proof-only lock) and are never produced for the public vector.
- **Budget and mass (ZK-07, ZK-08).** 250,000 script units per verification-key element; a budget below 1,550 or a compute mass above the 500,000 block limit is refused; the plan uses the measured mass instead of the constant 1602.
- **Facts and statuses (HK-20, ZK-09, ZK-10, ZK-11).** `ZkVerificationFact` records the real image id and the SHA-256 of the proof bytes, no placeholder address, and a `contentHash` that does not depend on the clock. `deriveZkOperationStatus` adds `PROOF_NOT_VERIFIED_OFFCHAIN`, `TX_ACCEPTED` and `SYNTHETIC_ONLY`; `SETTLED` only with a confirmed or finalized transaction. RISC0 content hashes are computed, no fixed "PASS".
- **Inputs (HK-18).** A `null`, `0`, `false` or `""` JSON file, fixture or corpus manifest no longer passes.
- **Licensing note (ZK-14).** snarkjs and seven packages of its tree are GPL-3.0 and were runtime dependencies of the MIT SDK (`packages/sdk/README.md` §7). Resolved in L1-CORE-1 B5: snarkjs is now an optional peer dependency, not installed with the SDK.

### Fixed in the 2026-11-07 integration (develop + origin/main ZK repair + simulator-branch repair)
- **ZK output-bound locks, corrected before release.** The first version of `proof-and-output-bound` bound the payout/change script public key without its version, so no standard output could ever match: funds were unspendable by relay, and only a non-standard output a miner crafts could match. The bound value is now the encoding `OpTxOutputSpk` pushes (version u16 big-endian, then the script). `bindingPolicy.utxoBinding` (CLI `--utxo-txid` / `--utxo-index`) is refused with `ZK_UTXO_BINDING_UNSATISFIABLE`: the funding transaction's id commits to the P2SH, so a redeem script cannot name the spent outpoint. The lock now requires exactly one input and an input of at most the bound outputs plus the fee cap, so merged UTXOs or an oversized deposit can no longer be burnt as fee. An under-funded bound lock is an issue, not a warning. `consensusEnforced` is `true` only for a successful bound build, and the structural verifier requires the one-input and input-limit rules and flags outpoint binding and version-less script public keys. `observeZkSpendOnce` takes the network from the caller or the fact, never a simnet default. Fees fail closed at the cap (`feeOptions.maxFeeSompi`, default 0.5 KAS), including the fee an output-bound lock implies, and plan and fact errors are reported instead of swallowed.
- **ZK documentation (develop's pages).** `concepts/toccata/zk-and-sequencing.md`, `guides/zk-l1-verification-and-settlement.md`, `reference/cli/zk.md`, `static/llms.txt`, `docs/status/limitations.md` §6 and `packages/sdk/README.md` now say what the code does: opcode `0xa6` (not `0xa8`); the Groth16 tag `0x20` costs 140,000 grams plus 250,000 script units per verifying-key element (minimum R0 compute budget 1550, default 1600); the real result fields (`opcode`, `tag`, `groth16PrecompileCostGrams`, `redeemScript`, `sigScript`, `p2shScriptPublicKey`, `requiredFundingSompi`); the two authorization models; no outpoint binding; the `HKZ1` journal as an off-chain convention.
- **`hardkas init` over an existing project (N-2).** The refusal is typed: `PROJECT_ALREADY_INITIALIZED`, exit 1, with `--force` as the suggestion. It was `UNKNOWN_ERROR`. The existing `hardkas.config.ts` is left as it was.
- **`hardkas doctor` exit code (3-nov L-02).** A report with a failed check exits 1; warnings and skips exit 0; the report (human or `--json`) is unchanged. `--strict` still adds `DOCTOR_FAILED`. The `--strict` help text changed (`docs/reference/cli*` must be regenerated). The test that recorded the gap (CLI-CONTRACT-2 C6) runs again.
- **Dev-server session token (3-nov L-09).** The token is never embedded in a response: the HTML injection went away with the retired dashboard, and regression tests now pin that for the default and `--unsafe-external` configurations. Every response carries `Cache-Control: no-store`. The startup banner names the dev-server API and the token file (`.hardkas/dev-server-token`) instead of a dashboard.
- **SDK reference (N-4).** `apps/docs/docs/reference/sdk/generated` is regenerated with TypeDoc from the current sources (it still showed, for example, the old covenant limitations "P82/P84").

### Fixed in L1-CORE-1 (2026-11-07/08: the core lifecycle against a real node, publish preparation)
- **B1 · the CLI against a real kaspad (simnet).** New suite `packages/cli/test/cli-lifecycle.simnet.test.ts` (9 cases, also in `docker-suites.yml`): it runs the built CLI, one process per command, against a rusty-kaspad v2.1.0 the harness raises, with the canonical ports refused and a background miner. Covered: `init`, network config, three encrypted keystores, funding, balance, a payment to CONFIRMED, a double spend refused by the node, a 3/3 batch with no repeated UTXO, a node restart between `send` and `wait` (still CONFIRMED, no new receipt), and every connection on the harness endpoint. The simnet harness (`@hardkas/testing`) keeps the node data on the host (`dataRoot`, `persistData`, `HARDKAS_TEST_SIMNET_DATA_ROOT`), takes extra labels (`labels`, `HARDKAS_TEST_SIMNET_LABELS`), and `restart()` really stops and restarts the same node with its data (it used to kill it); without host data it refuses with `SIMNET_RESTART_NEEDS_HOST_DATA`.
- **B2 · defects found by that use.**
  - `rpc health` and the other `rpc *` commands without `--network`, inside a workspace whose network has a node, use that network's endpoint and identity. On a public network with no endpoint they refuse with `NETWORK_ENDPOINT_REQUIRED` and contact nothing.
  - `hardkas run`: a failing script is `SCRIPT_EXECUTION_FAILED` with the script's error, a missing `@hardkas/testing` or `@hardkas/kaspa-rpc` is `RUN_DEPENDENCY_MISSING`, and `--json` prints one envelope (the script's output goes to stderr).
  - `why` names the role of submissions, observations and migration receipts (H4; it said `Unknown`).
  - `tx send` is idempotent (see Breaking): with a local record it never sends again; without one it asks the node's mempool first; with `--preflight`, a spent input is `ALREADY_SUBMITTED` (IN_CHAIN) when this transaction's outputs are listed, `INPUTS_SPENT_UNATTRIBUTED` otherwise (renamed in INT9).
  - `deploy status --verify` observes the transaction through the SDK observer (virtual chain plus mempool, no TxIndex needed), respects `--json`, and a read failure is `DEPLOYMENT_VERIFY_FAILED` (it printed and exited 0).
  - The frozen toolkit `query-api` no longer reads a `null` from `getTransaction` as "not found": mempool, or `TX_LOOKUP_UNAVAILABLE`.
  - `accounts consolidate` takes `--password-env` / `--password-stdin` (an encrypted account could not be consolidated without a terminal).
  - An unreachable node is `RPC_CONNECTION_FAILED` / `RPC_TIMEOUT`, not `UNKNOWN_ERROR` (N-14).
  - `tx wait` of an external transaction without a cursor (C3) was still open here; INT9 adds `tx wait --address`.
- **B3 · Silver and covenants beyond the canonical localnet.** `silver deploy|spend|covenant genesis|transition` and `escrow rescue-v1 prepare|broadcast` take `--url` and `--network` like `tx *`. The canonical localnet is still proven by container and image digest; any other node by what it reports (network, reference version, synced, not the simulator), else `NODE_IDENTITY_UNVERIFIED` before any key is used. Mainnet is refused; `testnet-<n>` needs the same opt-in as payments. Records of a node proven by its endpoint say `verification: "endpoint"` and carry no container or digest, and the artifact schema accepts them (`networkId` simnet or `testnet-<n>`). `pnpm gauntlet:toccata --url <ws> --node-container <n> --grpc-port <p>` runs the gauntlet against such a node (its own miner, never the canonical one), and both modes now run `artifact verify` on every Silver record they write. Evidence: 16 PASS + 1 SKIP against an own rusty-kaspad v2.1.0 simnet node; 56 of 56 consensus vectors match. No TN10 evidence.
- **B4 · core commands without a test.** 16 commands got tests; all but `localnet start|status` (runner level, Docker mocked) run the built CLI. Fixed on the way:
  - the JSON envelopes of `query replay summary|divergences|invariants` and `query dag conflicts` named another command;
  - `evidence explain`: a JSON file that is not an evidence package is `EVIDENCE_INVALID_SCHEMA` (was `UNKNOWN_ERROR`), and the output now says whether the package verifies (`Verification:`, `result.verification`);
  - `tx compare` read `fees`, so the fee row was always N/A (the field is `feeSompi`);
  - `dag status` wrote `.hardkas/localnet.json` and a snapshot in any directory; it only reads now;
  - `up` in a simulated workspace contacts nothing (it probed 18210) and opens the browser only from a terminal;
  - `localnet fork`: `--network simulated` is `LOCALNET_FORK_SOURCE_SIMULATED`, and a public network without an endpoint is `NETWORK_ENDPOINT_REQUIRED`, nothing contacted;
  - `accounts real change-password` takes `--password-env` / `--password-stdin` and `--new-password-env`; without a terminal or `--new-password-env` it is `KEYSTORE_PASSWORD_REQUIRED` before anything is read;
  - `localnet start` labels the canonical node `hardkas.role=localnet-node` (identity is still container, digest and endpoint);
  - `programmability` help no longer says "Builder-ready".
  Three gaps stay listed in `docs/status/limitations.md`: `query dag` reads `state.json` while the simulator writes `localnet.json`; the fee heuristic of `replay divergences` flags every simulated payment; `up --json` is ignored.
- **B5 · publish preparation.**
  - `@hardkas/pskt-native` is `private`, and `@hardkas/sdk` no longer lists it in `optionalDependencies`. Its binary is win32-x64 only and the package is on hold. The SDK's native PSKT adapter still loads it on demand: without it the adapter is unavailable (`NATIVE_ADDON_NOT_INSTALLED`) and the SDK imports normally. `hardkas pskt` already said "unavailable in this build".
  - `snarkjs` moves from `dependencies` to an optional peer dependency of `@hardkas/sdk` (`peerDependenciesMeta`), and stays a devDependency of the repo. Without it the verifier returns the typed issue `ZK_ENGINE_UNAVAILABLE` (needs the optional peer snarkjs, GPL-3.0, install it next to `@hardkas/sdk`) with the error status, never VERIFIED. Checks that need no engine (schemas, canonical points, the weak-key and pin rules) still run and still reject.
  - `@hardkas/ext-l2` is `private`: it has never been published.
  - The published set was 31 packages (30 after INT9 made `@hardkas/l2` private), listed in `docs/status/versioning.md` with the reason for each. `packages/testing/test/l1-core-1-b5-publish-set.test.ts` pins it and refuses a published manifest that depends on a private package.
  - `scripts/check-packaging-smoke.mjs` takes the version from the root manifest, no longer expects `@hardkas/ext-l2`, and checks from the tarballs that the SDK imports without `@hardkas/pskt-native` and that a Groth16 check without snarkjs is `ZK_ENGINE_UNAVAILABLE`.
  - Rehearsed on a local verdaccio: the 31 tarballs, packed with pnpm 9.15.4 and free of `workspace:`, were published there, then installed from it in an empty project, with every other dependency from npmjs. Covered there: `hardkas init` (simulated), plan, sign, send and receipt, `artifact verify` and `replay verify`, `hardkas pskt capabilities` (unavailable), and the Groth16 fixture without snarkjs (`ZK_ENGINE_UNAVAILABLE`) and with `snarkjs@0.7.6` (the same verdict as in the repository).

### Fixed in INT9 (2026-11-09: develop integration, multi-network verification, rusty-kaspad as the L1 oracle)
- **Network identity, sync and `artifact verify` levels (I-1, I-3).**
  - `@hardkas/core` has a typed network identity (`hardkas.networkIdentity.v1`: family, concrete id, observed id, endpoint, node kind, identity evidence, sync, trust) and `assertNodeSynced`. A node proven by its endpoint no longer records an image digest nobody compared, and being synced is a verdict apart from identity.
  - **Breaking:** a node that does not say it is synced is refused with `NODE_NOT_SYNCED` in `tx plan|send|wait`, `silver deploy|spend|covenant genesis|transition` and `escrow rescue-v1`, the managed localnet included (it was `NODE_IDENTITY_UNVERIFIED`, and for endpoints only). Offline and diagnostic commands do not require it.
  - `hardkas artifact verify` reports `result.levels`: `INTEGRITY_VERIFIED` (offline, on every network, mainnet included), `NETWORK_OBSERVED` and `CONSENSUS_CONFIRMED` (against a node of that network, naming its identity and the confirmation policy; mempool is never confirmation and a simulator never gives consensus), and `NOT_CHECKED` when no node was asked. New options `--network`, `--url`, `--since`, `--min-confirmations` and `--require`. Mainnet is never contacted. SDK: `verifyArtifactOnNetwork` and the `requireSyncedNode` option.
  - Silver records accept `devnet`, and `mainnet` for offline reading only; records written against an endpoint say `mode: "rpc"`, and `node.network` must match `networkId`.
  - Fixed: an endpoint whose `getServerInfo` the client cannot decode made `getServerInfo`/`getInfo` loop forever; `kaspadev:` addresses were not recognised, devnet plans were flagged as corrupted, and imported devnet accounts had no network.
  - Evidence: a payment, Silver deploy → spend and covenant genesis → transition, all `CONSENSUS_CONFIRMED`, on own rusty-kaspad v2.1.0 simnet and devnet nodes; three October TN10 payments verified read-only (`NETWORK_OBSERVED` and `CONSENSUS_CONFIRMED`). No TN10 transaction was sent.
- **A payment the node already holds is never sent again (I-2). Breaking.** `tx send` of a payment with no submission recorded here first asks the node for positive evidence (its mempool, this workspace's stored looks, or an output of the txId listed with the amount and script it pays) and answers `already-submitted` / `ALREADY_SUBMITTED` with `recorded: false`, `state` and `evidence`; nothing is sent. Nothing is inferred from what the node does not list: `NOT_OBSERVED` and `UNKNOWN` let the send go ahead (policy in `docs/status/send-routes-security.md`). A default send reads the addresses it pays once more. With `--preflight`, `INPUTS_SPENT` is now `INPUTS_SPENT_UNATTRIBUTED`. On a real simnet node, a CONFIRMED payment whose local record was deleted was not sent again (submissions counted at the wire).
- **CLI.**
  - `tx wait --address <address>` waits for a transaction sent outside this workspace (C3); one accepted before the wait started ends with `TX_WAIT_ACCEPTED_BEFORE_CURSOR`, claiming no state.
  - `why --tx` / `explain --tx` of a transaction signed here with no submission recorded answer from the signed artifact and its plan, inventing no network state (C4).
  - The CLI-CONTRACT-2B gaps are closed. **Breaking:** `--json` usage errors are one `{ ok:false, code }` envelope with exit 2 (`UNKNOWN_OPTION`, `MISSING_ARGUMENT`, …). Also: `create --json` failures are one envelope with exit 1; an unreachable node is `RPC_CONNECTION_FAILED` / `RPC_TIMEOUT` in `tx plan` and `rpc health` too; `kaspa doctor --json` prints one document; `status` reports a config that cannot load (`CONFIG_LOAD_FAILED`); `ci verify` no longer calls an environment failure a corrupted workspace.
  - `hardkas run` passes the script's output on as it is written and no longer fails a script that prints more than 64 MiB.
  - `silver doctor` and `capabilities` check the node the Silver commands would use (`--url`, `--network`, else the workspace's endpoint), not the canonical localnet only.
  - `accounts real import` records the network of the address it imports (it wrote `devnet` for every non-mainnet address, so an imported simnet account could not sign) and takes `--network`.
  - `tx send` of a signed artifact that does not verify reports the verification's code (for example `ARTIFACT_HASH_MISMATCH`; it was `UNKNOWN_ERROR`).
  - `extension install l2` without `--from` refuses with `EXTENSION_NOT_PUBLISHED` before any package manager runs (it ran npm and failed on a registry 404); the dry run says `published: false`.
- **Covenants and HardKAS's own construction against a real node (simnet).** 1:N, N:M (with a delegate, including the signed KCC-20 example) and terminating transitions built by the v1 engine are accepted and mined by rusty-kaspad v2.1.0; 9 invalid variants are rejected by the engine and the node alike; 4 policy cases are accepted by the engine, which does not run a contract's policy, and rejected by the node. HardKAS's construction matches the node on txid, minimum fee, storage mass, Schnorr signatures, coinbase maturity at the exact boundary, relative time locks and the v1 fee floor (`covenant-topologies-node.simnet`, `construction-vectors-node.simnet`). No TN10 evidence.
- **Publishing. Breaking:** `@hardkas/l2` is `private` (provisional owner policy, until its API, dependencies and promises are reviewed), so the release publishes 30 packages. Every published package ships a `README.md` and a `LICENSE`, and no text recommends installing a package this release does not publish. `pnpm check:licenses` writes `docs/status/dependency-licenses.md`: only snarkjs (GPL-3.0, an optional peer) and its tree are copyleft. Without snarkjs, `zk proof verify-math`, `zk toccata verify-receipt` and `zk corpus verify` fail with `ZK_ENGINE_UNAVAILABLE` (exit 1, as before). Rehearsed again from the 30 tarballs on a local verdaccio, including a payment to CONFIRMED and `artifact verify` → `CONSENSUS_CONFIRMED` against an own simnet node.
- **Docs, CI and tests.** The apps/docs CLI pages are generated and checked (`docs:generate-apps-cli`, `docs:check-apps-cli`). New CI workflow `test-levels.yml` (silverc, the SilverScript runner built from the pinned silverscript commit, simnet, the KCC-20 reference) and a `docs-gates` job; `kcc-levels.yml` is gone. They have not run on CI yet. `HARDKAS_TEST_SIMNET_PORT_RANGE` bounds the simnet harness's host ports. The simulator's `WrongMass` is documented as a known, UNVERIFIED divergence; the simulator is frozen and unchanged.

### Fixed in RC FINALIZATION-1 (2026-11-09: release candidate preparation)
- **What the mainnet perimeter covers, said exactly.** The RC oracle found, with a loopback decoy, that `rpc info`, `rpc health`, `accounts balance` and `tx plan` read from a mainnet endpoint the user declares, while the start pages and `doctor` said HardKAS never contacts mainnet. That reading was allowed by the policy ratified then (SDK-MAINNET-BROADCAST-GUARD-1, MG-C2); the owner has since decided to block mainnet reads too, and the read exception is revoked (see Breaking, "Mainnet total lockdown"): the same decoy now sees zero connections from every one of those commands. For mainnet, `PUBLIC_NETWORK_BLOCKED` no longer suggests `allowPublic`, which does not enable it.
- **The SDK refuses an unsynced node when it sends. Breaking (SDK).** `tx.send` (and `covenants.send`, account and workflow sends, which go through it) refuses, on a real network, a node that does not say it is synced (`isSynced: true`) with `NODE_NOT_SYNCED`, before any read the send depends on and before anything is sent or recorded, as `hardkas tx send` already did. rusty-kaspad v2.1.0 accepts a submission while it says it is not synced, so the refusal is HardKAS's. The only escape is explicit and local: `tx.send(signed, { allowUnsyncedNode: true })` on simnet or devnet (`SEND_UNSYNCED_NODE_NOT_ALLOWED` elsewhere); mainnet stays refused first. The development facade `sdk.wallet.open` (simnet only) does not check sync yet.
- **`tx wait --address` finds a transaction accepted before the wait started. Breaking (CLI).** A bounded walk back from the node's sink along its selected chain (`--lookback <chainBlocks>`, default 1000, at most 10000, `0` = never) reaches a chain block before the output, and the acceptance is the node's own virtual-chain answer from there. Past the bound, with `--lookback 0` or behind an explicit `--since`, it still ends with `TX_WAIT_ACCEPTED_BEFORE_CURSOR`, and the message gives the output's DAA score, the cursor's, the distance and what to pass. On a real node a payment 779 DAA old was found in the same accepting block as the sender's wait.
- **Unsupported constructions are refused with a code. Breaking.** A spend from an ECDSA P2PK address is `ECDSA_SPEND_NOT_SUPPORTED` before any UTXO is read (it failed untyped, or was signed with Schnorr when a signing authorizer was supplied); `tx.plan({ lockTime })` other than 0 is `LOCK_TIME_NOT_SUPPORTED` (it was ignored), the signer refuses a plan stating another lock time, and a signed payment whose payload carries another lock time is `SIGNED_PLAN_MISMATCH` at send. Paying to an ECDSA address is unchanged. A design for both is in `docs/proposals/cltv-and-ecdsa-spends.md` (not implemented).
- **v0 compatibility is pinned.** Vectors fix the txid, fee and mass of a fixture v0 payment and that its committed storage mass is 0 (v1 commits it); against rusty-kaspad the node keeps and mines HardKAS's computed mass (9,701) under the signed txid. The v0 format does not change.
- **`hardkas doctor` diagnoses the workspace's node.** Sections `local-config`, `connectivity`, `network-identity`, `sync` and `capability` (`--flow payment,silver,covenant`), one bounded `getServerInfo` (`--timeout`), a typed `code` per check and a stable JSON document (`hardkas.doctor.v1`, with `diagnosis: full | partial`). It never contacts mainnet, contacts a public testnet only with the payments' opt-in, probes the canonical localnet only when it is the workspace's node, and a workspace with its own RPC node does not need Docker. `silver doctor --json` adds `node.notSynced` and `node.code`.
- **`artifact verify` never reads a limitation as absence.** What a node cannot show (unsynced, pruned, outputs spent, a submission with no outputs) is `NOT_OBSERVABLE_HERE` with its `causes` and the chain `window` it read; `NOT_FOUND` only when absence is established. It called a confirmed transaction `NOT_FOUND` when asked of an unsynced node.
- **Typed errors.** SDK: a tampered artifact is `ARTIFACT_HASH_MISMATCH` (`sign` checks the plan hash before the fee); only immature coinbase outputs is `NO_SPENDABLE_UTXOS` with `immatureCoinbase`. CLI: the plain-text `tx receipt` of a network submission shows its sender, recipient, amount, fee and change (it printed `unknown`, and `none` for a payment with change) and a State section saying what the submission recorded and that the current state comes from `tx status`; `artifact inspect` of a plan no longer invents `undefined.receipt.json`; `silver covenant transition --state-map` takes a JSON file path too, and an invalid value is `SILVER_ARGS_INVALID`; a `getMempoolEntry` lookup answered "not found" is logged at debug level, not as an error after every send.
- **CI and release.** Every action is pinned to a full commit SHA and runs on Node.js 24, with `permissions: contents: read`; toolchain installs restore from the Actions cache and retry only transient download failures (on 2026-11-09 GitHub answered release downloads with 504); macOS no longer asks for silverc, which has no darwin pin; Windows jobs use a long-name temp directory; `turbo.json` builds `@hardkas/testing` before `@hardkas/simulator`'s typecheck, so `pnpm typecheck` passes on a fresh clone (the Examples workflow failed there). New `scripts/check-release-tarballs.mjs` and CI job `release-tarballs`; it found `@hardkas/storage-postgres`'s `module` naming a file the build does not emit (fixed). `pnpm lint` reports no errors. `check-artifact-registry` passes. `pnpm docs:check` checks every local link again (its pattern skipped any link containing h, t or p); the six broken links it then found are fixed. Release notes draft: `docs/release/0.13.0-rc.1-notes.md`. The canonical-mode gauntlet of `docker-suites` passes again (it failed on CI since the INT9 merge): its doctor checks a clean workspace of its own pointed at the canonical localnet (on a fresh checkout the repository root has no `.hardkas/`, and the doctor, which exits 1 on a failed check, stopped the run with `WORKSPACE_DIR_MISSING`), and its real-node phase funds the fixture by what it can spend, not by its balance (the node warm-up leaves it only immature coinbase). Reproduced and verified in an isolated Docker-in-Docker copy of the job on Linux. The canonical gate's tests account for macOS, where they had never run before: they compare paths by the temp directory's real path (`/var` is a symlink to `/private/var`, and the CLI reports resolved paths), and on a platform where silverc, Foundry or solc has no pin they expect the typed refusal (`SILVERC_PLATFORM_UNSUPPORTED`, `TOOLCHAIN_PLATFORM_UNSUPPORTED`) instead of "not installed". Two product defects that only those runners showed are fixed: `sdk.artifacts.verify(<path>)` and `sdk.artifacts.migrate(<path>)` called a file of a workspace opened through a symlink or junction (every temp directory on macOS) "outside the workspace" (`PATH_TRAVERSAL`, reported as `missing_artifact`), because the file's real path was compared with the root as written only; it is now compared with the root's real path too, as the artifact store and resolver already did, and a link that leads out of the workspace is still refused. And on macOS the managed process manager (the L2 extension's local node) did not read a process's command line, so a record copied onto another process with the same identity but other arguments was reported running (F-03 held on Windows and Linux only); it now compares the whole command line `ps -ww -o args=` prints with the recorded binary and arguments (ps keeps no argument boundaries, so arguments that join to the same text cannot be told apart there). The CI build step (`ci.yml`, canonical gate and semantic test) runs `turbo build` without writing turbo's local cache, which CI never reuses (`--cache=local:r`), with streamed logs and no telemetry, and on the Windows runner tries a failed build once more: twice turbo exited 1 there right after a task had built cleanly, on trees that built on every other job; a real compile error still fails both attempts.
- **Release packing from a clean build (RC2).** New `pnpm release:build` (`scripts/release-build.mjs`): it deletes every published package's `dist/`, builds them with `turbo --force` (no cached output is restored over older files) and stamps the sha256 of every `dist/` file and a hash of each package's build inputs; `scripts/check-release-tarballs.mjs --pack` packs only a `dist/` that matches that stamp (`RELEASE_BUILD_MISSING`, `RELEASE_BUILD_MISMATCH`, `RELEASE_BUILD_STALE` otherwise). Every audit now flags a tarball file the manifest's entry points do not reach (`UNREFERENCED_FILE`): it found the 539 KB of stale chunks in the RC rehearsal's CLI tarball (now 294 KB) and the never-reachable CommonJS builds of `@hardkas/client` and `@hardkas/storage-postgres`, which are now ESM only, as their manifests already declared. `@hardkas/jobs`, `@hardkas/query-store` and `@hardkas/simulator-adapters` delete `dist/` before `tsc`, like every other published package, so turbo's cache never stores a leftover. The CI job `release-tarballs` uses the release build.
- **Mainnet refusals carry the lockdown's own code on every route (RC2 oracle).** The decision is taken first, before the network name is resolved and before the public-network gate (`packages/cli/src/mainnet-guard.ts`): `tx plan|status|wait`, `localnet fork` and `run` give `MAINNET_CONNECTION_DISABLED`, `tx send` `MAINNET_BROADCAST_DISABLED` and `tx sign` `MAINNET_SIGNING_DISABLED` for every spelling (`mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet`, any case), an alias that declares one, and outside a workspace. They used to give `UNKNOWN_NETWORK`, `RUN_NETWORK_UNKNOWN`, `EXECUTION_NETWORK_MISMATCH`, `PUBLIC_NETWORK_BLOCKED`, `ACCOUNT_NOT_FOUND` or, in `tx send` shortcut mode, `TX_SEND_FAILED`; nothing was contacted either way. `tx wait` on mainnet ends at once with `MAINNET_CONNECTION_DISABLED` as the envelope's `code` (it polled until `--timeout` and ended with `TX_WAIT_TIMEOUT`). `silver deploy|spend|covenant transition` with an alias that declares mainnet give `SILVERSCRIPT_MAINNET_NOT_ENABLED` (was `SILVER_NETWORK_NOT_SUPPORTED`) before any record is read. An endpoint declared as another network whose node answers mainnet: `escrow rescue-v1 prepare` and node-runner's `requireNodeIdentity` / `requireEndpointIdentity` fail with `MAINNET_CONNECTION_DISABLED` (was `NODE_IDENTITY_UNVERIFIED`), `hardkas doctor` names it as the network-identity check's code and the diagnosis headline (was `NODE_NETWORK_UNKNOWN`), and `sdk.fees.estimate` raises it instead of returning the relay minimum. **Changed:** `tx status` on mainnet fails (non-zero exit, `code: MAINNET_CONNECTION_DISABLED`) instead of exit 0 with `INSUFFICIENT_EVIDENCE` (`--no-observe` still takes no look); a mainnet `tx send` without `--yes` is refused, not asked to confirm; `escrow rescue-v1 prepare --network mainnet` gives `MAINNET_CONNECTION_DISABLED` (exit 3), as an alias does (was `MAINNET_BROADCAST_DISABLED`, exit 1). **Added:** `@hardkas/kaspa-rpc` `checkKaspaRpcHealth` / `waitForKaspaRpcReady` take `expectedNetworkId`; a mainnet network is refused before any connection, and the readiness wait returns that refusal at once.
- **Start path for new developers.** `docs/start/` gains "Build on your own simnet": install, an own rusty-kaspad by digest and a miner, quickstart (CLI and SDK), SilverScript deploy → spend and covenant genesis → transition, how to read receipts and levels, what works and where it was verified, and common errors. Every command was run as written against an own node with the packages installed from the release tarballs. Two pages that called simnet a simulation and coinbase maturity 100 blocks are corrected.

### Fixed after RC2 (ZK review: H1, H2, H3, H5 of the crypto review)
- **No complete mainnet ZK spend is built (H5). Breaking (SDK).** A ZK spend carries no signature: its signature script (journal hash, proof, redeem script) is the authorization, so `buildR0Groth16Transaction` with `networkId: "mainnet"` returned a complete transaction any tool could broadcast, with only the warning `ZK_MAINNET_BUILD_UNGUARDED`. It and `buildR0Groth16Plan` (and `sdk.zk.toccata.buildTransaction` / `buildPlan`) now throw `MAINNET_SIGNING_DISABLED` for every mainnet spelling (`mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet`, any case), before the scripts or the UTXO are read, as the L1 and covenant signers do. The warning code is gone. The CLI builds no ZK transaction. Offline address derivation was left unchanged here: `zk toccata build-scripts --address-network mainnet` still returned a lock's mainnet P2SH address; it is refused since step 4 of the surface audit (P37, below).
- **`verify-scripts` pins the RISC Zero verifier (H1).** `verifyR0Groth16Scripts` / `hardkas zk toccata verify-scripts` accepted a lock over any verifying key: a foreign lock with a trapdoor key and the right image id was `ok: true`. The key handed to `OpZkPrecompile` must now be `R0_GROTH16_COMPRESSED_VERIFICATION_KEY_HEX`, and the script must push the pinned control root and BN254 control id; otherwise `ZK_VERIFYING_KEY_NOT_PINNED` (or `_NOT_FOUND`), `ZK_CONTROL_ROOT_NOT_PINNED`, `ZK_CONTROL_ID_NOT_PINNED`, with `verifyingKeyPinned`, `controlRootPinned` and `controlIdPinned` in the result.
- **`consensusEnforced` by byte-exact reconstruction (H2).** It was inferred from the presence of introspection opcodes: `OpTxOutputCount` followed by `OP_DROP` passed, only the first output's script and amount were decoded, and the change was never read. The verifier now reads the image id, the outputs and the input limit back from the script, rebuilds it with the same builder `buildR0Groth16Scripts` uses (now one function) and compares the bytes (`redeemScriptCanonical`); only an identical output-bound lock over the pinned verifier is `consensusEnforced`, and only then are `enforces*` and `bound*` set, including the new `boundChangeSpk`, `boundChangeAmount`, `boundOutputCount` and `boundMaxInputSompi`. Anything else is `ZK_REDEEM_SCRIPT_NOT_CANONICAL`. New expectations `expectedChangeAddress` / `expectedChangeAmount` (CLI `--expected-change-address` / `--expected-change-amount`; `ZK_BOUND_CHANGE_SPK_MISMATCH`, `ZK_BOUND_CHANGE_AMOUNT_MISMATCH`, `ZK_BOUND_CHANGE_MISSING`). Expected outputs asked of a lock that binds none (proof-only) are `ZK_EXPECTED_BINDING_NOT_ENFORCED`; they used to pass vacuously. The `verify-scripts` help text changed (`docs/reference/cli*` regenerated).
- **Upstream crate named correctly (H3).** A comment in `toccata.ts`, the official RISC Zero fixture's README and the generated SDK page said there is no `kaspa-txscript-zk-sdk` package; the crate exists (2.1.0, crates.io). HardKAS does not use it: it uses the same builder compiled into kaspa-wasm.
- Tests: `packages/sdk/test/zk-crypto-review-h1-h2-h5.test.ts` and `packages/cli/test/zk-verify-scripts-pinning.test.ts`, red before these fixes. Their controls do not rest on the code under test: the official lock is the one rusty-kaspad v2.1.0 accepted a spend of (`evidence.json` `redeemScriptHash`), the pinned key, root and id are located in it byte by byte, the output-bound tail is assembled from opcode numbers, and the hostile scripts are byte edits of real ones.

### Fixed after the surface audit
- **Cheap cleanup (step 1: P27, P29, P30, P32, P33, P34, P43). Breaking (exports).** Two `exports` entries that resolved to nothing are gone: `@hardkas/kaspa-rpc/adapters` (an empty module since its re-exports were archived in 0.11; the build no longer emits `dist/adapters`) and the `"./*"` pattern of `@hardkas/query` (it pointed at `dist/*.js`, but the build emits only `dist/index.js`); `@hardkas/accounts/internal/wasm-rpc-serialization.js` works and stays. The three `console.log("[DEBUG] …")` lines in `LoadBalancedRpcProvider.getVirtualChainFromBlockV2` and the SDK's observer backend selection no longer print (the first printed an RPC payload); the `getVirtualChainFromBlockV2` methods stay, because the QRY-03 qualification gate and a lab call them, and the SDK README no longer says the observer uses them (it reads `getVirtualChainFromBlock`). `env check` (and `doctor`'s environment check) now knows `HARDKAS_DEV_SERVER_AUTOSIGN` (a policy warning when `1`), `HARDKAS_DEV_SERVER_URL` (tests), `IGRA_RPC_URL` and the obsolete `HARDKAS_EXPERIMENTAL_L2` (`obsolete: true` in the JSON); the `HARDKAS_DEV_SERVER_` prefix is no longer exempt, so a misspelt dev-server variable is `ENV_UNKNOWN_VARIABLE` (exit 2) instead of passing. `HARDKAS_NETWORK` is described as what it is (set by `hardkas test` and `hardkas run`; no package reads it), and the dev server's `POST /mine` loses its always-true `=== "simnet" || true` check with its behaviour unchanged. Unreachable code removed, each file with its consumers checked: `cli/src/commands/bridge.ts` (imported, never registered since 0.12.0-rc.12) with its runner, `cli/src/commands/dev-server.ts` and `runDevServerToken`, the six `accounts-real-{balance,import,list,remove,show,utxos}-runner.ts` that only tests imported (their test removed; the isolation flow keeps `accounts real init`), and `sdk/src/pending-spends.ts`; `testing/src/{fuzzing,utxo-fuzzer}.ts`, which nothing published imported, moved to `packages/testing/test/`. Docs: the impossible deep import and the wrong `@hardkas/client` / `HardkasProvider` description (`docs/reference/client.md`, `docs/start/installation.md`, `docs/guides/sdk-wallet.md`), and the simulated ledger (`network: "simulated"`, `@hardkas/localnet`) told apart from `@hardkas/simulator` in `what-works.md`, `build-on-simnet.md`, `limitations.md` (the PSKT bridge's v1 fields) and the landing page's DAG section (no GHOSTDAG runs on that path).
- **Honest results (step 2: P8–P14, P17–P19). Breaking (JSON output, exit codes, an option's short flag, SDK and artifact types).** No command says OK, verified, schema-valid or consensus-validated without the evidence for it. `rpc compare` with no node reachable is `ok:false`, exit 1, `MULTINODE_NO_NODE_REACHABLE`, naming each node and why (it was `ok:true`, exit 0); with nodes answering the report is unchanged. `lock clear` exits 1 with `LOCK_CLEAR_NOT_CONFIRMED` when the confirmation is declined or stdin ends (it returned exit 0; a confirmation prompt that reaches EOF is now a refusal everywhere instead of a promise that never settled). The five `query dag` views fail with `DAG_DATA_UNAVAILABLE` (exit 1, `status: "NO_DATA"`) instead of an empty `ok:true` answer: they read `.hardkas/state.json`, which no command writes (the simulated ledger's DAG in `localnet.json` holds no transactions, so it is not used); `capabilities` no longer reports `ghostdagSimulation` or `dagConflictResolution` (both keys removed from `HardkasCapabilities`). `programmability inspect|verify` results carry `artifactEvidence: { realNodeEvidence: "NOT_ESTABLISHED" }` instead of the product's constant claims, so a freshly compiled record no longer reads as node evidence; the claims stay in `programmability capabilities` and the corpus report. `artifact create` writes `schemaValidation: "NOT_VALIDATED"` instead of a fixed `schemaValid: true` (its content hash changes accordingly). `localnet snapshot create --consensus-validated` is refused as a usage error (`SNAPSHOT_CONSENSUS_VALIDATION_UNSUPPORTED`, exit 2) and `createSnapshot` refuses that scope for every caller. `query replay divergences|invariants` are labelled static analysis (envelope `analysis`; the invariant fields are now `contentHashMatches`, `stateHashesPresent`, `stateChangeMatchesStatus`, `utxoCountsNonZero`, with `analysis: "static"`), and the fee check is the node's relay minimum on the compute mass of the receipt's plan (`planRelayMinimum`, new in `@hardkas/artifacts`) instead of `fee > 10 × mass`, which flagged every payment at the standard rate. `-h` is the help again in `simulator start` and `sandbox` (the host is `-H, --host`); `init` writes and prints `HARDKAS_VERSION`. Options that change nothing are named on stderr (`OPTION_NO_EFFECT`) and in the JSON envelope (`noEffectOptions`) when given, never removed: `tx plan|sign|send --wait-lock/--lock-timeout`, `tx sign --allow-mainnet-signing` and `accounts consolidate --allow-mainnet` (mainnet stays blocked), `init --template/--accounts`, `up --json`, `localnet start --detached`, `localnet fork --json`, `session create --json`, `node logs --follow`, `test --watch/--mass-*`, `chaos --isolate/--profile` and `chaos replay --isolate`; `dag simulate-reorg --depth` that is not a whole number is a usage error (`DAG_DEPTH_INVALID`).

- **Data protection (step 3: P1, P2, P3, P5, P20, and the last schema verdict of step 2). Breaking (CLI behaviour and options, JSON output, an environment variable made obsolete).** No command loses a configuration, a backup, an account entry or a file outside a directory it created. `query artifacts inspect` (and the explanations of `query artifacts list --explain`) report `integrity.schemaValid` only when the artifact parses with the schema the artifact schema registry holds for it, the one `hardkas verify` applies (`validateArtifactSchema` and `artifactSchemaValidatorFor`, new in `@hardkas/artifacts`), with `schemaValidation: VALID | INVALID | NOT_VALIDATED` beside it; a known schema name no longer makes an artifact schema-valid, and `list --explain` no longer states a fixed hash match. `config init`, `config repair` and `dev init` write a config that imports nothing (the old templates imported `@hardkas/config`, which a project does not depend on, so none of them loaded) and load it before keeping it; an existing `hardkas.config.*` of any name is never shadowed by a new `hardkas.config.ts`; `config init --force` copies the original to a backup first; a backup never overwrites another file (`.backup`, then `.backup.1`, …), so `config repair` run twice keeps the user's original (the second run used to overwrite `.backup` with its own template); `config repair` repairs the config the loader reads, whatever its name; `config init` no longer pre-declares `alice` (DEF-2). `accounts real init --force` refuses a store that holds accounts (`REAL_ACCOUNT_STORE_NOT_EMPTY`, nothing changed) unless the new `--discard-accounts` confirms it, and copies every store it replaces to a backup first (it emptied the store silently, with no copy); a second init without `--force` is the typed `REAL_ACCOUNT_STORE_EXISTS`. `chaos` and `chaos replay` run in a new directory of their own under the OS temp dir and delete only the workspace they created there; the reports stay in `<run dir>/reports` (they deleted `./.hardkas-chaos` and `./.hardkas-chaos-workspace` in the current directory without asking, and their actors ran inside the user's project); `--unsafe-current-dir`, `--force-ci-chaos` and `--force-chaos-destructive` have no effect (`OPTION_NO_EFFECT`: the current-directory mode never ran) and `HARDKAS_ALLOW_UNSAFE_CHAOS` is obsolete. `torture matrix` and `torture replay` run their cases in a temporary directory of their own (they deleted `.hardkas/telemetry/telemetry.jsonl` and pre-cleaned `.tmp/<case>` directories in the current directory); the telemetry stream is appended to and never cleared, the heatmap reads only the run's own events, and the report stays at `.hardkas/reports/torture-<seed>.json`, so CI's call and upload are unchanged. `dev tx send` sends: it applies the confirmation policy of `tx send` (none on the simulated ledger or a local simnet), so on those targets it plans, signs and sends, and on the simulated ledger it says "executed on the simulated ledger", never "submitted" (it failed on every run with `TX_SEND_NOT_EXECUTED`); any other target is refused with `DEV_TX_SEND_NETWORK_NOT_LOCAL` (exit 3) before anything is planned, naming `hardkas tx send … --yes`; `status` suggests it only for those targets. `verify-semantics` keeps refusing (`VERIFY_SEMANTICS_UNSUPPORTED`): its help now says so, `--ci-mode` is a named no-effect option, the refusal names `hardkas verify`, and the landing page no longer presents it as the cross-subsystem check.

- **Security closures (step 4: P36, P37, P38 with P35, P39). Breaking (CLI behaviour, options' effect, SDK, dev-server HTTP API).** While mainnet is locked down, no path of these four makes a mainnet key, a mainnet lock or a server-side signature off the local worlds, and `node start` runs only a pinned image; every refusal comes before anything is read, written or started. `accounts real generate` and `accounts real import` refuse a mainnet network in any spelling (`mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet`, any case; `--network MAINNET` and `kaspa` used to produce a mainnet key), a config entry that declares one (an alias such as `prod`) and, on import, a mainnet address (`kaspa:`, which named mainnet by itself), with `MAINNET_SIGNING_DISABLED` (exit 1), before any key or password is read: Kaspa's sighash does not commit to the network, so a mainnet key in the store could sign a manipulated plan. No `HARDKAS_*` variable lifts it; existing accounts and keystores are untouched; `PLAINTEXT_MAINNET_FORBIDDEN` stays behind it. `zk toccata build-scripts --address-network` accepts `testnet-10` only: every mainnet spelling is `MAINNET_SIGNING_DISABLED` (exit 1, before the receipt is read), and so is a `--payout-address` or `--change-address` of mainnet; `buildR0Groth16Scripts` (and `sdk.zk.toccata.buildScripts`) throws the same for a mainnet `addressNetworks` entry or a bound address of mainnet, so no mainnet P2SH address and no signature script (the authorization of a ZK spend) is returned. The dev-server signs with its own accounts for an HTTP client (`POST /api/tx/send` with `allowDevAutoSign`, and now `POST /api/tx/sign` too, for the server's network and for every network the client's plan names) only when its environment sets `HARDKAS_DEV_SERVER_AUTOSIGN=1` (off by default: the simulated ledger and simnet auto-signed for any client before), and then only on the simulated ledger or a local simnet (declared simnet, loopback node endpoint); testnet-10, devnet and mainnet are `DEV_AUTOSIGN_NOT_ALLOWED` before anything is planned (with the variable set it signed on testnet-10), and mainnet is recognised in every spelling and alias (P35: the checks compared with the literal `"mainnet"`, so `kaspa-mainnet` reached the planner). `env check` describes and warns about the variable accordingly. `node start` runs only an image pinned by digest (`<repository>[:tag]@sha256:<64 hex>`), from `--image` or from `HARDKAS_KASPAD_IMAGE`: otherwise `NODE_IMAGE_DIGEST_REQUIRED` (exit 2) before the lock or Docker is touched (a tag used to run, and `--allow-floating-image` even allowed `:latest`); `--allow-floating-image` has no effect (`OPTION_NO_EFFECT`). The help of the options involved changed (`docs/reference/cli*` regenerated). Tests: `accounts-real-mainnet-p36`, `zk-build-scripts-mainnet-p37` (CLI and SDK), `dev-autosign-p38`, `node-start-image-digest-p39`, hermetic (mocks, a recording fake `docker`, no network).

- **Pre-release round (owner order, 2026-11-10): the publish set and two evasion routes of step 4. Breaking (publishing, dev-server HTTP API, CLI behaviour).**
  - **Publishing. Breaking:** `@hardkas/client`, `@hardkas/react`, `@hardkas/wallet-adapter`, `@hardkas/simulator-adapters`, `@hardkas/plugin-local-indexer`, `@hardkas/plugin-rpc-backend`, `@hardkas/sync-daemon` and `@hardkas/storage-postgres` are `private`: no published package depends on them (the surface audit's inventory, §1.1 and §1.4; `@hardkas/client` also cannot send the dev server's access token). This release publishes no version of them, so it publishes 22 packages instead of 30. They stay workspace packages, and the monorepo's labs, reference apps and showcase apps keep using them. `docs/status/versioning.md` lists them under "Not published" with the reason for each; `l1-core-1-b5-publish-set.test.ts` and `pnpm version:check` pin the 22, `scripts/check-release-tarballs.mjs` refuses to pack any of the 8 (`MUST_BE_PRIVATE`), the packaging smoke checks none was packed, and their READMEs open with "Not published in this release.". `docs/start/installation.md` no longer recommends `@hardkas/client` or `@hardkas/react`; the published READMEs of `@hardkas/sdk`, `@hardkas/dev-server` and `@hardkas/jobs`, the capability matrix, the apps/docs package map and architecture pages and the landing page say they are not published.
  - **Dev-server escrow routes. Breaking (HTTP API):** `POST /api/escrows/:id/fund` (the buyer's development account signs the funding) and `POST /api/escrows/:id/sign` (a role's development account signs the spend) signed with the server's own accounts for any HTTP client without `HARDKAS_DEV_SERVER_AUTOSIGN`. They now take the same server decision as `POST /api/tx/send` and `/api/tx/sign` (P38), through the same function (`serverAllowsDevAutoSign`, moved unchanged to `dev-server/src/routes/dev-autosign.ts` and re-exported by `dapp-tx.ts`): off by default, opened only by `HARDKAS_DEV_SERVER_AUTOSIGN=1` in the server's environment, and then only on a local simnet (these routes always use the canonical localnet as simnet). Without it they answer HTTP 403 `DEV_AUTOSIGN_NOT_ALLOWED` before the escrow record, any account or key is read and before the node is contacted. `env check` describes the variable accordingly. Test: `dev-server/test/escrow-autosign-route-f.test.ts` (refusal, every value but `1`, an unknown id, and a funding sent once with the variable); the escrow route tests set the variable.
  - **`kaspa wallet create` on mainnet. Breaking (CLI):** `kaspa wallet create --network mainnet --show-private-key` generated and printed a mainnet private key with its `privateKeyEnv` snippet. Like `accounts real generate|import` (P36), it now refuses every mainnet spelling (`mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet`, any case) and every config entry that declares one (an alias such as `prod`) with `MAINNET_SIGNING_DISABLED` (exit 1), with or without `--show-private-key`, in JSON mode too, before the key generator runs and before the key-output choice (`WALLET_KEY_OUTPUT_REQUIRED`, whose ways out are refused on mainnet as well): no key, no address, nothing written. No `HARDKAS_*` variable lifts it; simnet and testnet-10 are unchanged. The help of `--network` changed (`docs/reference/cli*` regenerated). Test: `cli/test/kaspa-wallet-create-mainnet.test.ts`; `secret-surface-2` and `secret-surface-2-wallet-create` now show the key-output contract on simnet and testnet-10.

### Known open items
- v0 payments commit storage mass 0 and the node replaces it with the value HardKAS computes; the format is kept for compatibility (pinned by vectors).
- HardKAS cannot build an absolute lock time (CLTV) and does not spend from ECDSA addresses (refused with a code; proposal only).
- `sdk.wallet.open` (simnet-only development facade) sends without checking sync; the CLI and `tx.send` do.
- On a public testnet, `tx plan` does not ask for the public-network opt-in that `tx send` and `tx status` require. (Mainnet reads, the other half of this item, are closed: see Breaking, "Mainnet total lockdown".)
- An unreachable node is reported with different codes by different commands (none invents state).
- Mainnet refusals share their typed code, but not their exit code: 1 for `tx *`, `run` and `localnet fork`, 2 for Silver, 3 for `escrow`. The SDK's `Hardkas.open({ network: "kaspa" })` is `UNKNOWN_NETWORK`, not a mainnet code (it is refused either way).
- The `README.md` and `LICENSE` in the tarballs keep the checkout's line endings (the repository has no `.gitattributes`): packed on Windows they are CRLF.
- `pnpm lint` passes with warnings and is not a CI gate yet.
- `@hardkas/pskt-native` is on hold and not published: its binary is built from rusty-kaspa 2.0.1 crates, ships for win32-x64 only, has an empty `index.d.ts`, and its signer is permissive (HK-13). It comes with no guarantee ([limitations](docs/status/limitations.md#hardkaspskt-native-is-on-hold)).
- ZK: the off-chain (snarkjs) and on-chain (arkworks) verifiers differ; `bn254.ts` and the output binding still need an external cryptographic review. snarkjs is an optional peer dependency now; whoever installs it takes on its GPL-3.0 tree.
- ZK: a lock's script public key does not depend on the network, so whoever encodes it as a mainnet address offline can fund a lock HardKAS built for simnet or testnet-10 on mainnet. HardKAS builds no mainnet address, signature script or spend of it (P37, H5).
- Mainnet keys outside the CLI's key commands (found by the step 4 evasion review; none signs or sends, every signing and broadcast path refuses mainnet): a `hardkas.config.ts` account may still declare a `kaspa:` address with `privateKeyEnv` or a key; the `@hardkas/accounts` library still generates or imports a mainnet key when called directly (`KaspaSdkKeyGenerator`, `KeystoreManager.createEncryptedKeystore`, `importRealDevAccount`); and a key is not bound to a network (G6: imported with its `kaspatest:` or `kaspasim:` address it cannot be told apart).
- `sdk.node.start()` and `DockerKaspadRunner` still accept a `HARDKAS_KASPAD_IMAGE` without a digest; the digest rule covers `hardkas node start` (P39).

### Preserved Evidence
- Previous release reports, qualification records and captured corpus artifacts retain their original version identities.
- The merchant-compatibility results of 2026-11-03/04 stay in the repository, marked as invalid evidence, until the owner authorizes their removal.

## [0.12.0-rc.29] - 2026-10-25 - Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.28` to `0.12.0-rc.29`.
- `0.12.0-rc.28` on npm was packed from stale build outputs and does not carry the code of its release commit; `0.12.0-rc.29` is the same source, published from a clean build.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.

### Preserved Evidence
- `0.12.0-rc.28` records (the earlier CHANGELOG sections) remain historical and are not rewritten as `0.12.0-rc.29`.

## [0.12.0-rc.28] - 2026-10-24 - Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.27` to `0.12.0-rc.28`.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- Preserved historical rc.27 records while creating rc.28 release surfaces.

### Preserved Evidence
- `0.12.0-rc.27` records (the earlier CHANGELOG sections and captured test records) remain historical and are not rewritten as `0.12.0-rc.28`.

## [0.12.0-rc.27] - 2026-10-07 - Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.26` to `0.12.0-rc.27`.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- Preserved historical rc.26 audit and tarball evidence while creating rc.27 release surfaces.

### Preserved Evidence
- `0.12.0-rc.26` audit and tarball evidence remain historical records and are not rewritten as `0.12.0-rc.27`.

## [0.12.0-rc.26] - 2026-09-29 - Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.25` to `0.12.0-rc.26`.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- Preserved historical rc.25 release validation and audit evidence while creating rc.26 release validation surfaces.

### Preserved Evidence
- `0.12.0-rc.25` release validation and audit evidence remain historical records and are not rewritten as `0.12.0-rc.26`.

## [0.12.0-rc.25] - 2026-09-28 - Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.24` to `0.12.0-rc.25`.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- Preserved historical rc.24 release validation and audit evidence while creating rc.25 release validation surfaces.

### Preserved Evidence
- `0.12.0-rc.24` release validation and audit evidence remain historical records and are not rewritten as `0.12.0-rc.25`.

## [0.12.0-rc.24] - 2026-09-28 - Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.23` to `0.12.0-rc.24`.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- Preserved historical rc.23 release validation and audit evidence while creating rc.24 release validation surfaces.

### Preserved Evidence
- `0.12.0-rc.23` release validation and audit evidence remain historical records and are not rewritten as `0.12.0-rc.24`.

## [0.12.0-rc.23] - 2026-09-17 — Coordinated Release Identity Refresh

### Fixed
- Promoted the coordinated release-set identity from `0.12.0-rc.22` to `0.12.0-rc.23`.
- Kept the scaffold invariant intact: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- Updated programmability corpus expectations now that the experimental vProgs inspect-only surface verifies successfully.

### Preserved Evidence
- `0.12.0-rc.22` release validation and audit evidence remain historical records and are not rewritten as `0.12.0-rc.23`.

## [0.12.0-rc.22] - 2026-09-16 — Scaffold Version Coherence Remediation

### Fixed
- Enforced the scaffold release invariant: `CLI release X -> scaffolded @hardkas/* dependencies = exact X`.
- `hardkas init` and template-based scaffolds now derive `@hardkas/*` dependency versions from the installed `@hardkas/cli` package version instead of emitting mutable npm dist-tags.
- Static templates now use a non-installable placeholder for `@hardkas/*` dependencies and are normalized by the scaffolder at generation time.

### Preserved Evidence
- The external-consumer qualification finding for `0.12.0-rc.21` remains historical evidence and is not rewritten as `0.12.0-rc.22`.

## [0.12.0-rc.21] - 2026-06-29 — The First Local-First Application Runtime
> **Notice:** `0.11.0-alpha` was published partially due to a registry collision and has been superseded by `0.12.0-rc.21`. `0.12.0-rc.21` is the official release.

### Migration Note 0.12.0-rc.21
**Strict Separation of Concerns in the TX Pipeline:**
The `tx.send` method no longer implicitly handles partial plan objects to enforce deterministic evidence paths.

**Incorrect (0.10.x):**
```ts
const receipt = await hardkas.tx.send({
  from: "dev-0",
  to: receiverAddr,
  amountSompi: "100000000"
});
```

**Correct (0.12.0-rc.21):**
```ts
// 1. Explicitly request the plan with strong typing (BigInt)
const plan = await hardkas.tx.plan({
    from: "dev-0",
    to: receiverAddr,
    amount: 100000000n // using native BigInt
});

// 2. Firm deterministic signatures
const signedArtifact = await hardkas.tx.sign(plan);

// 3. Broadcast the signed payload
const receipt = await hardkas.tx.send(signedArtifact);
```

### Added
- **Backend Plugin Architecture**: Introduced `@hardkas/plugin-rpc-backend` (V1) to transparently connect `IndexerToolkit` to real Docker `simnet` and `testnet` nodes without altering the SDK facade.
- **Native BigInt Standardization**: All monetary values (balances, fees, amounts) and consensus values (blue scores) are now strongly typed as `bigint` across all Toolkits to eliminate floating-point imprecision.
- **Performance Baselines**: Comprehensive benchmarking (`tinybench` via `vitest bench`) established for massive DAG ingestion (50k blocks), UTXO consolidations (50k outputs), and Jobs throughput (>5M ops/sec).
- **DX & Documentation**: Completely revamped onboarding with `ZERO_TO_APP_WALKTHROUGH.md` and explicit `known-limitations.md`. `hardkas init` templates now correctly use the `bigint` standards.

### Fixed
- Fixed WebSocket drop errors on Windows Docker environments by ensuring safe fallback behavior in the RPC backend loop.
- Ensured snapshots capture clear metadata stubs when utilizing an external RPC backend where complete DAG cloning isn't feasible.

### Validated
- Full gauntlet (build, test, docs, templates, packaging) successfully verified across 36 internal workspace packages.
- Docker long-run continuous stress tests confirmed no major heap leaks in local orchestrations.

## [0.12.0-rc.21] - 2026-06-27 — Toolkit Baseline
### Added
- `@hardkas/toolkit` — High-level facade: WalletToolkit, PaymentToolkit, IndexerToolkit, JobsToolkit.
- `@hardkas/jobs` — Local-first job runner with progress, checkpoints, and retry (no Redis/BullMQ).
- `DomainStoreJson<T>` in `@hardkas/query-store` — Generic domain persistence primitive.
- `InvoiceStoreJson` in `@hardkas/toolkit/stores` — Domain-aware invoice persistence.
- Official templates: `wallet-backend`, `merchant-checkout`, `payment-service`, `full-stack-demo`.
- Builder Book v2: 8 chapters following the real development journey.
- API examples in `docs/examples/api/` for all four Toolkits.
- `API_SURFACE_TOOLKIT_BASELINE.md` — Public API snapshot for future compatibility tracking.

### Fixed
- Coverage infra ENOENT: `coverage/internal/.tmp/` now pre-created in `vitest.config.ts`.
- `docs:verify-book` preflight check ensures `pnpm build` ran before executing book blocks.

### Validated
- Labs 01–09.5 validated the complete SDK lifecycle.
- Full release gauntlet (build, test, docs, templates, packaging) passes with exit 0.

## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.


## [0.12.0-rc.21] - 2026-06-26
### Added
- P24 API Freeze definitions for public, experimental, and deprecated surfaces.
- Strict verifier gates for ecosystem templates.

### Changed
- Bumbed all package versions to 0.12.0-rc.21.
- Enforced strict artifact verification and encryption references (`keystoreRef`).

### Removed
- Legacy plaintext keystore support.

# HardKAS 0.12.0-rc.21 Release Notes

**Status:** `LOCAL_FIRST_DEVELOPER_RUNTIME_HARDENED` (Release Candidate)

This release concludes a major phase of local-first developer runtime hardening (P1 through P6). The goal of this phase was to ensure that developers have a deterministic, reproducible, and secure experience when building Kaspa-native applications locally against a simulated docker node (Toccata).

We explicitly do **NOT** claim `PRODUCTION_READY`, `TESTNET_READY`, `MAINNET_READY`, `L2_READY`, or `BRIDGE_READY`. Those networks remain `BLOCKED_BY_POLICY` for the happy path. 

## Milestones Achieved

- **P1: JSON Normalization & Mode Labels**
  All CLI outputs are now strictly JSON-compliant. A reality mode label (`SIMULATED`, `LOCAL_DOCKER`, etc.) is guaranteed on all outputs so orchestrators know the precise execution context.
- **P2: Capability Matrix & Documentation**
  Explicit tracking of what HardKAS can do, what modes are supported, and crucially, what is *not* claimed. The documentation boundaries are now clear.
- **P3: Localnet Funding UX**
  Implemented safe local-first shadow identities (`alice.localnet`). Developers can now smoothly fund accounts against the local Docker instance (`localnet fund alice`) without mutating or risking their primary Kaspa keystores.
- **P4: Reality Labels Across Transactions**
  Strict isolation between simulated transactions and real local docker transactions. Developers always know exactly where a transaction was planned, signed, and broadcasted.
- **P5: E2E Docker TX Lifecycle**
  A complete and fully verified transaction lifecycle against the Toccata localnet Docker container. From starting the network to funding, planning, signing, sending, querying the balance, and tearing down safely.
- **P6: Reproducible Install & Recovery**
  Hardened the system against sudden failures. The system cleanly manages state via a query store and correctly recovers gracefully from abrupt container terminations. Key handling enforces strict `0600` file permissions and redacts secrets from all JSON logs to prevent leakage in CI pipelines. 
- **P7: Version Boundary Alignment**
  A synchronized `0.12.0-rc.21` version line across all packages, generated capabilities schemas, CLI help menus, and documentation.

## Core Commitments
If you are building locally, HardKAS provides a safe and deterministic sandbox. If you are aiming for Mainnet or Testnet, those flows require custom guards and are deliberately outside the standard developer workflow provided by this release.


# Changelog

All notable changes to HardKAS will be documented in this file.

## 0.12.0-rc.21 - Deployed & Builder-Ready - 2026-06-11

HardKAS `0.12.0-rc.21` has successfully passed the Extreme Builder Gauntlet. This release marks our transition from raw engineering pipelines into a fully usable **Builder Layer** experience for Kaspa.

### Key Highlights
- **100% External Consumer Validation**: This release was completely verified from outside the monorepo, consuming the actual NPM registry packages.
- **Robust Localnet & Docker Integration**: Flawless detached node lifecycle (`hardkas localnet start --toccata --detached`), auto-funding (`hardkas localnet fund`), and tx simulation.
- **Query Store Safety**: The query store backend now aggressively blocks any unsafe local mutations.
- **Dev-Server Auth**: The dashboard local API is secured via bearer tokens (`dev-server token --json`) and enforces strict host validations.
- **Zero Raw Exceptions**: The entire CLI and SDK surfaces guarantee clear, structured error codes with deterministic JSON outputs.

### Fixes & Refinements since 0.9.3
- Addressed all CLI frictions reported during dogfooding.
- Ensured trailing whitespaces and strict semantic consistency across `vProgs` and `ZK` corpus boundaries.
- Upgraded testing harnesses to guarantee no forbidden protocol claims leak into the `alpha` CLI output.

## 0.12.0-rc.21 - CI Fixes + Query-Store SQL Repair - 2026-06-11

TypeScript typecheck fixes across CLI silver commands and query-store SQL
parameter binding. No new features, no protocol claim expansion.

Fixes:
- `HardkasCliError` options now accept `cause?: unknown` (runners fix)
- `silver.ts`, `silver-lifecycle.ts`, `silver-discovery.ts`: TS errors resolved
  (dead code, `createTransaction` 7-arg signature, `requestRaw` private cast,
  `provider` not in `HardkasOptions`, nullish guards)
- `tx.ts`: `writeLine()` → `writeLine("")`
- `query-store/indexer.ts`, `backend.ts`: `HardkasSchemas.*` in SQL strings
  replaced with `?` parameterized queries
- `core/test/registry.test.ts`: circular `@hardkas/artifacts` import removed
- Golden `queryResultHash` updated to reflect correct `findTraces` output

### Release Discipline Fixes
- `bump-version.mjs` must not rewrite golden corpus fixtures or cryptographic artifact JSON.
- Golden corpus artifacts remain content-addressed and version-stable unless an intentional hash migration is documented.
- Gauntlet/test workspaces must generate their own `hardkas.config.ts` to avoid accidental parent-directory configuration discovery.

### Final Audit State
- `DEEP_AUDIT_COMPLETED`
- `DOGFOODING_FINDINGS_TRIAGED`
- `DOGFOODING_MINOR_FIX_APPLIED`
- `DOGFOODING_REGRESSION_TESTS_READY`
- `FULL_LOCAL_GAUNTLET_PASS`
- `POSTRELEASE_BREAK_PASS`
- `GIT_DIFF_CHECK_PASS`
- `HARDKAS_0_9_3_ALPHA_DOGFOOD_READY`

## 0.9.1-alpha - SDK Parity + Programmability Builder Surface - 2026-06-10

### SDK Parity

`0.9.1-alpha` is a developer-experience patch for the previous Toccata
local-first baseline. It does not add mainnet, testnet, new protocol claims, or
VM/consensus equivalence.

Added SDK parity surfaces:

- `await hardkas.capabilities()`
- `await hardkas.localnet.status({ profile: "toccata-v2" })`
- `await hardkas.localnet.start({ profile })`
- `await hardkas.localnet.fund("alice", { profile })`
- `await hardkas.corpus.verify("fixtures/toccata-v2/silver")`
- `await hardkas.silver.compile({ file })`
- `await hardkas.silver.deployPlan({ artifact, from })`
- `await hardkas.silver.deploy({ artifact })`
- `await hardkas.silver.spendPlan({ receipt, args, to })`
- `await hardkas.silver.spend({ artifact })`
- `await hardkas.silver.simulate.deploy(...)`
- `await hardkas.silver.simulate.spend(...)`
- `await hardkas.silver.compare(...)`

### Boundaries Kept

- `artifactCoherence`: READY_MATCH
- `runtimeOutcome`: PARTIAL
- `vmConsensusEquivalence`: NOT_CLAIMED
- `mainnet`: BLOCKED_BY_POLICY

SDK Toccata Docker funding/start and real Silver RPC deploy/spend remain bounded
in `0.9.1-alpha`; the SDK returns explicit unsupported statuses/errors for
those host-runtime actions instead of pretending consensus or Docker control
parity. CLI/localnet remains the certified path for Docker Toccata real
lifecycle execution.

SDK real Silver RPC/Docker execution remains explicitly unsupported in
`0.9.1-alpha` via `SDK_SILVER_REAL_LIFECYCLE_UNSUPPORTED`; certified real
lifecycle execution remains CLI/localnet bounded.

### Programmability Builder Surface

Added a local-only programmability builder surface with SDK parity. It covers
SilverScript builder workflows, ZK corpus fixture coherence, and vProgs artifact
inspection. It does not add stable protocol/runtime claims.

Added CLI surfaces:

- `hardkas zk capabilities --json`
- `hardkas zk proof inspect <path> --json`
- `hardkas zk proof verify-local <path> --json`
- `hardkas zk corpus verify fixtures/toccata-v2/zk --json`
- `hardkas vprogs capabilities --json`
- `hardkas vprogs status --json`
- `hardkas vprogs inspect <artifact> --json`
- `hardkas programmability capabilities --json`
- `hardkas programmability corpus verify fixtures/toccata-v2 --json`
- `hardkas programmability inspect <path> --kind silver|zk|vprog --json`
- `hardkas programmability app plan --kind full-lab --json`

Added SDK surfaces:

- `await hardkas.zk.capabilities()`
- `await hardkas.zk.proof.inspect(path)`
- `await hardkas.zk.proof.verifyLocal(path)`
- `await hardkas.zk.corpus.verify(path)`
- `await hardkas.vprogs.capabilities()`
- `await hardkas.vprogs.status()`
- `await hardkas.vprogs.inspect(path)`
- `await hardkas.programmability.capabilities()`
- `await hardkas.programmability.corpus.verify({ path })`
- `await hardkas.programmability.inspect({ kind, path })`
- `await hardkas.programmability.app.plan({ kind })`

Added fixtures and scripts:

- `fixtures/toccata-v2/zk` with Groth16 fixture-coherence corpus and RISC0
  inspect-only corpus.
- `fixtures/toccata-v2/vprogs/inspect-only-artifact.json`.
- `pnpm zk:corpus`.
- `pnpm vprogs:check`.
- `pnpm programmability:corpus`.
- `pnpm programmability:examples`.
- `pnpm programmability:templates`.
- `pnpm programmability:surface`.

Builder surface boundaries:

- SilverScript builder status is `SILVERSCRIPT_BUILDER_READY`.
- ZK corpus status is `ZK_CORPUS_SURFACE_READY`.
- Groth16 verification is local fixture coherence only, not a production
  cryptographic setup or on-chain verifier claim.
- RISC0 local verification returns
  `RISC0_LOCAL_VERIFICATION_NOT_IMPLEMENTED` /
  `RISC0_VERIFIER_UNAVAILABLE` in 0.9.1-alpha.
- vProgs artifact inspection status is `VPROGS_INSPECT_SURFACE_READY`.
- `ZK_ONCHAIN_VERIFICATION_NOT_CLAIMED`.
- `VPROGS_STABLE_API_NOT_CLAIMED`.
- No mainnet, bridge, trustless exit, full vProgs runtime, or VM/consensus
  equivalence claim is added.

### Validation

- SDK parity tests added for capabilities, localnet status, corpus verify, and
  Silver planning/simulation/compare.
- `pnpm postrelease:break` reports CLI/SDK parity PASS for capabilities,
  localnet status, accounts list, corpus verify, and Silver high-level
  planning/simulation/compare.
- No new mainnet, custody, VM simulation, consensus validation, or trustless
  bridge claim is made.

## 0.9.0-alpha - Toccata Local-First Baseline - 2026-06-09

### Toccata v2 Localnet Baseline

HardKAS 0.9.0-alpha includes a normalized Toccata v2 localnet baseline with
Docker simnet funding, real standard transaction lifecycle, real Silver OP_TRUE
deploy/spend, artifact-coherence simulator comparison, mainnet guard
enforcement, and a machine-verifiable golden corpus integrated into the Toccata
gauntlet.

Included:

- Normalized Toccata v2 localnet profile.
- Docker simnet funding fixture.
- Toccata miner/stratum companion integration.
- Standard tx lifecycle real gauntlet.
- SilverScript local OP_TRUE deploy/spend baseline.
- `pnpm gauntlet:toccata` as release gate.
- Mainnet guard remains enforced.

### Release Gates

- `pnpm build`: PASS
- `pnpm test`: PASS
- `pnpm corpus:toccata`: PASS
- `pnpm gauntlet:toccata`: PASS
- CLI tests: 157 PASS
- `git diff --check`: PASS

### Silver/Toccata Simulator Claims

- `artifactCoherence`: READY_MATCH
- `runtimeOutcome`: PARTIAL
- `vmConsensusEquivalence`: NOT_CLAIMED
- `mainnet`: BLOCKED_BY_POLICY

`silver simulate compare` now supports `artifact-coherence`,
`runtime-outcome`, and `strict` modes. The default `artifact-coherence` mode
reports `SILVERSCRIPT_SIMULATION_MATCH` for the golden OP_TRUE flow while
preserving `PARTIAL_VM_SIMULATION` as an explicit known limitation. Full Kaspa
VM or consensus equivalence is not claimed.

Known limitations:

- Runtime outcome simulation is `PARTIAL`.
- Full VM/consensus equivalence is `NOT_CLAIMED`.
- Strict compare may still show runtime identifier drift.
- Mainnet remains `BLOCKED_BY_POLICY`.

### Golden Corpus

- Added a verified OP_TRUE Silver/Toccata corpus under
  `fixtures/toccata-v2/silver/op-true`.
- Added a verified failure corpus under `fixtures/toccata-v2/silver/failures`.
- Added `hardkas corpus verify <path> --json`.
- Added `pnpm corpus:toccata`.
- Integrated corpus verification into `pnpm gauntlet:toccata`.

## [v0.7.7-alpha] - 2026-06-01

### SDK Productization & DX Hardening

This release converts HardKAS from a pure CLI-first runtime into a fully consumable SDK, resolving key frictions identified during the Phase 6 and Phase 7 Gauntlets.

#### Public SDK Facade

- **`Hardkas.create()`**: New programmatic entrypoint for seamless developer orchestration.
- **`tx.*` API**: Added `plan()`, `sign()`, `send()`, and `status()` facade wrappers.
- **`accounts.*` API**: Added `list()`, `balance()`, and `fund()`.
- **`artifacts.*` API**: Added `list()` and `get()` for direct artifact access.

#### Developer Experience (DX)

- **Actionable Errors**: `tx.plan()` now intercepts `--amount 0` for value transfers and throws an actionable message regarding future anchoring capabilities.
- **Alias Resolution**: `--required-signers` now supports clean account aliases (e.g., `alice,bob`) instead of requiring full addresses.
- **Bridge Artifacts**: L2 bridge commands (`local plan` and `simulate`) now natively serialize and persist `hardkas.bridge.localPlan.v1` and `hardkas.bridge.localSimulation.v1` diagnostics, even in uninitialized workspaces.
- **CLI Discovery**: The auto-generated CLI surface documentation (`docs/reference/cli.generated.json`) now recursively parses Commander subcommands and exports `totalCommands` and `flatSurface`, providing accurate coverage tracking for testing pipelines.
- **Node Packaging**: Removed `workspace:*` constraints inside `@hardkas/sdk`, enabling flawless installation in external Node/React projects.

## [v0.7.6-alpha] - 2026-05-29

### Bug Bash & Canonicalization Hotfixes

This release focuses on strict bug fixes discovered during the Agentic E2E Gauntlet and hardening canonicalization rules.

#### Canonicalization (Strict Determinism)

- **Root Undefined Error**: `canonicalStringify(undefined)` now strictly throws an error instead of producing invalid JSON strings, preventing ambiguity at the artifact root.
- **Array Null Handling**: `undefined` values inside arrays are now safely converted to `null` to respect standard JSON serialization formats.
- **Property Omission**: Preserved the semantic exclusion of `undefined` properties in objects for backwards compatibility and correct hash generation.

#### Bug Bash Fixes

- **Workflow Offline/Simulated**: `workflow run` now correctly processes simulated networks offline with a `--timeout` flag, preventing eternal hangs when RPC is missing.
- **Replay Verify Paths**: `hardkas replay verify <path>` strictly respects arbitrary file or directory paths via `fs.statSync` rather than relying on relative magic resolution.
- **Local Accounts Balance**: `hardkas accounts balance --local` now cleanly reads balances directly from `LocalnetState` without querying an RPC node.
- **Dashboard Events**: Emitting `artifact.created` and `tx.confirmed` events during simulated transactions so the local Dashboard updates via SSE instantly.
- **Query SQL Guard**: Enforced SQLite backend checking in `query sql`, emitting actionable migration errors if the default filesystem backend is active.
- **WASM Keypair Errors**: Missing WASM core library (`@kaspa/core-lib`) in key generators now emits an explicit error instead of crashing silently.

## [v0.7.2-alpha] - 2026-05-27

### Stabilization & Refactor

This release focuses on cleaning, consolidating, versioning, and stabilizing the local-first runtime to prepare HardKAS for `0.7.2-alpha`. No new product architectures or fake executions were added. The focus remains on being a local-first, artifact-driven, deterministic, and replayable developer environment.

#### Version Alignment & Documentation

- **0.7.2-alpha:** Unified all package versions and references to `0.7.2-alpha`. Removed stale `0.6.1-alpha` and `0.7.0-CFC` references.
- **Honest Documentation:** Aggressively purged unsupported claims (e.g., "production ready", "trustless exit without ZK", "Kaspa L1 executes EVM"). Re-centered the messaging strictly around HardKAS being a "local-first reproducible Kaspa developer runtime."

#### Runtime Contract Freeze

- **Schema Versions:** Injected `schemaVersion` fields into all core runtime contracts (`hardkas.artifact.v1`, `hardkas.receipt.v1`, `hardkas.txPlan.v1`, etc.) to establish a stable structural baseline.
- **Backwards Compatibility:** Maintained compatibility for older workspaces without `schemaVersion`.

#### CLI Semantics

- **JSON Standardization:** Audited and tightened CLI commands in `--json` mode to guarantee pure, parsable JSON to `stdout` with no ANSI escapes.
- **Error Routing:** Enforced strict routing of warnings and diagnostic errors to `stderr` in JSON mode.
- **Exit Codes:** Ensured deterministic exit codes for invalid flags, missing arguments, and unsupported commands.

#### Artifacts & Corpus

- **Golden Corpus:** Populated `packages/testing/src/fixtures/golden/` with baseline JSON files representing minimum required fixtures to prevent semantic regressions.
- **Output Standardization:** Adjusted `hardkas artifact inspect`, `hardkas replay verify`, and `hardkas torture matrix` string outputs to be fully deterministic (`passed`, `diverged`, `unsupported`).

## [v0.5.6-alpha-rc.1] - 2026-05-22

### Architecture (P0 & P1 Series)

This release candidate consolidates HardKAS from a deterministic runtime into a deterministic runtime that can securely explain itself. The major focus was establishing state authority, observability, and robust introspection tooling.

#### P0: State Authority Consolidation

- **Filesystem as Primary Authority**: Removed SQLite as a state authority. SQLite now functions strictly as a projection/cache layer.
- **Deterministic State Boundaries**: Clarified state boundaries and ensured reproducible replay paths.
- **Unified Event Invalidation**: Consolidated the event invalidation lifecycle.

#### P1: Observability & Introspection

- **Event Timeline**: Added a comprehensive `EventsPage` dashboard for diagnosing state mutations and operations.
- **Provenance Graph**: Added a visual causal lineage tree (`ProvenanceGraph`) inside the dashboard to track the evolution of state via `lineageIds`.
- **Consistency Visibility**: Added deterministic debugging and visibility tooling to expose broken causality explicitly rather than hiding it.

#### P1.5: Runtime Introspection Hardening

- **Replay Honesty**: Upgraded transaction replay architecture to detect divergences between structural state, deterministic parameters (e.g. amounts, hashes), and runtime noise (e.g. timestamps).
- **Corrupted Artifact Handling**: Added a robust banner (`ArtifactCorruptedBanner`) to the dashboard ensuring corrupted state is never silently skipped or projected.
- **Strict Consistency Doctor**: Added the `--strict` and `--consistency` flags to `hardkas doctor` which actively validates filesystem invariance and halts operations if integrity is breached.

#### P1.6: Visual Regression Hardening

- **Playwright Suite**: Transitioned dashboard UI testing to Playwright with a full visual-regression baseline using deterministic mock fixtures (`pnpm test:visual:ci`).
- **Resilient Locators**: Stabilized visual tests with fallback logic and explicit states.

#### P1.7: Stabilization Burn-In

- **Burn-In Validation**: Performed deep verification of the snapshot/replay system to prove SQLite could be deterministically dropped and correctly re-derived from `.hardkas/artifacts`.
- **Noise vs Determinism Testing**: Validated `hardkas replay diff` successfully categorizing execution timestamp shifts as "Runtime Noise (Layer 3)" and mutation changes as "Deterministic Divergences (Layer 2)".
- **UI Render Stability**: Confirmed SSE reconnects and complex lineage trees render performantly.

### Breaking Changes

- **SQLite Projection Purge**: Because SQLite is no longer authoritative, running `hardkas query store rebuild` or a `snapshot replay` will forcibly truncate the SQLite cache and completely rebuild it from `.hardkas/artifacts`. Any data written to SQLite outside of the deterministic event loop will be destroyed.
- **Simnet Network Alias Deprecation**: The `simnet` network alias is deprecated in favor of `simulated` for local deterministic workflows.

### Migration Notes

- If your previous workspace relied on SQLite as the primary source of truth rather than `.hardkas/artifacts`, you may experience a `[ARTIFACT_HASH_MISMATCH]` during the next startup as the system synchronizes state. Run `hardkas doctor --consistency --strict` to inspect filesystem anomalies.

### Known Limitations

- Please refer to `KNOWN_LIMITATIONS.md` for full documentation regarding the boundaries of replay determinism, snapshot guarantees, and tooling applicability.

