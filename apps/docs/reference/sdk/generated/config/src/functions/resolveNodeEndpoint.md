[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [config/src](../README.md) / resolveNodeEndpoint

# Function: resolveNodeEndpoint()

> **resolveNodeEndpoint**(`options`): [`ResolvedNodeEndpoint`](../interfaces/ResolvedNodeEndpoint.md)

Defined in: packages/config/src/endpoint.ts:74

The node endpoint for a network, by the rules above; throws NETWORK_ENDPOINT_REQUIRED instead of guessing.
MAINNET POLICY: while MAINNET_CONNECTIONS_ENABLED is off, first of all, a network of the mainnet type — the name asked
for or the network its config entry declares (an alias such as "prod" declaring `network: "mainnet"`, `kaspa`,
`mainnet-1`, `kaspa-mainnet`) — gets NO endpoint: MAINNET_CONNECTION_DISABLED, before an explicit `--url`, a declared
`rpcUrl` or a default is even read, so every client path that asks this authority for a node (CLI and SDK) is refused
here, before any connection. The switch is on in this build: a mainnet network follows the rules above like any
public network (`--url`, else a declared `rpcUrl`, `wss://` for a remote node unless insecure transport is allowed;
never a default).

## Parameters

### options

#### allowInsecureTransport?

`boolean`

#### config

[`HardkasConfig`](../interfaces/HardkasConfig.md)

#### explicitUrl?

`string`

#### networkId

`string`

## Returns

[`ResolvedNodeEndpoint`](../interfaces/ResolvedNodeEndpoint.md)
