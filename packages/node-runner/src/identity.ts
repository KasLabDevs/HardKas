import {
  managedNodeExpectation,
  assertNodeIdentityVerified,
  endpointNodeExpectation,
  probeNodeIdentity,
  type NodeIdentityExpectation,
  type NodeIdentityRecord,
  assertMainnetConnectionsDisabled,
  assertSecureEndpointTransport,
  mainnetConnectionDisabledError,
  redactUrlCredentials
} from "@hardkas/core";
import { JsonWrpcKaspaClient } from "@hardkas/kaspa-rpc";

type ServerReport = {
  networkId: string;
  serverVersion: string;
  isSynced?: boolean;
  rpcApiVersion?: number;
  rpcApiRevision?: number;
  hasUtxoIndex?: boolean;
};

async function getServerInfo(url: string): Promise<ServerReport> {
  const client = new JsonWrpcKaspaClient({ rpcUrl: url, timeoutMs: 10000 });
  try {
    // INT9-A: the node's own getServerInfo answer (network, version, RPC protocol version/revision, UTXO index, sync)
    const info: any = await client.getServerInfo();
    return {
      networkId: info.networkId,
      serverVersion: info.serverVersion,
      isSynced: info.isSynced,
      ...(typeof info.rpcApiVersion === "number" ? { rpcApiVersion: info.rpcApiVersion } : {}),
      ...(typeof info.rpcApiRevision === "number" ? { rpcApiRevision: info.rpcApiRevision } : {}),
      ...(typeof info.hasUtxoIndex === "boolean" ? { hasUtxoIndex: info.hasUtxoIndex } : {})
    };
  } finally {
    await (client as any).close?.().catch?.(() => {});
  }
}

/**
 * Proves which node HardKAS is talking to: container identity + image digest +
 * endpoint ownership + the network/version the node reports. Defaults to the
 * managed localnet node: the official one, or the custom image HARDKAS_KASPAD_IMAGE names (managedNodeExpectation).
 * Never throws for a mismatch; see `verified`.
 * INT9-A: the record's `sync` says what the node reported about its sync state, apart from the identity verdict.
 */
export function verifyNodeIdentity(options: { expected?: NodeIdentityExpectation } = {}): Promise<NodeIdentityRecord> {
  return probeNodeIdentity({ expected: options.expected ?? managedNodeExpectation(process.env), getServerInfo });
}

/**
 * MAINNET POLICY (lockdown oracle O4): while MAINNET_CONNECTIONS_ENABLED is off, a probe whose node answered mainnet (the
 * transport refused it after that one identity answer) fails with THAT code, MAINNET_CONNECTION_DISABLED, never the
 * generic NODE_IDENTITY_UNVERIFIED with the mainnet refusal buried in its text. The switch is on in this build: the
 * transport does not refuse that answer, and the network it names is checked against the expected one like any other.
 */
function refuseMainnetAnswer(record: NodeIdentityRecord, url: string): NodeIdentityRecord {
  if (record.problems.some((p) => /MAINNET_CONNECTION_DISABLED/.test(p))) {
    throw mainnetConnectionDisabledError(`the node at ${redactUrlCredentials(url)} says it serves mainnet`, { endpoint: redactUrlCredentials(url) }, "identity-only");
  }
  return record;
}

/** verifyNodeIdentity, failing closed (NODE_IDENTITY_UNVERIFIED) on any mismatch. */
export async function requireNodeIdentity(options: { expected?: NodeIdentityExpectation } = {}): Promise<NodeIdentityRecord> {
  const record = await verifyNodeIdentity(options);
  return assertNodeIdentityVerified(refuseMainnetAnswer(record, record.observed.server?.url ?? "the canonical localnet"));
}

/**
 * L1-CORE-1 B3: a rusty-kaspad HardKAS does not manage, proven by what it reports at `url` (getServerInfo: the network
 * it must serve, this release's reference version, not the simulator). No container is inspected; the record says
 * `verification: "endpoint"`. Fails closed (NODE_IDENTITY_UNVERIFIED).
 * INT9-A (I-3b): being synced is no longer part of this identity; an operation that needs the current chain state
 * requires it separately (`assertNodeSynced`), on this node and on the managed localnet alike.
 */
export async function requireEndpointIdentity(url: string, network: string): Promise<NodeIdentityRecord> {
  return assertNodeIdentityVerified(refuseMainnetAnswer(await verifyEndpointIdentity(url, network), url));
}

/**
 * INT9-C5: the endpoint check of {@link requireEndpointIdentity}, never throwing for a mismatch (see `verified`): what
 * `hardkas silver doctor` and `hardkas capabilities` report for a node HardKAS does not manage.
 */
export async function verifyEndpointIdentity(url: string, network: string, options?: { allowInsecureTransport?: boolean }): Promise<NodeIdentityRecord> {
  assertMainnetConnectionsDisabled([network], `the identity of the node at ${redactUrlCredentials(url)}`);
  assertSecureEndpointTransport(url, {
    networkId: network,
    allowInsecureTransport: options?.allowInsecureTransport,
    context: "verifyEndpointIdentity"
  });
  return probeNodeIdentity({ expected: endpointNodeExpectation(url, network), getServerInfo });
}
