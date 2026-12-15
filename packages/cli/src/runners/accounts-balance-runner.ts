import { loadHardkasConfig, declaredNodeEndpoint, resolveNodeEndpoint } from "@hardkas/config";
import { loadRealAccountStore, getRealDevAccount } from "@hardkas/accounts";
import { JsonWrpcKaspaClient, type KaspaRpcUtxo } from "@hardkas/kaspa-rpc";
import { declaredNetworkIdOf, formatSompiToKas, type NetworkId } from "@hardkas/core";
import { partitionCovenantUtxos } from "@hardkas/tx-builder";
import { invocationWorkspaceRoot, requireExistingWorkspace } from "../workspace-root.js";
import { HardkasCliError, HardkasExitCode } from "../cli-errors.js";

export interface AccountBalanceResult {
  name: string;
  address: string;
  /** The balance as read (the node's, or the simulator state's sum); covenant-bound coins included. */
  balanceSompi: bigint;
  /**
   * RPC-RESPONSE-TOO-LARGE-1: null when the node's UTXO list of the address is too large to read (more than about
   * 277,000 UTXOs, RPC_RESPONSE_TOO_LARGE); `note` then says so. The balance is the node's own total either way.
   */
  utxoCount: number | null;
  network: string;
  /**
   * G7 g (notes cross-check): the listed UTXOs without a covenant id — what a payment, sweep or consolidation may select
   * (every planner leaves covenant-bound UTXOs out). A coinbase output still maturing is counted here. Read from the
   * UTXO list, a second read after the balance's: with coins arriving between the two, spendable + covenant-bound may
   * differ from `balanceSompi`. Null, with the two below, when the list is too large to read (see `utxoCount`).
   */
  spendableSompi: bigint | null;
  /** G7 g: the listed UTXOs that carry a covenant id (KIP-20): they belong to a covenant and are spent only through it. */
  covenantBoundSompi: bigint | null;
  covenantUtxoCount: number | null;
  /** RPC-RESPONSE-TOO-LARGE-1: present only when the UTXO list could not be read for its size (why the counts are null). */
  note?: string;
}

/** G7 g: the amounts of a UTXO list split into plain (spendable by a payment) and covenant-bound. */
export function splitCovenantBalance(utxos: readonly unknown[]): { spendableSompi: bigint; covenantBoundSompi: bigint; covenantUtxoCount: number } {
  const { spendable, covenant } = partitionCovenantUtxos(utxos);
  const sum = (list: readonly unknown[]) => list.reduce<bigint>((acc, u) => acc + BigInt((u as { amountSompi?: bigint | number | string }).amountSompi ?? 0), 0n);
  return { spendableSompi: sum(spendable), covenantBoundSompi: sum(covenant), covenantUtxoCount: covenant.length };
}

export interface AccountsBalanceOptions {
  identifier: string; // name or address
  network?: string;
  provider?: string;
  url?: string;
  local?: boolean;
  /** MB-06: opt in to plaintext ws:// on a non-loopback public network endpoint. */
  allowInsecureTransport?: boolean;
}

export async function runAccountsBalance(
  options: AccountsBalanceOptions
): Promise<AccountBalanceResult> {
  // 1. Resolve Address
  let address = options.identifier;
  let name = "Unknown";

  // Try to find in project config · WORKSPACE-AUTHORITY-1 (WA-I0): the invocation's one workspace
  const workspaceRoot = invocationWorkspaceRoot();
  const loadedConfig = await loadHardkasConfig({ workspaceRoot });
  const projectAccount = loadedConfig.config.accounts?.[options.identifier];

  if (projectAccount) {
    address = projectAccount.address ?? "";
    name = options.identifier;
  } else {
    // Try to find in the same workspace's real account store (read only; absent → null)
    const store = await loadRealAccountStore({ cwd: workspaceRoot });
    const realAccount = store ? getRealDevAccount(store, options.identifier) : null;
    if (realAccount) {
      address = realAccount.address ?? "";
      name = realAccount.name;
    }
  }

  // 2. Setup RPC Client or Local Backend
  // #3 (accounts balance network): without --network the workspace's own default target decides
  // (its `execution` contract, else its legacy `defaultNetwork`), never a hardcoded simnet.
  const { resolveProvider, resolveNewIntentTarget } = await import("@hardkas/config");
  let configuredNetwork = "simulated";
  try {
    configuredNetwork = resolveNewIntentTarget({ config: loadedConfig.config }).network;
  } catch {
    // no target declared anywhere: the simulator, as everywhere else in HardKAS
  }
  const balanceNetwork = options.network ?? configuredNetwork;

  // HARDKAS-NETWORK-PORTABILITY-1 (C1): a name found neither in the config nor in the real store is resolved like every
  // other account (keystores, dev accounts, the simnet presets — on simnet only), for the network the balance is read
  // on. A name that is no account there is a typed refusal: it used to be sent to the node as an address
  // ("The address prefix is missing", UNKNOWN_ERROR).
  // (the simulator backend resolves names against its own state below)
  if (balanceNetwork !== "simulated" && address === options.identifier && !/^kaspa(test|sim|dev)?:/.test(options.identifier)) {
    const { resolveHardkasAccount } = await import("@hardkas/accounts");
    try {
      const account: any = resolveHardkasAccount({
        nameOrAddress: options.identifier,
        config: { ...loadedConfig.config, cwd: workspaceRoot } as any,
        executionTarget: { mode: "rpc", domain: "kaspa-l1", network: balanceNetwork } as any
      });
      if (!account?.address) throw new Error(`Account '${options.identifier}' has no address`);
      address = account.address;
      name = account.name ?? options.identifier;
    } catch (e: any) {
      throw new HardkasCliError("ACCOUNT_NOT_FOUND", String(e?.message ?? e), { exitCode: HardkasExitCode.USAGE_ERROR });
    }
  }
  // TESTNET-PORT-COLLISION-1 (D-TPC-2): the endpoint the USER declared (a built-in public entry declares none)
  const declaredRpcUrl = declaredNodeEndpoint(loadedConfig.config, balanceNetwork);
  const provider = resolveProvider({
    network: balanceNetwork,
    provider: options.provider,
    url: options.url,
    // WORKSPACE-AUTHORITY-2 (closeout): the endpoint the network declares, the same the SDK uses
    networkRpcUrl: declaredRpcUrl
  });

  const network = provider.network;
  const isSimulated = options.local || provider.mode === "simulator";

  if (isSimulated) {
    // WORKSPACE-AUTHORITY-1: the simulator state of the invocation's one workspace (WA-I0), from any of its directories,
    // read without ever creating it (WA-I3): a balance is never computed from a state made up for the occasion.
    const { loadLocalnetState, getDefaultLocalnetStatePath, getSpendableUtxos, resolveMatchAddress } =
      await import("@hardkas/localnet");
    const workspace = requireExistingWorkspace("accounts balance");
    const statePath = getDefaultLocalnetStatePath(workspace.root);
    const localState = await loadLocalnetState(statePath);
    if (!localState) {
      throw new HardkasCliError(
        "SIMULATOR_STATE_NOT_FOUND",
        `There is no simulator state in ${workspace.root} (${statePath} does not exist); 'accounts balance' reads it and creates none. 'hardkas init' or the first simulated transaction creates it.`,
        { exitCode: HardkasExitCode.RUNTIME_FAILURE }
      );
    }
    const utxos = getSpendableUtxos(localState, address);
    const balanceSompi = utxos.reduce((acc, u) => acc + BigInt(u.amountSompi), 0n);
    // Demo-ready · E26: report the identity the query used — the simulator state's account and
    // the address its UTXOs are read from — not the raw input ("Account: Unknown / Address: alice").
    const queried = resolveMatchAddress(localState, address);
    const stateAccount = localState.accounts?.find((a) => a.address === queried);

    return {
      name: stateAccount?.name ?? name,
      address: queried,
      balanceSompi,
      utxoCount: utxos.length,
      network: "simulated",
      ...splitCovenantBalance(utxos)
    };
  } else {
    // TESTNET-PORT-COLLISION-1: the shared endpoint authority — given, declared, a local network's default, or
    // NETWORK_ENDPOINT_REQUIRED before any connection
    const rpcUrl = resolveNodeEndpoint({
      config: loadedConfig.config,
      networkId: network,
      explicitUrl: provider.endpoint,
      ...(options.allowInsecureTransport === true ? { allowInsecureTransport: true } : {})
    }).url;

    const effectiveNetwork = declaredNetworkIdOf(loadedConfig.config, network) ?? network;

    // M4: the address is judged by its prefix before any connection
    (await import("./address-network-guard.js")).assertAddressReadable(address, effectiveNetwork, "accounts balance");

    // NODE-NETWORK-IDENTITY-1: a balance is read only from a node that says it serves the queried network
    const client = new JsonWrpcKaspaClient({
      rpcUrl,
      expectedNetworkId: effectiveNetwork,
      ...(options.allowInsecureTransport === true ? { allowInsecureTransport: true } : {})
    });

    try {
      // the total is the node's own (getBalancesByAddresses: one number, whatever the UTXO count)
      const balance = await client.getBalanceByAddress(address);
      let utxos: KaspaRpcUtxo[];
      try {
        utxos = await client.getUtxosByAddress(address);
      } catch (e) {
        // RPC-RESPONSE-TOO-LARGE-1: the list is only for the counts and the covenant split; an address whose list is
        // too large to read still has its balance (it failed here with UNKNOWN_ERROR). Any other failure is the command's.
        if ((e as { code?: unknown } | null | undefined)?.code !== "RPC_RESPONSE_TOO_LARGE") throw e;
        return {
          name,
          address,
          balanceSompi: balance.balanceSompi,
          utxoCount: null,
          network,
          spendableSompi: null,
          covenantBoundSompi: null,
          covenantUtxoCount: null,
          note:
            "UTXOs not counted: the node's UTXO list of this address is larger than the 100 MiB HardKAS reads in one RPC message " +
            "(more than about 277,000 UTXOs; RPC_RESPONSE_TOO_LARGE), so the UTXO count and the spendable/covenant-bound split " +
            "are unknown. The balance is the node's own total. Commands that need the list (tx plan, accounts consolidate, " +
            "rpc utxos) fail for this address until paginated UTXO reads exist."
        };
      }

      return {
        name,
        address,
        balanceSompi: balance.balanceSompi,
        utxoCount: utxos.length,
        network,
        // G7 g: the balance is the node's, covenant-bound coins included, while every planner refuses to spend them
        ...splitCovenantBalance(utxos)
      };
    } finally {
      await client.close();
    }
  }
}
