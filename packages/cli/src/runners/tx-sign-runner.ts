import { resolveHardkasAccount } from "@hardkas/accounts";
import { Hardkas } from "@hardkas/sdk";
import { UI } from "../ui.js";
import { TxPlanArtifact, SignedTxArtifact } from "@hardkas/artifacts";
import { HardkasConfig } from "@hardkas/config";
import { assertMainnetTransactionsDisabled, assertNoHardkasKeyOnMainnet } from "@hardkas/core";

export interface TxSignRunnerInput {
  planArtifact: TxPlanArtifact;
  accountName?: string;
  config: HardkasConfig;
  append?: boolean;
  threshold?: number;
  requiredSigners?: string[];
  workspaceRoot?: string;
  targetName?: string;
  signer?: any;
  /** Where an encrypted account's keystore password comes from (never from argv). */
  passwordEnv?: string;
  passwordStdin?: boolean;
  /** TX-BATCH-1: the password itself, already acquired by the caller (in memory only); nothing else is asked. */
  keystorePassword?: string;
  /** PLAN-AUTHORSHIP-1 (`--foreign-plan`): sign a node-network plan this user did not make here. */
  allowForeignPlan?: boolean;
  /** Machine-readable output: never prompts. */
  json?: boolean;
  /**
   * TX-SEND-URL-1: the node the caller's `--url` names (the `tx send` shortcut, whose plan and send steps use it too). The
   * covenant-input check before signing asks this node instead of the workspace's endpoint. Only from the caller: never
   * read from the plan, whose recorded rpcUrl a hand-written plan could point at another node.
   */
  url?: string;
}

/** Whether signing as `account` needs its owner's keystore password: an encrypted real account (development accounts need none). */
export function accountNeedsKeystorePassword(account: any): boolean {
  return Boolean(
    account?.kind === "kaspa" && account.keystorePath && account.keystoreKind !== "dev-account" && !account.privateKey && !account.privateKeyEnv
  );
}

/**
 * Reusable logic for transaction signing.
 */
export async function runTxSign(input: TxSignRunnerInput): Promise<SignedTxArtifact> {
  const {
    planArtifact,
    accountName,
    config,
    append,
    threshold,
    requiredSigners,
    workspaceRoot,
    targetName,
    signer
  } = input;

  // MAINNET POLICY: the signing refusal first — before the plan's target, a --target or an account is resolved
  // (an unknown spelling or an account lookup used to answer before it) and before the SDK opens (PUBLIC_NETWORK_BLOCKED):
  // without a handed-in `signer`, the permanent own-key ban; refuseMainnetSigning only while
  // MAINNET_WALLET_SIGNING_ENABLED is off (as in this release; with it on and a `signer`, a mainnet plan goes on here; the CLI's only
  // one, the fixture signer, refuses mainnet itself)
  {
    const { refuseMainnetSigning, refuseMainnetOwnKeys, targetNetworkOf } = await import("../mainnet-guard.js");
    const claimed = planArtifact as { networkId?: unknown; execution?: { network?: unknown } };
    const networks = [claimed?.networkId, claimed?.execution?.network, targetNetworkOf(config as any, targetName)];
    if (!signer) refuseMainnetOwnKeys(config as any, networks, "tx sign");
    refuseMainnetSigning(config as any, networks, "tx sign");
  }

  const targetAccountName =
    accountName ||
    planArtifact.from?.accountName ||
    planArtifact.from?.input ||
    planArtifact.from?.address;

  const { resolveArtifactTarget, resolveLegacyArtifactTarget } = await import("@hardkas/config");
  const { assertAccountCompatible, resolveHardkasAccount } = await import("@hardkas/accounts");
  const { LegacyArtifactRequiresExplicitResolutionError } = await import("@hardkas/core");

  let executionTarget: any;
  try {
    const { target: artifactTarget } = resolveArtifactTarget({ artifact: planArtifact as any });
    executionTarget = artifactTarget;
  } catch (e: any) {
    if (e.name === "LegacyArtifactRequiresExplicitResolutionError") {
      console.warn("⚠️ [Legacy] Artifact lacks execution identity. Inferring target from configuration.");
      const { target: legacyTarget } = resolveLegacyArtifactTarget({ artifact: planArtifact as any, config });
      executionTarget = legacyTarget;
    } else {
      throw e;
    }
  }

  if (targetName) {
    // WORKSPACE-AUTHORITY-2: the named target is looked up by the shared resolver (typed EXECUTION_TARGET_NOT_FOUND)
    const { resolveWorkspaceExecution } = await import("@hardkas/config");
    const explicitTarget = resolveWorkspaceExecution({ config, target: targetName }).execution;

    if (
      executionTarget.domain !== explicitTarget.domain ||
      executionTarget.mode !== explicitTarget.mode ||
      executionTarget.network !== explicitTarget.network
    ) {
      throw new Error(`Execution target mismatch. Plan requires ${executionTarget.mode} on ${executionTarget.network}, but --target specified ${explicitTarget.mode} on ${explicitTarget.network}.`);
    }
    executionTarget = explicitTarget;
  }

  const resolvedConfig: any = workspaceRoot ? { ...config, cwd: workspaceRoot } : { ...config };

  const account = resolveHardkasAccount({ nameOrAddress: targetAccountName, config: resolvedConfig, executionTarget });
  assertAccountCompatible(account, executionTarget);

  const artifactNetwork = planArtifact.networkId;
  const accountAddressNetwork = getNetworkFromAddress(account.address || "");

  // SDK-MAINNET-BROADCAST-GUARD-1: mainnet signing with a HardKAS key is refused (MAINNET_SIGNING_DISABLED, the product
  // policy shared with the SDK, permanent); no flag lifts it (`--allow-mainnet-signing` was removed on 2026-11-11). A
  // handed-in `signer` is refused here only while MAINNET_WALLET_SIGNING_ENABLED is off (as in this release).
  // (the account/artifact network mismatch below keeps its own refusal; the SDK checks the instance's network too)
  if (!signer) {
    assertNoHardkasKeyOnMainnet([artifactNetwork, executionTarget?.network], "tx sign");
  }
  assertMainnetTransactionsDisabled("sign", [artifactNetwork], "tx sign");

  // Check for network mismatch
  if (artifactNetwork !== accountAddressNetwork && accountAddressNetwork !== "unknown") {
    if (artifactNetwork === "mainnet" || accountAddressNetwork === "mainnet") {
      throw new Error(
        `Network mismatch: Plan is for '${artifactNetwork}' but account is for '${accountAddressNetwork}'. Refusing to sign.`
      );
    }
  }

  // An encrypted real account opens only with its owner's password, read before anything is
  // signed or written: from the named variable, from stdin, or prompted on a terminal (or given by
  // the caller, which read it the same way). It stays in memory for this call. Development accounts
  // (`.hardkas/dev-accounts/`) need none.
  let keystorePassword: string | undefined;
  const acc: any = account;
  if (!signer && accountNeedsKeystorePassword(acc)) {
    const { acquirePassword } = await import("./secrets.js");
    keystorePassword =
      input.keystorePassword ??
      (await acquirePassword({
        env: input.passwordEnv,
        stdin: input.passwordStdin,
        interactive: !input.json,
        message: `Enter the keystore password of account '${acc.name}':`
      }));
  }

  // Open the SDK to perform transaction signing & event emission & SQLite indexing. COVENANT-UTXO-PAYMENT-FILTER-1B: on
  // the plan's network (as `tx send` opens on the signed artifact's), so the node `tx.sign` asks about the inputs is the
  // plan's own.
  const sdk = await Hardkas.open({ cwd: workspaceRoot || process.cwd(), signer, network: executionTarget.network });

  // TX-SEND-URL-1: with an explicit --url, the node asked about the inputs is that one, through the shared endpoint
  // authority (as `tx send` and `accounts consolidate` do). The client is this runner's: it is closed below.
  let urlClient: { close(): Promise<void> } | undefined;
  try {
    if (input.url && executionTarget.mode !== "simulator") {
      const { resolveNodeEndpoint } = await import("@hardkas/config");
      const { JsonWrpcKaspaClient } = await import("@hardkas/kaspa-rpc");
      const rpcUrl = resolveNodeEndpoint({ config: sdk.config.config, networkId: String(executionTarget.network), explicitUrl: input.url }).url;
      // NODE-NETWORK-IDENTITY-1: the inputs are checked only on a node that says it serves the plan's network
      const client = new JsonWrpcKaspaClient({ rpcUrl, expectedNetworkId: String(executionTarget.network) });
      urlClient = client;
      (sdk as any).rpc = client;
    }
  } catch (e) {
    await sdk.close();
    throw e;
  }

  try {
    const signedArtifact = await sdk.tx.sign(planArtifact as any, accountName, {
      ...(append !== undefined ? { append } : {}),
      ...(threshold !== undefined ? { threshold } : {}),
      ...(requiredSigners !== undefined ? { requiredSigners } : {}),
      ...(keystorePassword !== undefined ? { keystorePassword } : {}),
      ...(input.allowForeignPlan === true ? { allowForeignPlan: true } : {})
    });

    return signedArtifact;
  } finally {
    // RESOURCE-LIFECYCLE-1 (RL-I1/RL-I3): the SDK opened above is released here; the signer handed to it is not its own.
    if (urlClient) await urlClient.close().catch(() => {});
    await sdk.close();
  }
}

export function getNetworkFromAddress(address: string): string {
  if (address.startsWith("kaspa:sim_") || address.startsWith("kaspasim:"))
    return "simnet";
  if (address.startsWith("kaspa:")) return "mainnet";
  if (address.startsWith("kaspatest:")) return "testnet-10";
  return "unknown";
}
