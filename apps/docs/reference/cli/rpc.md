---
title: "hardkas rpc commands"
sidebar_label: "hardkas rpc"
description: "Reference for the hardkas rpc commands (info, health, doctor, compare, call, dag, utxos, mempool), with their arguments, options and defaults."
---

# `hardkas rpc`

## `hardkas rpc info`

### Synopsis (Generated)

**Purpose:** Show the node's network, version, sync state and UTXO index

#### Options

- `--url &lt;url&gt;`: Node wRPC endpoint (default: the canonical localnet, ws://127.0.0.1:18210)
- `--network &lt;name&gt;`: Network from the workspace config: its declared endpoint, and the node must prove it serves that network (default: the workspace's network; outside a workspace, the --url or the canonical localnet, unchecked)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas rpc health`

### Synopsis (Generated)

**Purpose:** Check that a Kaspa node answers and is ready (default: the canonical localnet, ws://127.0.0.1:18210; --url or --network for another)

#### Options

- `--url &lt;url&gt;`: Node wRPC endpoint (default: the canonical localnet, ws://127.0.0.1:18210)
- `--network &lt;name&gt;`: Network from the workspace config: its declared endpoint, and the node must prove it serves that network (default: the workspace's network; outside a workspace, the --url or the canonical localnet, unchecked)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)
- `--wait`: Wait until healthy
- `--timeout &lt;ms&gt;`: With --wait: how long to wait in ms (default: 60000)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas rpc doctor`

### Synopsis (Generated)

**Purpose:** Probe RPC endpoints: TCP, wRPC connection, server and DAG info (http:// endpoints without port 18210 are probed as EVM JSON-RPC)

#### Options

- `--endpoints &lt;urls...&gt;`: Endpoints to probe, separated by spaces (commas are not split)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)

---

## `hardkas rpc compare`

### Synopsis (Generated)

**Purpose:** Read several nodes side by side, read-only: identity, lag, the UTXOs of addresses, one look at a transaction. Differences the nodes' lag accounts for are lag, others disagreements (exit 1); when no node can be read, nothing is compared (exit 1, MULTINODE_NO_NODE_REACHABLE). Nothing is sent; agreement among nodes is not consensus validation

#### Options

- `--endpoints &lt;urls...&gt;`: Node wRPC endpoints to read, separated by spaces (two or more; wss:// required on public networks)
- `--network &lt;id&gt;`: The network every node must say it serves (e.g. simnet, testnet-10, mainnet); a node serving another is not read
- `--address &lt;addresses...&gt;`: Compare the UTXOs of these addresses (privacy note: a batched query links addresses to your IP unless --isolate-addresses is set)
- `--isolate-addresses` (Default: `false`): Query one address per separate node connection instead of batching all addresses together
- `--since &lt;hash&gt;`: With --tx: a chain block every node holds to look from (default: each node's pruning point)
- `--tx &lt;txId&gt;`: Look at this transaction on every node
- `--lag-threshold &lt;daa&gt;`: DAA score behind the most advanced synced node beyond which a node is lagging (default: 100)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas rpc call`

### Synopsis (Generated)

**Purpose:** Call any RPC method by name on the local node, for methods a CUSTOM node build adds (HARDKAS_KASPAD_IMAGE). Allowed only while the managed localnet runs a verified custom node: with the official node, use the typed commands

#### Arguments

- `&lt;method&gt;` (Required): 

#### Options

- `--params &lt;json&gt;`: The request params as a JSON object (default: &#123;&#125;)
- `--params-file &lt;path&gt;`: Read the params JSON object from a file instead (what a program calling hardkas uses, so no shell touches the quotes)
- `--timeout &lt;ms&gt;`: How long to wait for the answer in ms (default: 15000)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas rpc dag`

### Synopsis (Generated)

**Purpose:** Show the node's DAG: network, virtual DAA score, sink and tips

#### Options

- `--url &lt;url&gt;`: Node wRPC endpoint (default: the canonical localnet, ws://127.0.0.1:18210)
- `--network &lt;name&gt;`: Network from the workspace config: its declared endpoint, and the node must prove it serves that network (default: the workspace's network; outside a workspace, the --url or the canonical localnet, unchecked)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas rpc utxos`

### Synopsis (Generated)

**Purpose:** Show the UTXOs the node holds for an address

#### Arguments

- `&lt;address&gt;` (Required): 

#### Options

- `--url &lt;url&gt;`: Node wRPC endpoint (default: the canonical localnet, ws://127.0.0.1:18210)
- `--network &lt;name&gt;`: Network from the workspace config: its declared endpoint, and the node must prove it serves that network (default: the workspace's network; outside a workspace, the --url or the canonical localnet, unchecked)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)
- `--json` (Default: `false`): Output as JSON

---

## `hardkas rpc mempool`

### Synopsis (Generated)

**Purpose:** Look up a transaction in the node's mempool, or list what the mempool holds

#### Arguments

- `&lt;txId&gt;` (Optional): 

#### Options

- `--url &lt;url&gt;`: Node wRPC endpoint (default: the canonical localnet, ws://127.0.0.1:18210)
- `--network &lt;name&gt;`: Network from the workspace config: its declared endpoint, and the node must prove it serves that network (default: the workspace's network; outside a workspace, the --url or the canonical localnet, unchecked)
- `--insecure-transport` (Default: `false`): Allow plaintext ws:// or http:// on a non-loopback public network endpoint (UNSAFE: exposes addresses, UTXOs and node responses in transit)
- `--json` (Default: `false`): Output as JSON

---

