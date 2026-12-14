import { getOutput } from "../output.js";
import { Hardkas } from "@hardkas/sdk";
import { resolveExecutionTarget } from "@hardkas/config";
import { assertMainnetTransactionsDisabled, assertNoHardkasKeyOnMainnet, declaredNetworkIdOf } from "@hardkas/core";

export interface AccountsConsolidateOptions {
  account: string;
  network?: string | undefined;
  provider?: string | undefined;
  url?: string | undefined;
  targetUtxos: number;
  batchSize: number;
  minUtxo?: bigint | undefined;
  dryRun: boolean;
  execute: boolean;
  yes: boolean;
  allowMainnet: boolean;
  json: boolean;
  /** CONSOLIDATE-PASSWORD-1: where an encrypted account's keystore password comes from (never from argv). */
  passwordEnv?: string | undefined;
  passwordStdin?: boolean | undefined;
}

export async function runAccountsConsolidate(options: AccountsConsolidateOptions) {
  // BETA-FIX W2 · AUX-11: executing needs --yes (on every network, as this command always required), refused with tx
  // send's code and envelope BEFORE the SDK is opened, any node is read, any password asked or anything planned (it used
  // to be a plain error after the node's UTXOs were read). Mainnet is refused before that (MAINNET_BROADCAST_DISABLED)
  // only while MAINNET_BROADCAST_ENABLED is off, as in this release; with it on, mainnet gets this refusal too (an --execute
  // with --yes meets the own-key ban below, MAINNET_SIGNING_DISABLED).
  if (options.execute && !options.yes) {
    const { refuseMainnetBroadcast, workspaceConfigForGuard, workspaceNetworkOf } = await import("../mainnet-guard.js");
    const config = await workspaceConfigForGuard(process.cwd());
    refuseMainnetBroadcast(config, [options.network], "accounts consolidate", options.network === undefined);
    const { declineUnconfirmedBroadcast } = await import("../broadcast-confirmation.js");
    declineUnconfirmedBroadcast({
      command: "accounts consolidate",
      network: String(options.network ?? (config as any)?.defaultNetwork ?? workspaceNetworkOf(config) ?? "simnet"),
      json: options.json,
      nothingDone: "Nothing was read, planned, signed, broadcast or written (--execute broadcasts: without --yes it is refused, on every network)."
    });
  }
  // WORKSPACE-AUTHORITY-2 (closeout): the SDK instance is opened on the network the command works on — an instance is
  // never re-pointed by a per-call option, so `--network` decides at open (as `tx send` does), else the workspace's
  // execution contract.
  const sdk = await Hardkas.open({ cwd: process.cwd(), ...(options.network ? { network: options.network } : {}) });
  // RESOURCE-LIFECYCLE-1 (RL-I1/RL-I3): this command opened the SDK and may hand it a client of its own; both are
  // released whatever the command ends with. sdk.close() releases only the SDK's own client, never the handed one.
  const created: Array<{ close(): void | Promise<void> }> = [];
  try {
    return await consolidate(options, sdk, created);
  } finally {
    for (const client of created) await client.close();
    await sdk.close();
  }
}

async function consolidate(options: AccountsConsolidateOptions, sdk: Hardkas, created: Array<{ close(): void | Promise<void> }>) {
  const resolvedName = options.network || sdk.config.config.defaultNetwork || "simnet";

  // SDK-MAINNET-BROADCAST-GUARD-1: executing a consolidation signs with a HardKAS account and broadcasts — refused on
  // mainnet, with or without --allow-mainnet, before any batch is planned, by the permanent own-key ban
  // (MAINNET_SIGNING_DISABLED); the broadcast check after it (MAINNET_BROADCAST_DISABLED) applies only while
  // MAINNET_BROADCAST_ENABLED is off (as in this release). A dry run only plans, which stays allowed.
  if (options.execute) {
    const resolvedDeclared = declaredNetworkIdOf(sdk.config.config, resolvedName);
    assertNoHardkasKeyOnMainnet([resolvedName, resolvedDeclared, sdk.network], "accounts consolidate");
    assertMainnetTransactionsDisabled("broadcast", [resolvedName, resolvedDeclared, sdk.network], "accounts consolidate");
  }

  const { resolveProvider, declaredNodeEndpoint, resolveNodeEndpoint } = await import("@hardkas/config");
  const provider = resolveProvider({
    network: resolvedName,
    provider: options.provider,
    url: options.url,
    // the instance's resolved mode (every SDK instance carries one; a test double standing in for the SDK may not)
    executionMode: sdk.execution?.mode,
    // WORKSPACE-AUTHORITY-2 (closeout): the endpoint the network declares, the same the SDK uses
    // (TESTNET-PORT-COLLISION-1, D-TPC-2: declared by the USER; a built-in public entry declares none)
    networkRpcUrl: declaredNodeEndpoint(sdk.config.config, resolvedName)
  });

  if (provider.mode !== "simulator") {
    const { JsonWrpcKaspaClient } = await import("@hardkas/kaspa-rpc");
    // TESTNET-PORT-COLLISION-1 (D-TPC-4): the shared endpoint authority — NETWORK_ENDPOINT_REQUIRED, typed, instead of a
    // crash on a missing endpoint, and never an inferred node
    const rpcUrl = resolveNodeEndpoint({ config: sdk.config.config, networkId: resolvedName, explicitUrl: provider.endpoint }).url;
    // NODE-NETWORK-IDENTITY-1: UTXOs are consolidated only on a node that says it serves this network
    const client = new JsonWrpcKaspaClient({ rpcUrl, expectedNetworkId: provider.network });
    created.push(client);
    (sdk as any).rpc = client;
  }

  const resolvedAccount = await sdk.accounts.resolve(options.account);
  if (!resolvedAccount) {
    const err = new Error(`ACCOUNT_NOT_FOUND: Account '${options.account}' not found.`);
    (err as any).code = "ACCOUNT_NOT_FOUND";
    throw err;
  }

  // CONSOLIDATE-PASSWORD-1 (L1-CORE-1 B2): every batch is signed; an encrypted account opens only with its owner's
  // password, read ONCE here, before anything is planned (as `tx batch` does): from the named variable, from stdin, or
  // a prompt on a terminal (never with --json). It stays in memory for this command. A wrong one fails the first
  // signature, before the first broadcast.
  let keystorePassword: string | undefined;
  if (options.execute) {
    const { accountNeedsKeystorePassword } = await import("./tx-sign-runner.js");
    if (accountNeedsKeystorePassword(resolvedAccount)) {
      const { acquirePassword } = await import("./secrets.js");
      keystorePassword = await acquirePassword({
        env: options.passwordEnv,
        stdin: options.passwordStdin,
        interactive: !options.json,
        message: `Enter the keystore password of account '${String((resolvedAccount as any).name ?? options.account)}':`
      });
    }
  }

  let allUtxos: any[] = [];
  try {
    if (provider.mode !== "simulator") {
      const rpcUtxos = await sdk.rpc.getUtxosByAddress(resolvedAccount.address!);
      // COVENANT-UTXO-PAYMENT-FILTER-1: a covenant's UTXOs are never consolidated (that would end the covenant): they are
      // neither counted nor batched
      const { partitionCovenantUtxos } = await import("@hardkas/tx-builder");
      const { spendable, covenant } = partitionCovenantUtxos(rpcUtxos as any[]);
      if (covenant.length > 0) {
        getOutput().warn(`${covenant.length} covenant UTXO(s) left out: a consolidation never spends a covenant's UTXO.`);
      }
      const mapped = spendable.map((u: any) => ({
        outpoint: {
          transactionId: u.outpoint.transactionId,
          index: u.outpoint.index
        },
        address: u.address,
        amountSompi: BigInt(u.amountSompi),
        scriptPublicKey: u.scriptPublicKey || "",
        // HK-10: a coinbase stays a coinbase (dropping these made every coinbase look mature to the planner)
        ...(u.isCoinbase !== undefined ? { isCoinbase: Boolean(u.isCoinbase) } : {}),
        ...(u.blockDaaScore !== undefined && u.blockDaaScore !== null ? { blockDaaScore: BigInt(u.blockDaaScore) } : {})
      }));
      // HK-10: immature coinbases are left out BEFORE batching (the node would refuse a batch with one —
      // ImmatureCoinbaseSpend — after the earlier batches were already sent); the planner applies the same rule again
      let virtualDaaScore: bigint | undefined;
      try {
        const v = (await sdk.rpc.getBlockDagInfo())?.virtualDaaScore;
        virtualDaaScore = v === undefined || v === null ? undefined : BigInt(v);
      } catch {
        virtualDaaScore = undefined;
      }
      const { excludeImmatureCoinbase } = await import("@hardkas/tx-builder");
      const mature = excludeImmatureCoinbase(mapped, { networkId: provider.network ?? resolvedName, virtualDaaScore });
      if (mature.excluded > 0) {
        getOutput().warn(
          `${mature.excluded} coinbase UTXO(s) left out: not provably mature (coinbase maturity ${mature.coinbaseMaturity} DAA + 10 margin, ` +
            `virtual DAA ${virtualDaaScore ?? "unknown"}).`
        );
      }
      allUtxos = mature.spendable;
    } else {
      const { loadOrCreateLocalnetState, getSpendableUtxos } =
        await import("@hardkas/localnet");
      const localState = await loadOrCreateLocalnetState({ cwd: sdk.workspace.root });
      const unspent = getSpendableUtxos(localState, resolvedAccount.address!);
      allUtxos = unspent.map((u) => {
        const parts = u.id.split(":");
        const index = Number(parts[parts.length - 1]);
        const transactionId = parts.slice(0, -1).join(":");
        return {
          outpoint: { transactionId, index },
          address: u.address,
          amountSompi: BigInt(u.amountSompi),
          scriptPublicKey: "mock-script"
        };
      });
    }
  } catch (e: unknown) {
    if (((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)) && ((e instanceof Error) ? ((e instanceof Error) ? e.message : String(e)) : String(e)).includes("connection error")) {
      const err = new Error(
        `RPC_CONNECTION_FAILED: Could not connect to RPC at ${provider.endpoint}`
      );
      (err as any).code = "RPC_CONNECTION_FAILED";
      throw err;
    }
    // CLI-RUNTIME-CONTRACT-1: the original error (and its code) is the one reported.
    throw e;
  }

  if (options.minUtxo) {
    allUtxos = allUtxos.filter((u) => u.amountSompi >= options.minUtxo!);
  }

  const beforeCount = allUtxos.length;

  if (beforeCount <= options.targetUtxos) {
    const err = new Error(
      `Account already has ${beforeCount} UTXOs, which is <= target of ${options.targetUtxos}. No consolidation needed.`
    );
    (err as any).code = "CONSOLIDATION_NOT_REQUIRED";
    throw err;
  }

  if (options.batchSize > 512) {
    throw new Error(
      "Batch size cannot exceed 512 inputs."
    );
  }

  // Sort smallest-first
  allUtxos.sort((a, b) => {
    if (a.amountSompi < b.amountSompi) return -1;
    if (a.amountSompi > b.amountSompi) return 1;
    return 0;
  });

  const batches: any[][] = [];
  let remaining = beforeCount;
  let idx = 0;

  while (remaining > options.targetUtxos && idx < allUtxos.length) {
    const batchSize = Math.min(options.batchSize, remaining - options.targetUtxos + 1);
    // + 1 because consolidation replaces N inputs with 1 output (net reduction = N - 1)
    // Wait, the reduction per batch is batch.length - 1.
    // If remaining - target = 10, we need to reduce by 10.
    // So we need to consume 11 inputs.
    const neededInputsToConsume = remaining - options.targetUtxos + batches.length;
    // Actually, simple batching:
    const size = Math.min(options.batchSize, allUtxos.length - idx);
    if (size < 2) break; // Cannot consolidate 1 input

    const batch = allUtxos.slice(idx, idx + size);
    batches.push(batch);
    idx += size;
    remaining -= size - 1;
  }

  const afterEstimate = remaining;
  const estimatedFees = batches.length * 1500 * Number(options.batchSize); // extremely rough bound

  if (options.dryRun || !options.execute) {
    if (options.json) {
      getOutput().writeJson({
        account: resolvedAccount.name,
        before: beforeCount,
        afterEstimate,
        batches: batches.length,
        maxInputs: options.batchSize,
        strategy: "smallest-first"
      });
    } else {
      getOutput().writeLine(`HardKAS UTXO Consolidation\n`);
      getOutput().writeLine(`Account:\n ${resolvedAccount.name}\n`);
      getOutput().writeLine(`Network:\n ${resolvedName}\n`);
      getOutput().writeLine(`Before:\n ${beforeCount} UTXOs\n`);
      getOutput().writeLine(`Strategy:\n smallest-first\n`);
      getOutput().writeLine(`Plan:`);
      for (let i = 0; i < batches.length; i++) {
        getOutput().writeLine(
          ` Batch ${i + 1}: ${batches[i]!.length} inputs -> 1 output`
        );
      }
      getOutput().writeLine(` Expected after: ~${afterEstimate} UTXOs\n`);
      getOutput().writeLine(`Status:\n DRY RUN - no transactions created\n`);
    }
    return;
  }

  // Execution (an unconfirmed --execute was refused before anything was read: see the top of this function)
  const receipts: string[] = [];

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    if (!options.json) {
      getOutput().writeLine(
        `\nExecuting Batch ${i + 1}/${batches.length} (${batch.length} inputs)...`
      );
    }

    const plan = await sdk.tx.createConsolidationPlan({
      account: resolvedAccount,
      selectedUtxos: batch,
      destination: resolvedAccount.address!,
      network: resolvedName,
      totalUtxosSeen: beforeCount
    });

    const signed = await sdk.tx.sign(plan, resolvedAccount, keystorePassword !== undefined ? { keystorePassword } : undefined);

    let receipt;
    if (provider.mode === "simulator") {
      const simResult = await sdk.tx.simulate(signed, { persist: true });
      receipt = simResult.receipt;
    } else {
      const sendResult = await sdk.tx.send(signed, {
        ...(provider.endpoint ? { url: provider.endpoint } : {}),
        resolveOnFailure: true
      });
      receipt = sendResult.receipt;
      // CONSOLIDATE-SEND-OUTCOME (2026-12-04): sdk.tx.send does not throw when the node refuses a transaction or when the
      // submit call gets no answer: it records the attempt and returns `submitted: false`. Every return was taken for a
      // sent batch: a refused one was printed as "Submitted batch", the next ones were sent, and the command ended
      // "Consolidation complete." with exit code 0. A batch the node did not accept stops the command here, with tx
      // send's own codes; `alreadySubmitted` (this workspace had sent it and the node holds it) is not a failure. Nor is
      // `simulated`: an SDK instance on the simulator executes the transaction there and answers `submitted: false`.
      if (sendResult.simulated !== true && sendResult.submitted !== true && sendResult.alreadySubmitted !== true) {
        const { notAcceptedFailure } = await import("./next-steps.js");
        const { HardkasCliError, HardkasExitCode } = await import("../cli-errors.js");
        const failure = notAcceptedFailure(receipt, receipt?.txId);
        const left = batches.length - i - 1;
        throw new HardkasCliError(
          failure.code,
          `Batch ${i + 1} of ${batches.length} (${batch.length} inputs), transaction ${String(receipt?.txId ?? "unknown")}: ${failure.message} ` +
            (receipts.length > 0 ? `Sent before it: ${receipts.join(", ")}.` : "No batch was sent before it.") +
            (left > 0 ? ` The remaining ${left} ${left === 1 ? "batch was" : "batches were"} not planned, signed or sent.` : ""),
          { exitCode: HardkasExitCode.RUNTIME_FAILURE }
        );
      }
    }

    receipts.push(receipt.txId);

    if (!options.json) {
      getOutput().writeLine(
        `Submitted batch ${i + 1}/${batches.length}: ${receipt.txId}`
      );
    }
  }

  // Reload local state to see if it decreased
  const { loadOrCreateLocalnetState, getSpendableUtxos } =
    await import("@hardkas/localnet");
  const localState = await loadOrCreateLocalnetState({ cwd: sdk.workspace.root });
  const finalUtxos = getSpendableUtxos(localState, resolvedAccount.address!);

  if (options.json) {
    getOutput().writeJson({
      account: resolvedAccount.name,
      before: beforeCount,
      afterEstimate,
      batches: batches.length,
      maxInputs: options.batchSize,
      strategy: "smallest-first",
      receipts
    });
  } else {
    getOutput().writeLine(`\nConsolidation complete.`);
    getOutput().writeLine(`Receipts generated: ${receipts.length}`);
    getOutput().writeLine(
      `Check final balance with: hardkas accounts balance ${resolvedAccount.name}`
    );
  }
}
