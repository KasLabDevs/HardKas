import { Hardkas } from "./index.js";
import { HardkasAccount, resolveHardkasAccount, LazyAccountAuthorizer, StaticSignatureScriptAuthorizer } from "@hardkas/accounts";
import { formatSompiToKas } from "@hardkas/core";
import { assertSdkMayConnect } from "./mainnet-lockdown.js";

/**
 * HardKAS Accounts Module
 * @alpha
 */
export class HardkasAccounts {
  constructor(private sdk: Hardkas) {}

  /**
   * Resolves an account by name or address — for the execution target given, else for the world this SDK instance
   * runs on (WORKSPACE-AUTHORITY-2: the identities follow the same resolved target as the plans, never the config's
   * default while the instance runs elsewhere).
   */
  async resolve(
    nameOrAddress: string,
    executionTarget: import("@hardkas/core").HardkasExecutionTarget = this.sdk.execution
  ): Promise<HardkasAccount> {
    return resolveHardkasAccount({
      nameOrAddress,
      config: { ...this.sdk.config.config, cwd: this.sdk.workspace.root } as any,
      executionTarget
    });
  }

  /**
   * Fetches the balance for an account.
   */
  async getBalance(
    accountNameOrAddress: string
  ): Promise<{ sompi: bigint; formatted: string }> {
    // MAINNET POLICY: a mainnet balance is a mainnet read, refused here only while MAINNET_CONNECTIONS_ENABLED is off (on in
    // this build)
    assertSdkMayConnect(this.sdk, "sdk.accounts.getBalance");
    const account = await this.resolve(accountNameOrAddress);
    if (!account.address)
      throw new Error(`Account ${accountNameOrAddress} has no address`);

    const { balanceSompi } = await this.sdk.rpc.getBalanceByAddress(account.address);
    const sompi = BigInt(balanceSompi);

    return {
      sompi,
      formatted: formatSompiToKas(sompi)
    };
  }

  /**
   * Alias for getBalance.
   */
  async balance(accountNameOrAddress: string) {
    return this.getBalance(accountNameOrAddress);
  }

  /**
   * Derives a new random account on the fly.
   */
  async derive(name: string): Promise<HardkasAccount> {
    throw new Error("derive not implemented yet");
  }

  /**
   * Lists available accounts in the current context.
   */
  async list(): Promise<Record<string, unknown>[]> {
    const { listHardkasAccounts, describeAccount } = await import("@hardkas/accounts");
    // the identities of the world this instance runs on (WORKSPACE-AUTHORITY-2)
    const accounts = listHardkasAccounts({ ...this.sdk.config.config, cwd: this.sdk.workspace.root } as any, this.sdk.execution);
    return accounts.map((a) => describeAccount(a));
  }

  /**
   * Funds an account from another account (defaults to 'default' account).
   */
  async fund(
    accountNameOrAddress: string,
    options?: { from?: string; amount?: string | bigint }
  ): Promise<any> {
    let from = options?.from;
    const amount = options?.amount || "10"; // 10 KAS default

    if (!from) {
      const accountsList = await this.list();
      const accounts = accountsList.map((a: any) => a.name);
      if (accounts.includes("faucet")) {
        from = "faucet";
      } else if (accounts.includes("simulated_faucet")) {
        from = "simulated_faucet";
      } else if (
        (this.sdk.network as string) === "simulated" &&
        accounts.includes("alice")
      ) {
        from = "alice";
      } else {
        throw new Error(
          "No funding account available.\nFor simulated mode, run Hardkas.create({ network: 'simulated', autoBootstrap: true })\nor call accounts.fund(target, { from: 'alice' })."
        );
      }
    }

    if (from === accountNameOrAddress) {
      throw new Error(`Cannot fund account '${accountNameOrAddress}' from itself.`);
    }
    const plan = await this.sdk.tx.plan({
      from,
      to: accountNameOrAddress,
      amount
    });
    const signed = await this.sdk.tx.sign(plan, from);
    if ((this.sdk.network as string) === "simulated") {
      return this.sdk.tx.simulate(signed);
    } else {
      return this.sdk.tx.send(signed);
    }
  }

  /**
   * Creates an explicit local dev signer for WalletToolkit.
   * Do not use for production custody.
   */
  async createDevSigner(accountNameOrAddress: string) {
    const { createDevSigner } = await import("@hardkas/accounts");
    return createDevSigner(this.sdk.workspace.root, accountNameOrAddress);
  }

  /**
   * Creates an authorizer that lazily resolves an account's private key for signing.
   */
  privateKeyAuthorizer(accountName: string) {
    return new LazyAccountAuthorizer(accountName, this.sdk.workspace.root);
  }

  /**
   * Creates an authorizer that injects a static signature script into an input.
   */
  staticSignatureScriptAuthorizer(signatureScript: string) {
    return new StaticSignatureScriptAuthorizer(signatureScript);
  }
}
