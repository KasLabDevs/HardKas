---
title: Artifacts, history and index
description: Follow payments and contract calls in Run history, trace and filter artifact lineage, and browse and query every artifact in the IDE's Index view.
---

# Artifacts, history and index

Everything HardKAS does leaves an artifact under `.hardkas/artifacts`: plans, signed transactions, receipts, SilverScript records. The IDE shows them in three views and never edits them: Run history, Lineage and Index. Each opens as a tab in the editor area, from the HardKas block of the rail (below the line) or the **View** menu.

## <img src="../../apps/docs/static/img/ide/icons/history.png" alt="" width="24" height="24" /> Run history

![Run history, on the tab of one deployed contract](../../apps/docs/static/img/ide/history.png)

A readable log of what you did: payments, deploys and contract calls, with amounts, fees, change and status. **All activity** has everything, **Payments** the payments, and each deployed contract has its own tab, marked locked or spent. Each tab adds up the calls, what moved and the fees, and shows the balances now. Each row copies its transaction id and opens its artifact. Open it from the rail or the **Run history** button in Deploy & Run's Payments tab.

## <img src="../../apps/docs/static/img/ide/icons/artifacts.png" alt="" width="24" height="24" /> Artifacts

![The Artifacts tab of the Index view](../../apps/docs/static/img/ide/artifacts.png)

There is no separate Artifacts panel. The **Artifacts** tab of the Index view (below) lists every indexed artifact, newest first, with a search box and filters by kind, mode and network. Select one for **Open file**, **Transaction**, **Replay verify** (plans, signed transactions and receipts) and its **JSON**, **Lineage** and **Compare** tabs. Lineage lists the same files without an index.

## <img src="../../apps/docs/static/img/ide/icons/lineage.png" alt="" width="24" height="24" /> Lineage

![Lineage timeline filtered by alice, with one artifact's details](../../apps/docs/static/img/ide/lineage.png)

How artifacts lead to each other: plan → signed → receipt, and so on. **Timeline** shows one row per artifact with colored lanes; **Flow** draws a graph.

The filter box takes an account name (`alice`), a full or partial address, a 32-byte public key (`0x…`), a contract, a kind or a hash. **Flow** dims the artifacts that do not match. In **Timeline**, **Matches only** hides them; turn it off to see them dimmed.

Click an artifact for its details: the public keys and addresses it names (click one to filter by it, or copy it), **Open JSON** and **Replay verify**.

Lineage is live when HardKAS' dev-server runs (`hardkas dev`). Without it, Lineage reads the files from disk ("From disk · dev-server off"), does not update by itself, and offers **Start dev-server** (`hardkas dev --headless`). **Replay verify** needs the dev-server.

## <img src="../../apps/docs/static/img/ide/icons/index.png" alt="" width="24" height="24" /> Index

![The Index view](../../apps/docs/static/img/ide/index.png)

HardKAS keeps an index of artifacts, events and lineage in `.hardkas/store.db`. The Index view reads it; changes go through the CLI.

| Tab | What it does |
| --- | --- |
| **Overview** | Counts and charts. When the index is behind the files, **Sync now**. Buttons for **Sync**, **Rebuild**, **Doctor** and **Check for problems**. A project with no index yet gets **Build the index**. |
| **Artifacts** | Searchable table; select a row for its JSON, lineage and a comparison with another artifact (see Artifacts above). |
| **Transactions** | Paste a transaction id, or pick a recent one, to see its plan, signature, receipt and events. **Explain** runs `hardkas explain --tx`. |
| **SQL** | Read-only SQL: one `SELECT`, `WITH`, `EXPLAIN` or `PRAGMA table_info` at a time, up to 500 rows, stopped after 6 seconds. Ctrl+Enter runs it; **Copy as CSV** copies the result. |
| **Problems** | **Run all checks**: doctor, verification, broken lineage, replay differences. |

The counts are the index's; a few files on disk are left out on purpose, so they will not match a file count.
