---
title: Deploy & Run
description: Payments, SilverScript deploys and entry calls, covenants, escrows, KCC-20 tokens and ZK checks from the HardKAS IDE, each one a real hardkas command.
---

# <img src="../../apps/docs/static/img/ide/icons/deploy-run.png" alt="" width="28" height="28" /> Deploy & Run

Forms over HardKAS' transaction and contract commands, in six tabs: **Payments**, **SilverScript**, **Covenants**, **Escrow**, **KCC20** and **ZK**. Each form runs a real `hardkas` command, logged in the Console, and the records it leaves are the CLI's own: artifacts under `.hardkas/artifacts`, escrow records under `.hardkas/escrows`.

<p>
  <img src="../../apps/docs/static/img/ide/deploy-run.png" alt="Deploy & Run, Payments tab: a payment planned, signed and sent" width="352" />
  <img src="../../apps/docs/static/img/ide/deploy-run-contracts.png" alt="Deploy & Run, SilverScript tab: deploying and calling a contract" width="352" />
</p>

Deploy & Run opens as a tab in the editor area, from the rail or **Run → Open Deploy & Run**. The **Position** buttons at the right of the tab bar move it to a side column. It remembers the last tab you used. On Local node, the panel waits while the node starts, stops or resets.

## Payments

The first line says where payments go: the environment picked in [Servers](./local-node-and-accounts.md) or under **Run → Environment**. Pick **From** and **To** (the project's accounts) and **Amount (KAS)**, then:

- **Plan → Sign → Send** does the three steps in a row, or
- **Plan**, **Sign** and **Send** one at a time, to look at each artifact first (`hardkas tx plan`, `tx sign`, `tx send`).

Each result card has **open** for its JSON. **Check status on the node** runs `hardkas tx status` (not for simulator receipts: no node saw them). **Run history** opens the [Run history](./artifacts-and-index.md). **Fund `<account>`** gives the **From** account 100 KAS on the local node, whatever environment is selected.

Below the form, **Read a transaction** has cards for `tx receipt`, `tx verify`, `tx profile` and `tx compare`, and **Partly signed transactions (PSKT)** has the `hardkas pskt` commands. When HardKAS reports that the runtime supports no PSKT operation, those cards stay folded under that notice (**Show the commands anyway**).

**Watch out:** on **Public testnet (RPC)**, **Send** does not broadcast. HardKAS refuses a testnet-10 send without `--yes` (`TX_SEND_CONFIRMATION_REQUIRED`, nothing is sent), and this form does not pass it. To send, run `hardkas tx send <signed file> --yes` in a terminal.

## SilverScript

Contracts are deployed on the **local node**. On another environment the tab says so and offers **Switch to Local Node**. (The simulator does not run contract scripts.)

**Deploy**

1. Compile the contract in the [compiler](./editor-and-compiler.md). It appears under **Compiled contract**.
2. Fill the constructor arguments. A public-key parameter takes an account.
3. Pick **Fund from** and **Value (KAS)**, the amount locked in the contract.
4. **Deploy `<Name>`** compiles the contract again with those arguments (if it has any), then runs `hardkas silver deploy … --wait --timeout 600`.

**Genesis `<Name>`** does the same for a covenant contract (`hardkas silver covenant genesis`); its chain then appears in the Covenants tab. **SDK** writes TypeScript bindings to `contracts/<Name>.ts` (it replaces an existing file).

**Call an entry**

Under **Deployed contracts**, each deploy has one form per entry: its arguments (a signature is made with the account you pick), **to** and an optional **sequence**. The button **`<entry>` → spend `<value>`** runs `hardkas silver spend … --wait --timeout 600`. Tick **show spent** to list spent deploys too.

Below, **Inspect, verify, test** has cards for `silver inspect`, `silver verify`, `silver test`, `silver engine plan` and the multisig draft steps (`prepare`, `combine`, `finalize`).

## Covenants

**Toccata Covenants (v1)** lists the project's covenant chains, read from HardKAS records:

- A chain started with **Genesis** shows its lineage and one form per policy for the next state. **Advanced (state map, constructor args, budget)** adds the state map, constructor arguments, compute budget and fee. **Transition · `<policy>`** runs `hardkas silver covenant transition`.
- **Start a covenant (several outputs)** runs `hardkas silver covenant start`: one or more outputs, each holding its own state, all bound to one covenant id.
- A chain's **Advance** form runs `hardkas silver covenant advance`: tick the covenant outputs to spend (the leader first), give the continuations with their states and amounts, add payments out of the covenant, or tick **End the covenant** (`--terminate`) instead.

Chains the v1 engine made (with **Start a covenant**, or a KCC-20 token) are marked **v1 engine**. Their tip is what this project's records say; **Check at the node (silver covenant inspect)** asks the node. The **Inspect a covenant** card runs `silver covenant inspect` on a record.

The Advance form shows the shape of the transition (`1:2`, `2:1`, `1:0` for an ending). Any shape but `1:1` carries an **experimental** badge with HardKAS' own caveat: only 1:1 transitions are a corpus capability with real-node evidence; the others were accepted by a real node on simnet and have no testnet-10 evidence.

## Escrow

The `hardkas escrow` lifecycle on the local node: an escrow between a buyer, a seller and an arbiter, where two of the three sign a release. Simnet only; on another environment the tab offers **Switch to Local Node**.

**Escrows in this workspace** lists the records under `.hardkas/escrows/`. Pick one to see its facts and the next step. **Show status (escrow status)** reads the record; it does not ask the node.

The **Lifecycle** cards fill in the selected escrow:

| Card | What it runs |
| --- | --- |
| **Create an escrow** | `escrow create`: buyer, seller and arbiter from the project's accounts, and one principal (EscrowFull) or two allocations (EscrowSplit). Nothing is sent. |
| **Fund the escrow** | `escrow fund`: one payment of principal plus fee budget from the buyer's account. |
| **Prepare a release** | `escrow prepare`: the transaction of one branch, and the release request the signers sign. |
| **Sign the release** | `escrow sign`: one role, signed with one account. |
| **Release** | `escrow release`: sends the release once every required role signed. |
| **Reconcile with the node** | `escrow reconcile`: looks at the node once for the pending funding and release, and records what it sees. |

No password is typed here. If a signing card gets an encrypted account, it does not run; it shows the command to run in a terminal, where HardKAS asks for the password. The development accounts need none.

**Watch out:** a funding or a release stays `broadcast` until a block accepts it and **Reconcile with the node** records it. **Release** is refused (`ESCROW_FUNDING_NOT_UNSPENT`) until the node lists the funding in a chain block: mine, reconcile, then release.

## KCC20

**On the node (experimental)** has **Deploy a token** (`kcc20 deploy`), **Transfer tokens** (`kcc20 transfer`) and **Read balances** (`kcc20 balance`), signed with the project's development accounts. The deploy's answer gives the token covenant id the other two need. **Wait for confirmation** is on, with a **Confirmation timeout (s)** of 600. On testnet-10, tick **Confirm the broadcast (--yes)**, or HardKAS sends nothing.

**Off chain**, read-only: encode and decode a token state, check a transfer against the KCC-20 rules, read a program artifact, and compute a KCC-1 dispatch tag or template hash.

The cards carry HardKAS' own caveat: a token's outputs are found through this project's records of its covenant, so a transfer made from another workspace is not seen, only its effect.

## ZK

Read-only cards for `zk capabilities`, `zk toccata rules`, `zk proof inspect`, `zk proof verify` and `verify-math`, `zk corpus verify`, and the Toccata script tools (`verify-receipt`, `build-scripts`, `verify-scripts`). Nothing is signed or sent. Addresses are offered for testnet-10 only; mainnet is refused.

## Command cards

Most of the tabs are cards: one `hardkas` command each, as a form. The button runs the command and reads its JSON answer: a verdict when the command judges something (green or red), the answer as rows with copy buttons for long values, and the exact command line, to paste in a terminal. **More** shows the rest of a card's description and HardKAS' caveat.

A card that only reads says "Reads and checks only: sends nothing, signs nothing"; a card that sends says so too. Commands HardKAS labels alpha or experimental carry that badge. JSON you type is written to `.hardkas/ide/scratch/` and the command gets the file. No card takes a password or a private key.

## When nothing confirms

On the local node, blocks only exist while the miner runs ([The miner](./local-node-and-accounts.md#the-miner)). With **Mine automatically when something is sent** on (the default), the IDE mines a short burst whenever a command that waits for a block starts and no miner runs. While no miner runs, the SilverScript and Escrow tabs show the miner box, with the same switch, **Mine blocks now** and **Keep mining**.

A deploy, entry call, genesis, transition, start or advance waits up to 600 seconds for its block. If none comes, the IDE shows an error. For a deploy or an entry call **no record is written**, even if the transaction confirms later; without a deploy record you cannot spend it from here. The [Covenant graph](./covenant-graph.md) shows such coins as "Without a record".

**Watch out:** with auto-mining off, press **Keep mining** before you deploy, or **Mine blocks now** while the command waits.
