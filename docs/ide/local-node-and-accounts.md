---
title: Local node and accounts
description: Pick the environment, start, stop and reset HardKAS' local simnet node, let the IDE mine blocks, read the explorer, and manage dev accounts and KasWare.
---

# Local node and accounts

<p>
  <img src="../../apps/docs/static/img/ide/servers.png" alt="The Servers view with the local node ready" width="352" />
  <img src="../../apps/docs/static/img/ide/accounts.png" alt="The Accounts view" width="352" />
</p>

## <img src="../../apps/docs/static/img/ide/icons/servers.png" alt="" width="24" height="24" /> Servers

**Servers** shows the environment and HardKAS' local node: rusty-kaspa in Docker, on simnet. The IDE works with this one node only.

**Environment** picks where transactions go: **Simulator (in-memory)**, **Local node (Docker, simnet)** or **Public testnet (RPC)**. **Run → Environment** does the same. The status bar shows the current one (`simulator`, `simnet` or `testnet-10`, with a dot for its state); click it to open Servers. The IDE starts on **Local node**. If Docker is missing or stopped and you never picked an environment, it starts on the Simulator and says so in the Console.

The **Local node (Docker)** card shows the node's state, container, version, RPC, ports and DAA score, and refreshes every 30 seconds. If Docker is missing or stopped, the card says so and, on Local node, offers **Switch to Simulator**. Above the buttons, a line names the `hardkas` CLI the IDE runs; it turns amber when that is not the version the IDE was tested with.

| Button | What it does |
| --- | --- |
| **Start** | `hardkas localnet start --toccata`, waits for the node to answer, then gives each empty dev account 100 KAS. |
| **Stop** | Stops the node and its miner (`hardkas localnet stop --toccata`). The chain is kept. |
| **Restart** | Stop, then Start. |
| **Reset from scratch…** | Wipes the local chain and starts again (below). |

While one of these runs, a banner above the editor shows the steps, and Accounts and Deploy & Run wait. If a step fails, the banner names the likely cause of common failures (Docker not running, a port taken, the image not downloaded) and offers **Try again** and **Show Console**. A failed reset has no **Try again**: start it again from Servers. The same actions are under **Run → Local node**.

### A project opened on a running node

There is one local node per machine, and the dev accounts `alice`…`erin` have the same addresses in every project. Their keys, though, are written into each project when `hardkas localnet start` runs in it. If you open a project on Local node while the node is already running (another project started it), the IDE sees that this project has no dev keys and runs `hardkas localnet start --toccata` once by itself. On a running node this only writes the keys: nothing is restarted, stopped or funded. If it fails, Servers shows **This project has no dev accounts yet** with **Create the dev accounts**, which runs the same command.

### Reset from scratch

It asks first, then: stops the node and miner, moves the dev keystores (`.hardkas/dev-accounts/`) to `.hardkas/backups/reset-<time>/`, deletes the project's chain state (`.hardkas/node-data`, `.hardkas/localnet`), runs `hardkas localnet reset --yes`, starts a fresh node and funds the dev accounts with 100 KAS each.

Keys are never deleted. `.hardkas/accounts.real.json` stays where it is and a copy goes to the same backup, so the accounts you created and testnet accounts keep working. If the backup fails, nothing is deleted. The reset is refused in a folder you have not trusted, and when `.hardkas` is a link to another folder.

Outside the IDE, start over from an empty chain with `hardkas localnet reset --yes`: it stops the node and its miner (each verified down) and removes only this workspace's `.hardkas/kaspad`, keeping the dev accounts, keys and records; it refuses a running node whose chain data belongs to another workspace (`LOCALNET_RESET_OTHER_WORKSPACE`) or whose data folder Docker does not name (`LOCALNET_RESET_DATA_UNVERIFIED`), before stopping anything. See [Run your own simnet node](../start/simnet-node.md).

**Watch out:** there is no undo. Coins, deployed contracts and covenants were on the wiped chain and do not come back. Your files and artifacts stay, but they describe a chain that no longer exists.

## The miner

A private simnet has no network mining for it: **blocks only exist while the miner runs**. A transaction sent while no miner runs waits in the mempool.

By default the IDE mines for you. With **Mine automatically when something is sent** ticked (on unless you untick it; remembered), when a command that waits for a block starts on the local node (a deploy, an entry call, a covenant, KCC-20 or escrow command with `--wait`, or a payment's **Send**) and no miner runs, the IDE mines one short burst to the first account and says so in the Console. The burst stops by itself.

The miner box in the Local node card says "Mining blocks", "Blocks are mined when something is sent" or, with the box unticked, "No blocks: nothing confirms until you mine":

| Button | When to use it |
| --- | --- |
| **Mine blocks now** | You sent something with auto-mining off and want it confirmed: mines until 1 more KAS reaches the first account (a minute or two), then stops (`hardkas localnet fund <account> --treasury --amount 1 --stop-miner`). |
| **Keep mining** | You want blocks for a while (several deploys in a row). Shown once the miner container exists. Stop it afterwards. |
| **Stop miner** | You are done, or the node warns `route is full` (the miner is too fast and confirmations slow down). Shown while the miner runs. |

## Explorer

The **Explorer** card under Servers reads the local node every 4 seconds while it is on screen:

| Tab | What it shows |
| --- | --- |
| **Chain** | DAA score and its rate, sink, tips, sync and node version. |
| **Blocks** | The CPU miner's state and rate, the last blocks it found, and how many the node refused (`route is full`). |
| **Mempool** | Transactions waiting for a block, with their fee. |
| **UTXOs** | The outputs of an account, or of any `kaspasim:` address you paste. **Load** runs `hardkas rpc utxos`. **Watch** keeps the list live with `hardkas watch <address> --json` and shows its last events. |
| **History** | Transactions that paid the address or spent from it (`hardkas history <address> --json`), with their confirmations. |

The node keeps no address index, so **History** reads a window of the node's chain (by default the last 1000 chain blocks). The card says what the window covered and lists what it did not cover. The arrows page through the result, and **record** opens this project's record of a transaction.

The watch stops when you switch it off, when the card leaves the screen, when the node stops or when the window closes.

## <img src="../../apps/docs/static/img/ide/icons/accounts.png" alt="" width="24" height="24" /> Accounts

The accounts of the selected environment with their balances. On Local node with the node stopped, the view says so and offers **Start local node**. The status bar also shows the number of accounts; click it to open Accounts.

Each card has:

- the **address** with a copy button;
- the **private key**, always hidden. Copying it asks first, and only works for simnet keys (the dev accounts and the simnet accounts you created), never testnet keys;
- **fund 100**: 100 KAS on the simulator or the local node. There is no testnet faucet.

**Fund all** gives 100 KAS to each empty account (to every account when none is empty). **Create** adds a named account (`hardkas localnet account create`).

**Watch out:** accounts created this way keep their private key in plain text in `.hardkas/accounts.real.json`. Development coins only.

### KasWare

At the bottom of Accounts, the **Wallet (KasWare)** card lists the values to add the local node to the KasWare extension as a custom RPC network (network, network id, wRPC json and borsh, gRPC, address prefix), each with a copy button. The info button on the **KasWare Import** line above it gives the steps to import a dev account: copy its private key, then **Import Account → Private Key** in KasWare. **Connect KasWare** and **Switch to simnet** only work when the IDE is open in a browser with the extension, not in the desktop window.
