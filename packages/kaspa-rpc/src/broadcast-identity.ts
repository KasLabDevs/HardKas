import { isMainnetNetworkId, isSimnetNetworkId, MAINNET_BROADCAST_ENABLED, networkTypeOf, redactUrlCredentials } from "@hardkas/core";
import { NodeNetworkIdentityError, NodeSyncError, RpcError } from "./errors.js";

/*
 * MAINNET-PERIMETER-1 (B1/B2) · the node's identity, decided right before a broadcast. A broadcast goes out only when
 * TWO of the node's own answers — getServerInfo.networkId and getBlockDagInfo.network (both the node's configured
 * network in rusty-kaspa, rpc/service) — name one network and, when the caller uses the node as a given network, is
 * exactly that network; a network of the mainnet type only when the caller uses the node as mainnet and
 * MAINNET_BROADCAST_ENABLED is on (the internal validation profile; off in this release). A node that does not say, or whose answers disagree, gets nothing.
 * This holds whatever was verified when the connection opened (a node may change what it says) and whatever client
 * is used (the SDK's, one a caller injects, or an exported transport used directly).
 */

/**
 * A network id as the node and HardKAS spell it, compared exactly: case-insensitive, `kaspa-` prefix ignored. HardKAS's
 * `simulated` is its simnet world without a node (config `networks.simulated`, kind "simulated"): when a test seam gives
 * such an instance a node, that node must be simnet.
 */
export function canonicalNetworkId(id: string): string {
  const n = id.trim().toLowerCase().replace(/^kaspa-/, "");
  return n === "simulated" ? "simnet" : n === "kaspa" ? "mainnet" : n;
}
const canonical = canonicalNetworkId;

/** A usable network name from one answer; "unknown" / empty / "undefined" say nothing. */
export function namedNetwork(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  return v === "" || v === "undefined" || v.toLowerCase() === "unknown" ? undefined : v;
}

export interface BroadcastIdentityAnswers {
  /** getServerInfo.networkId, when the node gave one. */
  readonly server: string | undefined;
  /** getBlockDagInfo.network, when the node gave one. */
  readonly dag: string | undefined;
  /** The network the caller uses this node as, when it says. */
  readonly expected?: string | undefined;
  /** The endpoint, without credentials. */
  readonly endpoint: string;
}

/** MAINNET_BROADCAST_DISABLED, naming what said mainnet: the network the caller uses the node as, or one of its answers. */
function mainnetBroadcastRefusal(a: BroadcastIdentityAnswers, expected: string): NodeNetworkIdentityError {
  const observed = [a.server, a.dag].find((n) => isMainnetNetworkId(n)) ?? a.server ?? a.dag;
  const said =
    a.server !== undefined && a.dag !== undefined && canonical(a.server) !== canonical(a.dag)
      ? ` names two networks (getServerInfo: ${a.server}, getBlockDagInfo: ${a.dag})`
      : observed !== undefined
        ? ` serves ${observed}`
        : "";
  const usedAs = a.expected !== undefined ? ` (used as ${a.expected})` : "";
  return new NodeNetworkIdentityError(
    "MAINNET_BROADCAST_DISABLED",
    MAINNET_BROADCAST_ENABLED
      ? // broadcasts are on: this is a send made for another network that reached a node naming mainnet
        `HardKAS sends to a mainnet node only a transaction sent for mainnet: the node at ${a.endpoint}${said}${usedAs}. Nothing was sent.`
      : `Mainnet broadcast is disabled in HardKAS: the node at ${a.endpoint}${said}${usedAs}. No flag, option or configuration enables it. Nothing was sent.`,
    { expected, ...(observed !== undefined ? { observed } : {}), endpoint: a.endpoint }
  );
}

/**
 * Throws the typed refusal for a broadcast the node's identity does not allow; returns the node's network otherwise.
 * FINDINGS-CHECK 2026-12-02: the mainnet decision comes FIRST, as everywhere in the mainnet policy. While
 * MAINNET_BROADCAST_ENABLED is off, a caller using the node as mainnet, or a node naming mainnet in EITHER answer, is
 * MAINNET_BROADCAST_DISABLED before its identity is judged unknown or incoherent; with it on (this build), so is a node
 * naming mainnet in either answer to a caller that does not use it as mainnet, and a caller using it as mainnet goes on
 * to the identity checks below. With one answer missing, or two answers that disagree, it used to be
 * NODE_NETWORK_UNKNOWN / NODE_NETWORK_MISMATCH (nothing was sent either way).
 */
export function decideBroadcastIdentity(a: BroadcastIdentityAnswers): string {
  const expected = a.expected ?? "a non-mainnet network";
  if (!MAINNET_BROADCAST_ENABLED) {
    if (isMainnetNetworkId(a.expected) || isMainnetNetworkId(a.server) || isMainnetNetworkId(a.dag)) throw mainnetBroadcastRefusal(a, expected);
  } else if (!isMainnetNetworkId(a.expected) && (isMainnetNetworkId(a.server) || isMainnetNetworkId(a.dag))) {
    // Phase 2: callers without an explicit mainnet expectation must still never broadcast to a mainnet node.
    throw mainnetBroadcastRefusal(a, expected);
  }
  if (a.server === undefined || a.dag === undefined) {
    throw new NodeNetworkIdentityError(
      "NODE_NETWORK_UNKNOWN",
      `The node at ${a.endpoint} did not say which network it serves before a broadcast (getServerInfo: ${a.server ?? "none"}, ` +
        `getBlockDagInfo: ${a.dag ?? "none"}): HardKAS sends nothing to a node it cannot identify. Nothing was sent.`,
      { expected, ...(a.server ?? a.dag ? { observed: a.server ?? a.dag } : {}), endpoint: a.endpoint }
    );
  }
  if (canonical(a.server) !== canonical(a.dag)) {
    throw new NodeNetworkIdentityError(
      "NODE_NETWORK_MISMATCH",
      `The node at ${a.endpoint} names two networks (getServerInfo: ${a.server}, getBlockDagInfo: ${a.dag}): HardKAS sends nothing ` +
        `to a node whose identity is incoherent. Nothing was sent.`,
      { expected, observed: `${a.server} / ${a.dag}`, endpoint: a.endpoint }
    );
  }
  if (a.expected !== undefined && canonical(a.server) !== canonical(a.expected)) {
    throw new NodeNetworkIdentityError(
      "NODE_NETWORK_MISMATCH",
      `The node at ${a.endpoint} serves ${a.server}, not ${a.expected}: HardKAS refuses to send to it as ${a.expected}. Nothing was sent.`,
      { expected: a.expected, observed: a.server, endpoint: a.endpoint }
    );
  }
  return a.server;
}

/*
 * RC1 · D3 · the node's sync, decided before a broadcast by a caller that does not hold a client which already refuses
 * an unsynced node at connection (the CLI's does, INT9-A I-3b): the SDK's tx.send and the wallet toolkit. Only
 * `getServerInfo.isSynced === true` lets the broadcast go on; false, a missing or non-boolean value, a client with no
 * getServerInfo, or a read that fails with anything but an RPC failure → NodeSyncError (NODE_NOT_SYNCED). An RPC failure
 * (connection lost, timeout) propagates as it is. rusty-kaspad v2.1.0 itself accepts a submitTransaction while it says it
 * is not synced (probed on simnet, RC1 R1 evidence 01): the refusal is HardKAS's. The explicit escape
 * (`allowUnsynced`) is the caller's to validate — local networks only, see `unsyncedBroadcastAllowedOn`.
 */

/** RC1 · D3: the networks where a caller may explicitly broadcast to a node that does not say it is synced. */
export function unsyncedBroadcastAllowedOn(network: string | undefined): boolean {
  return isSimnetNetworkId(network) || networkTypeOf(network) === "devnet";
}

/** What the node said about its sync, as the check read it (never recorded). */
export interface BroadcastNodeSync {
  readonly isSynced: boolean | undefined;
  /** True only when the node did not say it is synced and the caller allowed it explicitly. */
  readonly allowedUnsynced: boolean;
}

/** RC1 · D3: asks the node, now, whether it is synced; refuses (NODE_NOT_SYNCED) unless it says so or `allowUnsynced`. */
export async function assertBroadcastNodeSynced(
  rpc: unknown,
  args: { endpoint: string | undefined; expected: string; allowUnsynced?: boolean; operation: string }
): Promise<BroadcastNodeSync> {
  const client = rpc as { getServerInfo?: () => Promise<unknown> } | undefined;
  let info: { isSynced?: unknown } | undefined;
  let readFailure: string | undefined;
  if (typeof client?.getServerInfo === "function") {
    try {
      info = (await client.getServerInfo()) as { isSynced?: unknown } | undefined;
    } catch (e) {
      if (e instanceof RpcError) throw e;
      readFailure = e instanceof Error ? e.message : String(e);
    }
  } else {
    readFailure = "the client offers no getServerInfo";
  }
  const isSynced = typeof info?.isSynced === "boolean" ? info.isSynced : undefined;
  if (isSynced === true) return { isSynced, allowedUnsynced: false };
  if (args.allowUnsynced === true) return { isSynced, allowedUnsynced: true };
  const where = args.endpoint ? redactUrlCredentials(args.endpoint) : "the configured node";
  const said =
    isSynced === false
      ? "says it is not synced (getServerInfo.isSynced: false)"
      : readFailure !== undefined
        ? `did not say whether it is synced (getServerInfo: ${readFailure})`
        : "did not say whether it is synced (getServerInfo has no boolean isSynced)";
  throw new NodeSyncError(
    `NODE_NOT_SYNCED: the node at ${where} ${said}: ${args.operation} broadcasts only to a node that says it follows the current ` +
      `chain (a well-identified node is not a synced node). Let it sync (a local node with no peers needs a recent block), ` +
      `then retry; for a controlled simnet or devnet only, pass allowUnsyncedNode: true. Nothing was sent or recorded.`,
    { endpoint: where, expected: args.expected, isSynced }
  );
}

/** The two reads a broadcast check needs, as the HardKAS client interface offers them. */
export interface BroadcastIdentitySource {
  getServerInfo(): Promise<unknown>;
  getBlockDagInfo(): Promise<unknown>;
}

/**
 * The same decision through a HardKAS client (the SDK's own, or one a caller injected): asks both questions now.
 * The client's own typed refusals (its connection-time identity check, a connection failure, a timeout) propagate as
 * they are; any other failure of a read says nothing (NODE_NETWORK_UNKNOWN). Neither is ever a reason to send.
 */
export async function assertBroadcastNodeIdentity(rpc: BroadcastIdentitySource, expected: string | undefined, endpoint: string): Promise<string> {
  // FINDINGS-CHECK 2026-12-02: in Phase 1 a node used as mainnet is refused before it is asked anything;
  // in Phase 2, explicit mainnet targets ask both questions so the node must prove it serves that exact mainnet.
  if (!MAINNET_BROADCAST_ENABLED && isMainnetNetworkId(expected)) return decideBroadcastIdentity({ server: undefined, dag: undefined, expected, endpoint });
  const read = async <T>(f: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof RpcError) throw e;
      return undefined;
    }
  };
  const server: any = typeof rpc?.getServerInfo === "function" ? await read(() => rpc.getServerInfo()) : undefined;
  const dag: any = typeof rpc?.getBlockDagInfo === "function" ? await read(() => rpc.getBlockDagInfo()) : undefined;
  return decideBroadcastIdentity({
    server: namedNetwork(server?.networkId),
    dag: namedNetwork(dag?.networkId ?? dag?.network ?? dag?.networkName),
    expected,
    endpoint
  });
}
