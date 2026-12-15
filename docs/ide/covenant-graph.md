---
title: Covenant graph
description: The IDE's Covenant graph draws a compiled SilverScript contract, its deploys, entries and spends from HardKAS records, checked against the local node.
---

# <img src="../../apps/docs/static/img/ide/icons/covenant-graph.png" alt="" width="28" height="28" /> Covenant graph

![The Covenant graph of an escrow contract](../../apps/docs/static/img/ide/covenant-graph.png)

The life of one compiled SilverScript contract: its **deploys** (left), the **covenant** (the P2SH output, centre), one node per **entry**, and the **spends** that called each entry (right). It opens as a tab in the editor area: from the rail, from **View → Covenant graph**, or with a right-click in an open `.sil` file → **Visualize in Covenant Graph**.

Everything comes from HardKAS records in `.hardkas/artifacts/silver` (compile, deploy and spend records). What has not happened is not drawn. When there is more than one contract to show, a picker at the top lists the contracts of the last compile ("compiled now") and every contract with a deploy record ("deployed"). Covenant chains and KCC-20 tokens are not drawn here: the Covenants tab of [Deploy & Run](./deploy-and-run.md) lists them.

Click a node to see its values in the **inspector** (address, locking script, constructor, entries, transactions and outpoints) with copy buttons and a button that opens its record. **Source** and **Compile record** at the top open the contract and its compile record.

## Checking against the node

Records say what the CLI did, not what the chain holds. On **Local node**, with the node running, the view asks the node what is at the contract's address (`hardkas rpc utxos`): once per address, again after each deploy or spend made from the IDE, and when you press **Check on node** (**Check again** once it has an answer). The legend at the bottom left says what the check found and when.

| Badge | Meaning |
| --- | --- |
| **on chain** | The deploy's coins are still there. |
| **spent** | A spend record used them. |
| **spent on chain** | Gone from the node, but no spend record says so (spent elsewhere, or the CLI stopped waiting). |
| **live** | Records only; the node was not asked. |

Coins at the address with no deploy record appear as a dashed node, "Without a record". Usually a deploy whose block came after the CLI stopped waiting ([When nothing confirms](./deploy-and-run.md#when-nothing-confirms)): the coins are locked, but Deploy & Run cannot spend them without the record.
