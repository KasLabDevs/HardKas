# HardKAS v0.13.0-rc.1 — Evidence Index

This index traces the public claims of the 0.13.0-rc.1 announcements (the progress report, the X post and the Discord message, which are not kept in this repository) back to their evidence, and, from row 26, the claims of the 0.13.0-rc.2 candidate. From row 39 it lists the Testnet-10 runs of 21 to 24 November 2026 (the tree after 0.13.0-rc.3, and 1.0.0).

**Evidence strength:**
- **A**: a node's own answer, or a public registry or CI record anyone can check;
- **B**: a reproducible test in this repository;
- **C**: a maintainer run log, kept in the maintainers' local evidence archive with SHA-256 manifests. Not in this repository.

**Sources:**
- [`CHANGELOG.md`](../../../CHANGELOG.md) and the [release notes](../../release/0.13.0-rc.1-notes.md) are repository documents.
- The maintainer archives are the Testnet-10 run of 2026-11-11 (manifest `da3e4ce4…` after the covenant step), the local simnet rehearsal, and the ZK and synthetic-wallet runs.
- No private keys, keystores, passwords or local paths are reproduced here.

## Claims

| # | Claim | Source | Environment | Date | Strength | Publish? | Qualification required |
|---|---|---|---|---|---|---|---|
| 1 | `0.13.0-rc.1` was published to npm, 22 packages | npm registry: dist-tags of all 22 `@hardkas/*` packages | npm | 2026-11-10 22:38 UTC; re-checked 2026-11-11 | A | Yes | `latest` = `next` = `0.13.0-rc.1` |
| 2 | The npm contents equal the audited tarballs | npm `dist.integrity` (sha512) vs the tarballs built from a clean clone of tag `v0.13.0-rc.1`; release tarball audit (22 tarballs, 0 findings) | npm / local | 2026-11-10 | A + C | Yes | — |
| 3 | The installed CLI reports `0.13.0-rc.1` and is byte-identical to the tarball | consumer install from npm: `hardkas --version`; `dist/` compared file by file (114/114) | local | 2026-11-11 | C | Yes | — |
| 4 | CI green on the release commit, on 3 operating systems | [commit `88f9fe8a3`](https://github.com/KasLabDevs/HardKas/commit/88f9fe8a3): 13/13 checks | GitHub Actions | 2026-11-10 | A | Yes | Ubuntu, Windows, macOS; also simnet, silverc, SilverScript runner, Docker suites, release tarballs, docs gates |
| 5 | L1 payment lifecycle on Testnet-10 (plan → sign → send → confirm → receipt → evidence) | TN10 transactions in the appendix; the node's answers; independent re-observation from a workspace with no keys | Testnet-10 | 2026-11-11 | A + C | Yes | Two test accounts; each broadcast authorized by a guard |
| 6 | Double spend rejected by the node | TN10 txs `c91f812b…` (confirmed) and `51a8f967…` (rejected: "orphan where orphan is disallowed"; never on chain) | Testnet-10 | 2026-11-11 | A | Yes | — |
| 7 | Batch payments, consolidation, `hardkas test` with evidence on TN10 | TN10 txs in the appendix | Testnet-10 | 2026-11-11 | A + C | Yes | — |
| 8 | `tx wait --address` from another workspace on TN10 | Run log: started before the send, CONFIRMED at the sender's accepting block; after the fact with `--lookback 10000`, CONFIRMED | Testnet-10 | 2026-11-11 | C | Yes | Default look-back ≈ 3 minutes on TN10; the spent-output case is OPEN (row 18) |
| 9 | Mainnet refused before any connection | `MAINNET_CONNECTION_DISABLED` in every run; network logs show 0 mainnet connections | local / Testnet-10 runs | 2026-11-10/11 | B + C | Yes | A deliberate boundary, not a missing feature |
| 10 | SilverScript deploy / unauthorized spend rejected / owner release on TN10 | TN10 txs `d61cbc8f…`, `04120749…`, `5ab19797…`, `8835a75a…`; node message "script ran, but verification failed" | Testnet-10 | 2026-11-11 | A | Yes | In `0.12.0-rc.28` HardKAS refused SilverScript on TN10 |
| 11 | Counter covenant (1:1) on TN10, wrong transition rejected | TN10 txs `bd439841…`, `40ab3a94…` (rejected, `SCRIPT_POLICY_REJECTED`), `a20e9987…`, `71cb4f57…` | Testnet-10 | 2026-11-11 | A | Yes | — |
| 12 | Five demo contracts with 1:1, 1:3, 2:1, 2:2, escrow time locks and KCC-20 on TN10 | 30 TN10 submissions (21 accepted and mined, 9 rejected); run JSON and table | Testnet-10 | 2026-11-11 | A + C | Yes | Built by the SDK v1 engine; the merchant demo's own panel simulates these contracts locally |
| 13 | All 8 attack scenarios rejected by the node | The same run | Testnet-10 (and local simnet) | 2026-11-11 | A | Yes | 2 of 8 are also refused by the engine; for those a deliberately forged tx was submitted to obtain the node's verdict |
| 14 | Five defects from the 24 Oct Testnet-10 run (H1–H5) no longer reproduce | 11-nov Testnet-10 run: `rpc health` uses the workspace node (H1); `ci verify` without Docker (H2); `run` reports the real error (H3); `why` names the submission (H4); test evidence records the node contact (H5) | Testnet-10 | 2026-11-11 | C | Yes | "No longer reproduce" in that run |
| 15 | ZK lock and spend against a real local node; 11 invalid cases rejected | [`zk-toccata-l1.simnet.test.ts`](../../../packages/sdk/test/zk-toccata-l1.simnet.test.ts), [`zk-output-bound-l1.simnet.test.ts`](../../../packages/sdk/test/zk-output-bound-l1.simnet.test.ts): 12/12; evidence outcome `ALL_AS_EXPECTED` | local simnet (`rusty-kaspad` 2.1.0) | 2026-11-11 | B | Yes, qualified | Experimental; a published test receipt; not on TN10 (HardKAS refuses it); HardKAS does not broadcast ZK itself; no proving, vProgs or L2 claim |
| 16 | `localnet fund` fix for long chains | develop commit `f05b3f9aa`; unit tests 17/17; real-node test 2/2 | local | 2026-11-11 | B | Yes | **Not in npm `0.13.0-rc.1`** |
| 17 | `security audit` no longer hangs on node data | develop commit `f05b3f9aa`; tests 70/70; 7.9 GB chain audited in 14 s | local | 2026-11-11 | B + C | Yes | **Not in npm `0.13.0-rc.1`** |
| 18 | Waiting for a tx whose output was spent: OPEN | reproduced on TN10 (`TX_WAIT_UTXO_VIEW_STALE` with `--since`; a full-timeout wait without it) | Testnet-10 | 2026-11-11 | C | Yes | — |
| 19 | Escrow refund retry after an early time-lock rejection: OPEN | reproduced on simnet and TN10 (`TX_ALREADY_SUBMITTED`) | both | 2026-11-11 | C | Yes | Workaround: re-plan with a higher fee |
| 20 | Replay message unclear: OPEN | `replay verify` on TN10 and simnet artifacts gives `REPLAY_MISSING_DEPENDENCY`; the help says replay is simulator-only | local | 2026-11-11 | C | Yes | The refusal itself is correct |
| 21 | KCC-20 from the CLI: UNKNOWN | not run in this round | — | — | — | Yes, as unknown | KCC-20 through the SDK: claim 12 |
| 22 | SilverScript runner tooling verification: OPEN | the CI level passes; verification as a tool pending | CI | 2026-11-10 | A (CI only) | Yes | — |
| 23 | `actions/cache` pinned by SHA: FIXED AND VERIFIED | [`.github/workflows/test-levels.yml`](../../../.github/workflows/test-levels.yml) (`actions/cache@caa2961…`, v5.1.0) | CI | 2026-11-09 | A | Yes | An older internal note listed it as pending |
| 24 | Internal maturity index 82.0% → 89.3% | 14 areas, weights sum to 25: 2051/25 and 2232/25 | internal | 2026-11-09 / 11 | internal judgment | Yes, qualified | Not an audit; not a certification; not feature completeness; not comparable with the 24 Oct dashboard (57%) |
| 25 | Synthetic test wallets: simnet only | `WalletToolkit`: create, receive, balance on a real local node; spend refused (`MISSING_SIGNER`); TN10 refused (`WALLET_SYNTHETIC_NETWORK_BLOCKED`) | local / Testnet-10 | 2026-11-11 | C | Yes | Not a BIP39/BIP32 HD wallet |

## Update, 2026-11-13: the 0.13.0-rc.2 candidate

`0.13.0-rc.2` is **not published**. The rows below were produced with the code on `develop`, packed as the release would pack it (22 tarballs, 0 audit findings) or run from the repository's test suites. They change the status of rows 15–20 above; those rows are kept as they were for `0.13.0-rc.1`.

| # | Claim | Source | Environment | Date | Strength | Publish? | Qualification required |
|---|---|---|---|---|---|---|---|
| 26 | First ZK spends on Testnet-10: two proof-and-output-bound locks funded and spent to their bound payout | TN10 txs in the ZK appendix below; the node's answers; run JSON and network logs (only the public TN10 endpoint contacted) | Testnet-10 | 2026-11-13 | A + C | Yes, qualified | Experimental. Test funds. The 0.13.0-rc.2 candidate tarballs. HardKAS builds the lock and the spend; the run submitted the spend through the RPC client (HardKAS has no ZK broadcast command). No on-chain ZK verification claimed for HardKAS itself |
| 27 | Five invalid ZK spends rejected by the Testnet-10 node | the same run: payout one sompi short and another payee (`script ran, but verification failed`), a flipped proof byte (`ZK Integrity: ARK serialization error`), a valid proof of another program and the proof with another journal hash (`ZK Integrity: Groth16 verification failed`) | Testnet-10 | 2026-11-13 | A + C | Yes | A rejected spend and the valid one share a txid: a Kaspa txid does not cover the signature script |
| 28 | A second, independent RISC Zero receipt, made by HardKAS (H4) | [`fixtures/toccata-v2/zk/r0-groth16-hardkas`](../../../fixtures/toccata-v2/zk/r0-groth16-hardkas/README.md); [`zk-second-receipt-h4.test.ts`](../../../packages/sdk/test/zk-second-receipt-h4.test.ts); [`zk-output-bound-l1.simnet.test.ts`](../../../packages/sdk/test/zk-output-bound-l1.simnet.test.ts) now runs for both receipts (with `zk-toccata-l1`: 14/14 on rusty-kaspad 2.1.0 in Docker) | local / local simnet | 2026-11-13 | B | Yes | Its own guest program; risc0 3.0.5 crates with risc0-groth16 3.0.4 and recursion 4.0.4 (the versions rusty-kaspa 2.1.0 pins). Public since it was spent |
| 29 | The receipt's verifier parameters are checked against an upstream-computed value (H7) | `R0_GROTH16_VERIFIER_PARAMETERS_DIGEST` = risc0-zkvm's own `Groth16ReceiptVerifierParameters::default().digest()`; [`zk-h7-verifier-parameters.test.ts`](../../../packages/sdk/test/zk-h7-verifier-parameters.test.ts) | local | 2026-11-13 | B | Yes | — |
| 30 | Row 18 (`tx wait --address`, output spent since): FIXED AND VERIFIED | [`tx-wait-address-c3-int9.test.ts`](../../../packages/cli/test/tx-wait-address-c3-int9.test.ts) C3-10 / C3-11; on Testnet-10, from a keyless workspace with `--since`: the first ZK spend and the first funding, whose outputs to the funder were spent since by the second funding, both CONFIRMED in about 6 s (≈23,600 confirmations), the view proved by the later output `cf2346be…:1` (`utxoView.indexPastAcceptance`) | local / Testnet-10 | 2026-11-13 | A + B + C | Yes | When nothing at `--address` shows the node's index has passed the acceptance, the wait still ends `TX_WAIT_UTXO_VIEW_STALE`, now naming both causes. Without `--since`, a tx whose outputs at `--address` were spent still cannot be found from the node's sink (unchanged) |
| 31 | Row 19 (escrow refund retry): FIXED AND VERIFIED on a real node | [`v1-send.test.ts`](../../../packages/accounts/test/v1-send.test.ts) PF-9; [`construction-vectors-node.simnet.test.ts`](../../../packages/sdk/test/construction-vectors-node.simnet.test.ts) V-07 (8/8 on rusty-kaspad 2.1.0): the early reclaim through `sdk.covenants.send` is `SEQUENCE_LOCK_NOT_YET_MET` and nothing is recorded; the identical transaction (same txid) is accepted once the lock is met | local simnet | 2026-11-13 | B | Yes | Not re-run on Testnet-10 |
| 32 | Row 20 (`replay verify` message): FIXED AND VERIFIED | [`replay-real-node-1.test.ts`](../../../packages/sdk/test/replay-real-node-1.test.ts): a real-node send or plan is `REPLAY_MODE_UNSUPPORTED`, naming what it is | local | 2026-11-13 | B | Yes | — |
| 33 | Rows 16–17 ship in the rc.2 candidate | the candidate tarballs | local | 2026-11-13 | B | Yes | Still not in npm `0.13.0-rc.1` |
| 34 | Mainnet hardening for a future opening | unplanned mainnet sends refused permanently (`MAINNET_UNPLANNED_SEND_REFUSED`), `tx sign --allow-mainnet-signing` removed, `HARDKAS_KASPAD_IMAGE` must be pinned by digest everywhere a node is run from it; [CHANGELOG](../../../CHANGELOG.md) | local | 2026-11-11/13 | B | Yes | Mainnet stays blocked in this release line |
| 35 | The whole real-node ZK matrix of the Docker suites, repeated on Testnet-10 | the second ZK appendix below: a proof-only lock (7 invalid spends rejected, then the SDK's spend) and a proof-and-output-bound lock (4 invalid spends rejected, then two SDK bound spends); all 7 accepted transactions CONFIRMED with `tx wait`; HardKAS's own `ZkExecutionEvidence` artifact for each lock validates against its schema, outcome `ALL_AS_EXPECTED` | Testnet-10 | 2026-11-13 | A + C | Yes, qualified | Experimental. Test funds: 2.09 TKAS spent (0.59 in fees, 1.50000001 left locked on purpose). Only HardKAS's own receipt: the SDK refuses the official one on Testnet-10 (row 36). A proof-only lock is anyone-can-spend once its proof is public, and this proof already was: the lock held 1 TKAS for about 3 s |
| 36 | HardKAS refuses to build the ZK locks it cannot keep safe on a public network | the same run, before anything was sent: a proof-only Testnet-10 lock without `acknowledgeImageIdOnlyLock` (`ZK_IMAGE_ID_ONLY_LOCK_NOT_ACKNOWLEDGED`); the official receipt on Testnet-10, in both modes (`ZK_PUBLIC_VECTOR_PUBLIC_NETWORK_REFUSED`); a mainnet address (`MAINNET_SIGNING_DISABLED`); a spend of an input above the bound lock's limit (`ZK_BOUND_INPUT_ABOVE_LOCK_LIMIT`). The repository's ZK tests check the same codes | local (candidate tarballs) | 2026-11-13 | B + C | Yes | — |
| 37 | One proof spends every output of its lock | the same run: the output-bound lock's second output was spent with the same proof (`ca4ebcdd…8445`) | Testnet-10 | 2026-11-13 | A + C | Yes | By design: a proof is not tied to an outpoint. In proof-only mode a public proof empties every output of the lock; in output-bound mode each spend still pays only the bound output |
| 38 | Rule change after rows 35–36 (audit of 2026-11-13, C-1): HardKAS's own receipt is now treated as public | `PUBLIC_R0_TEST_VECTORS` is keyed on the image id and lists both receipts. On a public network a proof-only lock of a public program is refused (`ZK_PUBLIC_VECTOR_PUBLIC_NETWORK_REFUSED`), and a proof-and-output-bound lock of one is built with the warning `ZK_PUBLIC_PROGRAM_PAYOUT_TRIGGERABLE`; [`zk-public-program-c1.test.ts`](../../../packages/sdk/test/zk-public-program-c1.test.ts) | local | 2026-11-13 | B | Yes | The proof-only Testnet-10 lock of row 35 could not be built again with the candidate as it now stands; rows 35–36 describe the code that ran them. The output-bound locks of rows 26 and 35 rebuild to the same bytes |

## Update, 2026-11-21 to 2026-11-24: Testnet-10 runs after 0.13.0-rc.3 and with 1.0.0

Three maintainer runs on Testnet-10 (strength C, with the transaction ids anyone can check: A). Each used the packages packed from the repository as a release packs them, installed in a clean consumer whose `dist` was compared with the tree's (0 files differ). Test funds only. Every process ran behind a guard that allowed the one public Testnet-10 endpoint and nothing else; mainnet was never contacted.

- **2026-11-21:** the `develop` tree after `0.13.0-rc.3`, with that day's fixes not yet committed.
- **2026-11-22:** `develop` at commit `1cca92d13` (package version `0.13.0-rc.3`).
- **2026-11-24:** `1.0.0`, `develop` at commit `793f135d2`.

None of them ran `1.0.1` or a later version, and all three ran on Windows 11 x64. The rows below add to rows 12 and 21 above, which are kept as they were for `0.13.0-rc.1`.

| # | Claim | Source | Environment | Date | Strength | Publish? | Qualification required |
|---|---|---|---|---|---|---|---|
| 39 | Covenant topologies other than 1:1 from the CLI (`silver covenant start`, `advance`, `inspect`): 1:N, N:M with a leader and a delegate, N:M paid by a funder, and termination | 8 TN10 txs in the appendix below; 14 of 14 steps passed | Testnet-10 | 2026-11-22 | A + C | Yes | Three invalid shapes (a fourth output of the fan-out, a third input of the matrix, a second output of the terminating covenant) were refused before anything was signed (`COVENANT_LINEAGE_INVALID`): the node never judged them. Not a corpus capability: general covenant support stays `NOT_CLAIMED` |
| 40 | The SDK's v1 engine from the CLI (`silver engine plan`, `silver engine sign`, `silver engine draft prepare`, `sign`, `combine`, `finalize`): a contract deploy, and a spend signed by two accounts in turns, each sent with `tx send` | TN10 txs `a2a35bc5…`, `bbeb80f3…`; 9 of 9 steps passed | Testnet-10 | 2026-11-22 | A + C | Yes | `draft finalize` with one of the two signatures was refused (`SILVER_SPEND_SIGNATURE_MISSING`) |
| 41 | KCC-20 from the CLI (row 21 was UNKNOWN): the reference `KCC20.sil` compiled with `silver compile`, then `kcc20 deploy`, `kcc20 transfer` and `kcc20 balance` | TN10 txs in the appendix below: a deploy and a transfer on 2026-11-21, and again with `1.0.0` on 2026-11-24; balances read back from the node (1000, 250 and 150 of a supply of 1400) | Testnet-10 | 2026-11-21, 2026-11-24 | A + C | Yes | The reference program (`argent-lang/kcc20-reference`); each transfer from one sender, signed by HardKAS accounts. No delegator and no browser wallet in these runs |
| 42 | `silver test --on-node` on Testnet-10: four cases, each with the node's verdict (level `CONSENSUS_NODE`) | TN10 txs in the appendix below: a v0 case and a v1 case accepted, two cases rejected by the node as the tests expected (`SCRIPT_POLICY_REJECTED`) | Testnet-10 | 2026-11-24 | A + C | Yes | `1.0.0`. The runner mode (level `SCRIPT_VM`) is another thing and its runner stays UNVERIFIED (row 22) |
| 43 | HD wallet (`wallet hd create`, `address`, `balance`, `send`): one payment spending two of the wallet's addresses, the change to its first change address | TN10 tx `77e335d5…` | Testnet-10 | 2026-11-21 | A + C | Yes | With `1.0.0` (2026-11-24) `wallet hd balance` passed and the send was not sent: the run's own guard did not list the wallet's next change address (a limit of the run, not a refusal by HardKAS). No HD send with `1.0.0` or later yet |
| 44 | `wallet hd import` (from the phrase) and `wallet hd import-watch-only` (from the account's extended public key) derive the same addresses and read the same balance as the wallet they come from | run log; no transaction | Testnet-10 (reads only) | 2026-11-22 | C | Yes | — |
| 45 | Several recipients in one transaction (`tx batch --one-transaction`): four outputs and the change | TN10 txs `25aa3af6…` (2026-11-21) and `8343cc4f…` (2026-11-24, `1.0.0`) | Testnet-10 | 2026-11-21, 2026-11-24 | A + C | Yes | — |
| 46 | Escrow from the CLI: fund, then release to the seller (seller and arbiter sign) and a mutual release (buyer and seller sign); `escrow rescue-v1` of a funded v1 escrow | TN10 txs in the appendix below | Testnet-10 | 2026-11-21, 2026-11-22, 2026-11-24 | A + C | Yes | The refund branch was not run on Testnet-10 in these runs |
| 47 | A ZK lock spent by command (`zk toccata spend`), sent through HardKAS's send and recorded like any other send | TN10 txs in the appendix below (2026-11-21, and with `1.0.0` on 2026-11-24) | Testnet-10 | 2026-11-21, 2026-11-24 | A + C | Yes, qualified | Experimental. HardKAS's own receipt, a proof-and-output-bound lock (rows 26 and 38). The runs of 2026-11-13 predate the command and used the RPC client |
| 48 | Browser wallets: a payment HardKAS planned, signed by KasWare 0.11.6 and by Kaspire, checked and sent by HardKAS; a message signed by KasWare, Kaspire and Kastle | TN10 txs `5843eb60…` (KasWare) and `103643ad…` (Kaspire) | Testnet-10 | 2026-11-21 | A + C | Yes | Version-0 payments only: no browser wallet has signed a v1 contract or covenant input on Testnet-10. Kastle's payment was refused in that run (HardKAS asked for `signPskt`, which Kastle does not have); HardKAS now calls Kastle's own `signTx`, which has not been run against the real extension |
| 49 | `hardkas history` on Testnet-10 with its default window lists a payment made minutes before; `hardkas watch` saw the same payment arrive | TN10 tx `9b2c6a87…`; run log | Testnet-10 | 2026-11-22 | C | Yes | OPEN for a longer window: the walk back costs one request per chain block (about 20 a second against that node), and the runs with a longer window or a shorter deadline ended with exit code 0 and no output. That code has not changed since |

**Not exercised on Testnet-10 in these runs:** a browser wallet signing a v1 contract or covenant input; a payment signed by Kastle; an HD wallet send with `1.0.0` or later; `hardkas history` over a long window; the escrow refund branch; a KCC-20 transfer with a delegator; `rpc compare` (it needs two Testnet-10 nodes); any consolidation larger than the four coins of the 2026-11-11 run.

## Contradictions resolved

- **`actions/cache` pin.** The 9 November internal evaluation listed it as pending. The workflow file has carried the SHA pin since 2026-11-09, so the newer source wins: FIXED.
- **"No ZK on any network"** (an earlier internal remark) was imprecise. HardKAS does not broadcast ZK transactions, but its own test suite submits the ZK transactions HardKAS builds to a real local node. On Testnet-10 HardKAS refuses public test receipts by design; since 2026-11-13 a receipt HardKAS made itself (rows 26–28, 35–37) has been spent there, in both lock modes.
- **`develop` version.** `develop` now reads `0.13.0-rc.2`, but npm has only `0.13.0-rc.1`, re-checked 2026-11-11. Nothing on `develop` is published.
- **This index was written from the primary sources listed above**, not from an earlier progress report.

## Appendix: Testnet-10 transactions

All are on Testnet-10 (network id `testnet-10`), from 2026-11-11, with HardKAS `0.13.0-rc.1` installed from npm. Anyone can check them with a TN10 node, for example `hardkas tx status <txid> --network testnet-10`, or by searching the transaction id in a Testnet-10 block explorer.

**L1 payments**

| Step | Transaction ID | Result |
|---|---|---|
| One-command send, 10 TKAS | `03098ef3af2ebd63e5a8bc4cf406658003bf429e837d96a98ff8ce55532ca45d` | confirmed |
| Full payment, 10 TKAS | `8438c3578269b01fbee3cd5fd4c645ee63a11c58b895634fab5967e340ad210d` | confirmed |
| Double spend A, 5 TKAS | `c91f812b89e7b749011d41d73a7ba141e8746147a905906ca2340b1e1bc67322` | confirmed |
| Double spend B, 6 TKAS, same coin | `51a8f9673e5b79a522a1996dc2c04a71552845876356988da25e947be27604b0` | rejected by the node; never on chain |
| Batch payment 1 | `55ff36fee468bd63a6a0a816b6f1f726767374d8d838e1e6ee09e805b09333d8` | confirmed |
| Batch payment 2 | `3c441621ec88c52e2977bf4e2f2ca58a0a7d32143118642cfbc94800c867b0d5` | confirmed |
| Batch payment 3 | `99388aa412ffb5ea4d64fed27bbc722f1d638a691e99c8cff353a7c2e9d1dabc` | confirmed |
| `hardkas test` payment | `61cda3e003695a2c2022a1c97e7d7e75565cd3528d366fa4fbb888fbc3835efb` | confirmed |
| Consolidation, 4 coins into 1 | `e6e382df5551c46c93bf126225098340a954a3c79a65e6b90c0d6c9e35fd5eb0` | confirmed |
| Payment watched from another workspace | `ce03704b64aae6e938eac70c3fa3d7a5ff7de1b5fbd54769ea1e3488226dd5e1` | confirmed |

**SilverScript**

| Step | Transaction ID | Result |
|---|---|---|
| Deploy, 10 TKAS | `d61cbc8f5ab5c04ebdf724883011075e152353518ccd632476a333a7a3b62949` | confirmed |
| Owner release | `04120749e0339054764e92f131b7ba7cc190fd735cca067a65132a31a2310ddf` | confirmed |
| Deploy, 10 TKAS (second run) | `5ab197976ec23c5d2b5ccc049ccc703761fd2e4ba5ee40043073cbe65cbd5197` | confirmed |
| Intruder spend, then owner release | `8835a75aace320c27b2f068c0313c8002e813bd19c8d08ed696eaa89dc55765e` | the intruder's version was rejected; the owner's was confirmed (a Kaspa transaction ID does not cover signatures) |

**Counter covenant**

| Step | Transaction ID | Result |
|---|---|---|
| Genesis, 1 TKAS | `bd4398416dd34834b900237eae23cf58a2d9789d88f9b20b4c94e7e2e8c99e8b` | confirmed |
| Wrong successor state | `40ab3a94a75d6c5c146b27ab4320ab5ea96813b7d7a87c18ae6c329abec130ae` | rejected (`SCRIPT_POLICY_REJECTED`) |
| Bump 7 → 12 | `a20e9987f98eb1c56f712160c247aefc185bb5380977b29b78bbac6a4536a38f` | confirmed |
| Bump 12 → 17 | `71cb4f57ce88821f4165d3472b221fa951839cd621c8ab4a782dd85f76194c1b` | confirmed |

**The five demo contracts** (accepted and mined; the rejected attack transactions are in the maintainers' run JSON)

| Contract | Steps |
|---|---|
| TreasuryVault | genesis `280b04c6dc22692462fe8e82117f38dba005207c807369ae943dbc2c42747493`; disburse `e3e256f8fbe9ede5e3dce3a4e201498e1465313106cb83002b8c2caf926eb021`; govern `2d7aca3f525a3ea3c08e4fa99d0a44b002904ab8a074f237c4e70af4b3bec280`; terminate `a1c24b40e8a8e28a6b2bc284f4406def66d82733ebefb353ae0538df80ac090c` |
| PayrollFanout | genesis `31f67ad9de185eed890e8d987de530dec1239942910ce55bb80cd23f14cf9185`; 1:3 fan-out `2ce62481098a8a055085286779a848d9b62b88d97da6fecaeb5d4904fc45a7ec` |
| LiquidityPoolMatrix | genesis `558f818c178386fe3752b94c578be9044b9313671099c0b030bde75a05ed8d38`; split `1ccd464dc072ce530ddb82568e993516184e25bbb378a5c05027eb74efffbb76`; merge `1d967194c19265ee85df81f97c4b0cc23a603f6c4a5af5f971ba99254e2f59b7`; split `badc0ef5025bf189fbb7241a6ae4759b463c8afeb8444ddbd26cf3b44e4eaefc`; rebalance 2:2 `1969d422219ae9975696157d5a9a86db1d9e96f041d13ac94c681b23b74d60b9` |
| AtomicArbitratedEscrow | deposit `23d7cde64f47d9da33fd5f90f02fe970b39a4d23875b2cce3a5575a9b0744e53` → settle `82856f9c7868b493ae9ea8b99a6b7e9ff05e17e4acb0914a97022594db438231`; deposit `80be98d6c469e6a1cbb25c5faff057550397cfbca9ebfca3c8c8cbf819b397ab` → refund `f2b75aa7b5121cd86f446a9e8f1b273d4f529b6196b825e40dc62e47fc9a1607`; deposit `85aa0469abac0a16e21fd48087059eb70f628d138724274cd3f4752039fa26bf` → arbitrated release `2df2ecb2a5c0ef75e696f01f20b77547ac27504520ea3a48286f749249327182` |
| Kcc20Token | genesis `09767cecc37e6837dba6c1ef06e245e71399c32dffae565040b7b7bc7ed6c650`; mint `555b066eeea8b2840291e34da3e0c4feaa2d90acddc062d821ae0ea1611e5b57`; transfer `8957fc0ec17a40e80b662b59d4e3bb9969523aa6243bd936d4db62079216e31f`; burn `e6efd76a865955bd33ba2c253eb0419fafe07ef9f3c630f90be172ae2601c300` |

## Appendix: ZK on Testnet-10 (2026-11-13, the 0.13.0-rc.2 candidate)

A RISC Zero Groth16 lock (`OpZkPrecompile`, Toccata) over the receipt HardKAS made itself (image id `04c1cd7c…d826`, journal hash `19c4db53…5592`), in proof-and-output-bound mode: the redeem script binds the spend to one output of 3 TKAS to the funding account, so a copy of the proof seen in the mempool can only pay that account. Lock address `kaspatest:prn9an3tkl9yfmhwyy4epe4gtgwx57q0q3t5vevafcfjhw7567wgz2rzjg5fd`; funding 3.19398720 TKAS each time (the payout plus a fee cap of 0.19398720 TKAS); compute mass 161,656.

| Step | Transaction ID | Result |
|---|---|---|
| Funding 1 | `4b14e00964452aa9319827719e993b1d818b9bbac4696f378b737304b0c882b2` (output 0) | confirmed |
| Payout one sompi short | `d162d49f891a861772fad807bf777410b5255b6403406951a00c95665ad8f927` | rejected by the node: `script ran, but verification failed` |
| Another payee | `90ba4d3b1b94aa82dc3bc41ced59166c5c3c84970598789af15b428b1b8ad8ca` | rejected by the node: `script ran, but verification failed` |
| One flipped proof byte | `4e8715ba…ea38` (the valid spend's txid) | rejected by the node: `ZK Integrity: ARK serialization error` |
| Valid spend 1 | `4e8715ba4e3bd1a2a27520e35b28b6a0b68d0b66f4bb266c7b0e83235ba3ea38` | confirmed; 3 TKAS to the funder |
| Funding 2 | `cf2346bed7da370f66d4aaab1d8866ee2f132d1ce0db5135cd1fbf4d6cf6fbbd` (output 0) | confirmed |
| A valid proof of another program (the public vector's) | `a62894a2…1355` (the valid spend's txid) | rejected by the node: `ZK Integrity: Groth16 verification failed` |
| The proof with another journal hash | `a62894a2…1355` (the valid spend's txid) | rejected by the node: `ZK Integrity: Groth16 verification failed` |
| Valid spend 2 | `a62894a26726372b5037076a7761005a74c1dfb143066c6eca43abd3869b1355` | confirmed; 3 TKAS to the funder |

## Appendix: the full ZK matrix on Testnet-10 (2026-11-13, second run)

The real-node cases of the repository's Docker suites (`zk-toccata-l1.simnet`, `zk-output-bound-l1.simnet`), run on Testnet-10 with the same receipt (rows 35–37). The node reported version 2.1.0. Two locks:
- **proof-only** (`IMAGE_ID_ONLY`, not consensus-enforced): `kaspatest:prtkd28x923j57v5tlgqx3qp8cepyufxljensehtl07w4g3jyrru70n09s9k5`, 1 TKAS.
- **proof-and-output-bound** (`IMAGE_ID_AND_OUTPUTS`): `kaspatest:pz9lzj3r3d27etm77ssm2l4saxy4tljl4d062uuw8fgshu22zqc0spkp2h22m`. It pays 1 TKAS to the funding account; each funding is 1.19398720 TKAS; the input limit is 1.5 TKAS.

Several rejected spends share a txid: the txid covers neither the signature script nor the compute budget. Rejected transactions are not on the network; their record is the node's answer in the run log.

| Step | Transaction ID | Result |
|---|---|---|
| Funding, output-bound lock (a) | `9ad64ade889189025e913f2d63587946508b762ce0f18c9581b876f7b2f90ca3` (output 0) | confirmed |
| Funding, output-bound lock (b) | `b6f59ad7e87be5591fcc2013726bb5162e08eb9e4372418d686d4d074c3a3609` (output 0) | confirmed |
| Funding above the limit (1.50000001 TKAS) | `3564d5077027239e49531beb14c074bc241da6e4eae42aa82e8902b1ffe1dfaf` (output 0) | confirmed; stays locked by design |
| Funding, proof-only lock | `cf9cff2617ebfbad99e5794b4c1a77a96ca94189f0b07bb7d2ae053a578a0753` (output 0) | confirmed (see the note below) |
| Proof-only: an outpoint that does not exist | `4d7961ae3459557a06da22e8b00ae59f78aec7e3a5c9238ef356c8f7c5f359d6` | rejected by the node: `is an orphan where orphan is disallowed` |
| Proof-only: compute budget 10 | `33818577cad41b57b426c33be89738d7e5d9ad1757dc3cafdc70ee0287618960` | rejected by the node: `script units exceeded the amount committed in the input: used=14002811, limit=109999` |
| Proof-only: 32 proof bytes replaced | `33818577…8960` | rejected by the node: `ZK Integrity: Groth16 verification failed` |
| Proof-only: another journal hash | `33818577…8960` | rejected by the node: `ZK Integrity: Groth16 verification failed` |
| Proof-only: the proof push cut short | `33818577…8960` | rejected by the node: `opcode requires 128 bytes, but script only has 40 remaining` |
| Proof-only: a version-0 transaction | `04a1e740aa8c0d9e49757390fc77024b1d227e5349de64bc16c79d5eb76399ef` | rejected by the node: `script units exceeded … limit=9999` |
| Proof-only: a fee of 0.005 TKAS | `7eb0b5ebcb4b7377cec4a755c355610197872785ca4d39456bfed1b018184639` | rejected by the node: `not standard: … 500000 fees which is under the required amount of 16152700` |
| Proof-only: the SDK's spend | `b4b62c7c8669abbd738b29d8ca820f1224ad3bd5ac6cbc7141a78024a6065ac0` | confirmed; 0.80609080 TKAS to the funder (fee 0.19390920, compute mass 161,591) |
| Output-bound: another payee | `0d9ff81da39f67a656ebbb389fae1a0602b91fc738c2c45a551974583445f0d6` | rejected by the node: `script ran, but verification failed` |
| Output-bound: payout one sompi short | `4f611f99cabe867b83a00175618dc8c85d9333a66ee54a2db6d75d88868320a9` | rejected by the node: `script ran, but verification failed` |
| Output-bound: two outputs of the lock in one spend | `6b2e4efe77bf12bc793d7d46aa1b615b17579e8afadfc796111c98382bbf757e` | rejected by the node: `script ran, but verification failed` |
| Output-bound: the input above the limit | `bba4e33644a52ad8bc8a7b9ffc78acdfd5f61f6de7a2e28668cea0b12155f614` | rejected by the node: `script ran, but verification failed` |
| Output-bound: the SDK's bound spend of (a) | `393233149a2c3b92a30633b141bf3abbd96a43ffbe64357f7dc8e254c9023ddb` | confirmed; 1 TKAS to the funder (fee 0.19398720) |
| Output-bound: the same proof, spending (b) | `ca4ebcdd2afcf53dc0533ea7b9333e16b00bdb28a6de457cb830ec4e1cbf8445` | confirmed; 1 TKAS to the funder |

**Note: confirming a transaction whose outputs were all spent since.** Confirmations were read with `hardkas tx wait --since <the sink before the run>`, from a keyless workspace (no submission, only the public endpoint).
- Six waits converged in 3–4 s.
- The proof-only funding, waited on at its lock address, ended `TX_WAIT_UTXO_VIEW_STALE` after 600 s. Its state was CONFIRMED (426 confirmations), but nothing at that address showed the node's index had passed the acceptance: the lock output was spent and the lock held nothing else. This is the limit row 30 describes.
- Waited on at its change address, it was CONFIRMED in 4 s.

## Appendix: Testnet-10 transactions, 2026-11-21 to 2026-11-24

All are on Testnet-10 (rows 39–49). The accepted ones can be checked with any Testnet-10 node or block explorer; a rejected transaction is not on the network, and its record is the node's answer in the run log.

**Covenant topologies from the CLI (2026-11-22, `silver covenant start` and `advance`)**

| Covenant | Steps |
|---|---|
| Fan-out (1:N) | genesis `c6db89599dcfa172e70871e67641293f4e30e4632f2338c575377d69eb3abec1`; 1 → 3 `7c6d4ef643962d62436dbc0a89d1e9f9a11435e3b0c82807718e468fc2c47f59` |
| Matrix (N:M) | start with three outputs `2c50061e531fb207c745bd27df7bb182b02dc72c13d1bdd5ef9958dc3517d0b3`; 2:2 with a leader and a delegate `704e1c2f8c5c5035d331b5668c2e7a73f657413f551d8ab76fec148b68685cea`; 2:2 paid by a funder `0ac7b48008b595e8d8e3ee5f6f26328ca447efebd8bfa1462f089867fa8fb22f` |
| Terminating | genesis `d577e13344712287f645438fda4f24d1e6842620433a76c2354bbd9505ff8daf`; 1:1 `d3e019816c2596569824d1dc1965797b382c83cadb181f3ae6f47a144bb4d7f3`; termination (`--terminate`) `305ca8c387c69b112ad3b1cfc18f31466a68b3511b03eab4f5dbc4f6661580dd` |

**The v1 engine from the CLI (2026-11-22, `silver engine` and `silver engine draft`)**

| Step | Transaction ID | Result |
|---|---|---|
| `engine plan deploy`, `engine sign`, `tx send` | `a2a35bc56d13b18eb335055ae63d3e9c2d8a6cae39f9e096b6ae15bb16aaeb18` | accepted |
| `engine plan spend`, a draft signed by two accounts, `tx send` | `bbeb80f3f7cb767d268191d2280bb0c3400da65b8577b954f41956d5740276f5` | accepted |

**KCC-20 from the CLI**

| Step | Transaction ID | Result |
|---|---|---|
| `kcc20 deploy`, 2026-11-21 | `94091b51b98b3ea37f6ee7bc340f3b3fa700116b91cfcec8a80d1d42782d34bc` | confirmed; covenant `a33d7332919d2b1ed12266eba23c146f94b3c4bdfab4c71a5584946d3c5db888`, supply 1400 |
| `kcc20 transfer` of 150, 2026-11-21 | `e3b0a1d17aa6952eb26d949797087578a93955b6b2e9a34c8d6975cde5bf2f34` | confirmed |
| `kcc20 deploy`, 2026-11-24 (`1.0.0`) | `24e2126f3746995d5e41b87ff3847101579d7fad2f107fa37efb50de3491a1d5` | confirmed; covenant `8d48560339da3ef7c947473f02d927a8829c30b24483cdaa064d2adff1ff7ae3`, supply 1400 |
| `kcc20 transfer` of 150, 2026-11-24 (`1.0.0`) | `d82c69a51ba88d2ec3355f3f98f0c48dab70d26de81d272c610a2cab78cd4ad3` | confirmed; the fee paid by the sender's token change |

**`silver test --on-node` (2026-11-24, `1.0.0`)**

| Step | Transaction ID | Result |
|---|---|---|
| Funding of the cases | `667a9811bd5364d6b8f1a41a249aaa358185aae8cb9bcc887a211ad2d30c07cf`, `3a0f41f23bd4ec13a1d62f79942694376f445d7c9a6a2eb201eb6126a926ec43` | accepted |
| The owner's right guess, transaction v0 | `a2c44aba382130f6623e538b854accc3a738d1a1a58ae958c43f774204253901` | accepted |
| The owner's right guess, transaction v1 | `38f98f38fcb9f465131ec84f0c72e3ad0429bbede08de9f12220bf3c5c1c043e` | accepted |
| The owner's wrong guess, and a stranger's signature, transaction v0 | `603b29489ee049f1addc98c61e8c3cbc602dd6debf1a4601a93773d7c53fda5d`, `07084eb69ebcc174b0e96abc58e8f53ac98434647367ccf5e932b5d26f9dc0f9` | both rejected by the node, as the tests expected (`SCRIPT_POLICY_REJECTED`) |

**Payments, HD wallet, escrow and ZK**

| Step | Transaction ID | Result |
|---|---|---|
| Four recipients in one transaction, 2026-11-21 | `25aa3af6282ffd2ef41169a6b4a342e96d9de226e443b948cb87da6ade753e86` | accepted |
| Four recipients in one transaction, 2026-11-24 (`1.0.0`) | `8343cc4fb2d18227a4387cce97017e89e8e61161bd5ff9547f7b1943a805cd3c` | accepted |
| `tx send`, 2026-11-24 (`1.0.0`) | `7752762a1ef3384575fbb0d080ba54267767640c4fd809712f74135a96495f1b` | confirmed |
| `wallet hd send`, 5 TKAS from two addresses, 2026-11-21 | `77e335d57eee2c1b99ba9a730e0973b4dc9a575e9aed1a73520e0ed14ef4b4a4` | accepted |
| Payment seen by `watch` and listed by `history`, 2026-11-22 | `9b2c6a878bda273b3c58806114361d3cb50d1ae97329eddd80c828ab82d7d543` | accepted |
| Escrow, release to the seller, 2026-11-21 | fund `1120789c6c625bc14cbd4715237f0d3da0a2361ca3033c6a89ad46efab10c682`; release `e8aa8793406680e6da0f04e182c4de90c209945ad18af45fb739b509eaa5307d` | released |
| Escrow, mutual release, 2026-11-21 | fund `f6bdcf2b82a0b8d8865cca917dea4de00e8aae156587a813a0c89ac8ff4ca3e5`; release `480d6217ecec55b6993f0492bd4cb48e7dc6d7da017b99909097480be64d8180` | released |
| Escrow, release to the seller, 2026-11-24 (`1.0.0`) | fund `75c2224288c52dedef2eaec2935b0ce9af95d0e0ffe260bb93fa2c6e6abdac85`; release `dc78d033415ec76754c4066f1e7403b53a4157c20780bb6bfe024e4bbb0c4777` | released |
| `escrow rescue-v1`, 2026-11-22 | fund `5570edf765f1e22dd8855face50b46bf2a0fb6a47a18912d0297aa3c5f94c429`; rescue `280da17baa6523595933661069ef63478ee5057b25f1a3becabd482153639b6f` | accepted |
| ZK lock and `zk toccata spend`, 2026-11-21 | fund `46db4a41611c1cd43733421319f3574f7f3c17d5dbdd5b5a0dc70f2b064331e6`; spend `e27fd8bcfc9ecd092e100535b01ea5bfdb92deb70f100540cac5b48489ed0632` | accepted |
| ZK lock and `zk toccata spend`, 2026-11-24 (`1.0.0`) | fund `22ecc045a71f88d04b6ff84bc1aaafcd134e7f2b60de3a6a5eddb6a42e82cfd1`; spend `195879f2b3a6c3bb3a32cbaf59ffb35b7d16a0a7581d0f018d146eb9b4d5534b` | accepted |

**Browser wallets (2026-11-21)**

| Step | Transaction ID | Result |
|---|---|---|
| A payment signed by KasWare 0.11.6, sent by HardKAS | `5843eb60b6bbd6460feb91ef3df94faf8f3bb4f62c3bbc4c3cf31a27ea3efb31` | accepted |
| A payment signed by Kaspire, sent by HardKAS | `103643ad8f302bdbd2cdbaa7f5ca5a5ea584510bca6ea4ec3a019475d9d9af5e` | accepted |
