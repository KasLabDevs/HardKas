import {
  TxPlan,
  TxPlanArtifact,
  SignedTxArtifact,
  createSimulatedSignedTxArtifact,
  calculateContentHash,
  CURRENT_HASH_VERSION,
  HARDKAS_VERSION,
  createLineageTransition
} from "@hardkas/artifacts";
import { systemRuntimeContext, assertMainnetTransactionsDisabled, HardkasError } from "@hardkas/core";
import { covenantIdOf } from "@hardkas/tx-builder";
import {
  HardkasAccount,
  HardkasTxPlanSigner,
  SignTxPlanInput,
  SignTxPlanResult,
  HardkasSignerKind,
  HardkasKaspaAccount
} from "./types.js";
import { HardkasConfig } from "@hardkas/config";
import { getKaspaSigningBackendStatus } from "./signer-backend.js";
import { KaspaWasmPrivateKeySigner } from "./kaspa-wasm-signer.js";



/**
 * Placeholder for real Kaspa signing.
 */
export class UnsupportedRealKaspaSigner implements HardkasTxPlanSigner {
  kind: HardkasSignerKind = "unsupported";

  async signTxPlan(_input: SignTxPlanInput): Promise<SignTxPlanResult> {
    throw new Error(
      "Real Kaspa signing requires an official Kaspa transaction signing library. " +
        "No supported signer backend is configured."
    );
  }
}

import { TxInputAuthorizer } from "./authorizers.js";

/**
 * Main entry point for signing transaction plan artifacts.
 */
export async function signTxPlanArtifact(input: {
  target: import("@hardkas/core").HardkasExecutionTarget;
  planArtifact: TxPlanArtifact;
  account?: HardkasAccount;
  authorizers?: Readonly<Record<number, TxInputAuthorizer>>;
  config?: HardkasConfig;
  /**
   * @deprecated HK-12: never lifts the ban on HardKAS's own keys on mainnet (MAINNET_SIGNING_DISABLED on every route, a
   * direct library call included). With MAINNET_WALLET_SIGNING_ENABLED on (the internal validation profile; off in this release), `true` is passed to the
   * signer, which then lets a mainnet plan through when external authorizers sign every input.
   */
  allowMainnet?: boolean;
  /** The password of the account's keystore, in memory only: never stored, logged or echoed. */
  keystorePassword?: string;
}): Promise<SignedTxArtifact> {
  const { target, planArtifact, account, authorizers } = input;

  // Security guardrails
  // In alpha, status might be missing if schema is used as the state marker
  const planRecord = planArtifact as Record<string, any>;
  if (planArtifact.schema === "hardkas.txPlan") {
    // Valid for signing
  } else if (planRecord.status !== "built" && planRecord.status !== "unsigned") {
    throw new Error(`Cannot sign artifact with status: ${planRecord.status}`);
  }

  // COVENANT-UTXO-PAYMENT-FILTER-1 / -1B (F1.0-bis): a payment plan never spends a covenant's UTXO, whatever its outputs
  // declare. A payment transaction is v0 and cannot carry a covenant binding (the signer drops one), and a v1 binding
  // alone does not prove a valid transition. HardKAS planners never select such a UTXO; a plan that names one is not
  // signed, before any key is read. `tx.sign` (SDK, CLI) also asks the node what each input is.
  const covenantInputs = [
    ...(Array.isArray(planRecord.inputs) ? planRecord.inputs : []),
    ...(Array.isArray(planRecord.selectedUtxos) ? planRecord.selectedUtxos : [])
  ].filter((i: any) => covenantIdOf(i) !== undefined);
  if (covenantInputs.length > 0) {
    throw new HardkasError(
      "COVENANT_UTXO_NOT_PAYMENT_INPUT",
      `This plan spends ${covenantInputs.length} covenant UTXO(s) (${covenantInputs.map((i: any) => `${i.outpoint?.transactionId}:${i.outpoint?.index}`).join(", ")}). ` +
        "A payment never spends a covenant's UTXO, whatever its outputs declare: a payment transaction cannot carry a covenant " +
        "binding, and a binding alone does not prove a valid transition. A covenant is spent only through its own commands " +
        "(hardkas silver covenant). Nothing was signed."
    );
  }

  // V1-ENGINE: a plan of the v1 engine (genesis groups, contract inputs, per-input budgets…) is signed only by the engine,
  // which validates it first (F1.4). The payment signer would drop its bindings, budgets and unlocks; nothing is signed.
  const engineField =
    planRecord.plannerAuthority === "HARDKAS_V1_PLANNER" ||
    ["genesisCovenantGroups", "nextState", "covenantOutpoints"].some((f) => planRecord[f] !== undefined) ||
    (Array.isArray(planRecord.inputs) && planRecord.inputs.some((i: any) => i?.kind !== undefined || i?.contract !== undefined)) ||
    (Array.isArray(planRecord.outputs) && planRecord.outputs.some((o: any) => o?.covenant !== undefined));
  if (engineField) {
    throw new HardkasError(
      "V1_PLAN_REQUIRES_ENGINE",
      "This is a plan of the v1 engine (covenants, contracts, compute budgets): it is signed by the engine (sdk.covenants.sign), which validates it against the node and the compiler first. The payment signer would drop what makes it v1. Nothing was signed."
    );
  }

  // MA-04 + Phase 2 split: HardKAS own-key signing on mainnet is permanently disabled (`MAINNET_OWN_KEY_SIGNING_ENABLED = false`).
  // External-wallet authorizers (`input.authorizers` with no local private key) pass through `assertMainnetTransactionsDisabled`
  // when `MAINNET_WALLET_SIGNING_ENABLED = true`.
  const hasExternalAuthorizers =
    Boolean(input.authorizers && Object.keys(input.authorizers).length > 0) &&
    typeof (account as any)?.kind !== "string";
  const signNetworks = [planArtifact.networkId, (planArtifact as any).execution?.network, input.target?.network, (input.account as any)?.network];
  if (!hasExternalAuthorizers) {
    const { assertNoHardkasKeyOnMainnet } = await import("@hardkas/core");
    assertNoHardkasKeyOnMainnet(signNetworks, "accounts signer");
  } else {
    assertMainnetTransactionsDisabled("sign", signNetworks, "accounts signer");
  }

  // MA-07: low-level signTxPlanArtifact enforces canonical u64 amounts and header-output consistency on real plans.
  const inputsArr = Array.isArray((planArtifact as any).inputs) ? (planArtifact as any).inputs : [];
  const outputsArr = Array.isArray((planArtifact as any).outputs) ? (planArtifact as any).outputs : [];
  if (planArtifact.mode !== "simulator") {
    const { canonicalSompiOf } = await import("@hardkas/core");
    for (const inp of inputsArr) {
      if (canonicalSompiOf(inp?.amountSompi) === undefined) {
        throw new HardkasError("TX_AMOUNT_NOT_CANONICAL", "Non-canonical input amountSompi in plan artifact. Nothing was signed.");
      }
    }
    for (const out of outputsArr) {
      if (canonicalSompiOf(out?.amountSompi) === undefined) {
        throw new HardkasError("TX_AMOUNT_NOT_CANONICAL", "Non-canonical output amountSompi in plan artifact. Nothing was signed.");
      }
    }
  }

  // ENFORCE EXECUTION COMPATIBILITY BEFORE ANY SIGNER UNLOCK
  const { assertExecutionCompatibility } = await import("@hardkas/core");
  assertExecutionCompatibility({
    operation: "sign",
    target,
    ...(account ? {
      account: {
        kind: account.kind,
        ...( (account as any).network ? { network: (account as any).network } : {} ),
        ...( (account as any).executionMode ? { executionMode: (account as any).executionMode } : {} )
      }
    } : {}),
    artifact: { execution: planArtifact.execution }
  });

  if (planArtifact.mode === "simulator") {
    // Wave 1.4 · IC-6′.2: a synthetic authorization is bound to the plan's identity
    // and given by the plan's `from`. The account passed (`--account`) is validated
    // against it (SIGNER_MISMATCH) and recorded in the authenticated body; without
    // an account the plan's `from` is the authorizing identity.
    return createSimulatedSignedTxArtifact(
      planArtifact as TxPlan,
      account ?? planArtifact.from.address,
      systemRuntimeContext
    ) as SignedTxArtifact;
  }

  if (account && account.kind === "synthetic") {
    throw new Error(
      `Real Kaspa transaction plans (mode: ${planArtifact.mode}) cannot be signed with synthetic accounts.`
    );
  }

    if (
      !account ||
      account.kind === "kaspa" ||
      (typeof (account as any).authorize === "function")
    ) {
    const status = await getKaspaSigningBackendStatus(input.config?.wasm);

    if (!status.available) {
      throw new Error(
        `Real Kaspa signing is not available: ${status.error || "Unknown error"}. Ensure 'kaspa' package is installed.`
      );
    }

    if (inputsArr.length === 0 || outputsArr.length === 0) {
      throw new HardkasError("TX_PLAN_INVALID", "Transaction plan must contain at least one input and one output. Nothing was signed.");
    }

    const signerOptions: any = {
      account: account as HardkasKaspaAccount,
      allowMainnet: input.allowMainnet
    };
    if (input.config?.wasm) {
      signerOptions.wasmConfig = input.config.wasm;
    }
    if (input.keystorePassword !== undefined) {
      signerOptions.keystorePassword = input.keystorePassword;
    }

    const signer = new KaspaWasmPrivateKeySigner(signerOptions);

    const result = await signer.signTxPlan({
      planArtifact,
      ...(account?.name ? { accountName: account.name } : {}),
      ...(input.authorizers ? { authorizers: input.authorizers } : {})
    });

      const primaryOutput = Array.isArray((planArtifact as any).outputs) ? (planArtifact as any).outputs[0] : undefined;
      const derivedToAddress = typeof primaryOutput?.address === "string" && primaryOutput.address !== "" ? primaryOutput.address : planArtifact.to?.address;
      const derivedAmountSompi = primaryOutput?.amountSompi !== undefined ? String(primaryOutput.amountSompi) : planArtifact.amountSompi;
      const artifact: any = {
      schema: "hardkas.signedTx",
      hardkasVersion: HARDKAS_VERSION,
      version: "1.0.0-alpha",
      hashVersion: CURRENT_HASH_VERSION,
      status: "signed",
      createdAt: new Date().toISOString(),
      txId: result.txId || "", // Ensure txId is present
      sourcePlanId: planArtifact.planId,
      networkId: planArtifact.networkId,
      mode: planArtifact.mode,
      from: { address: planArtifact.from.address },
      to: { address: derivedToAddress },
      amountSompi: derivedAmountSompi,
      signedTransaction: {
        format: result.signedTransaction?.format === "hex" ? "hex" : "unknown",
        payload: result.signedTransaction?.payload || ""
      },
      lineage: createLineageTransition(planArtifact, "hardkas.signedTx"),
      ...(planArtifact.execution ? { execution: planArtifact.execution } : {}),
      ...(planArtifact.workflowId ? { workflowId: planArtifact.workflowId } : {}),
      ...(planArtifact.assumptionLevel
        ? { assumptionLevel: planArtifact.assumptionLevel }
        : {}),
      ...(planArtifact.policyRefs ? { policyRefs: planArtifact.policyRefs } : {}),
      ...(planArtifact.networkProfileRef
        ? { networkProfileRef: planArtifact.networkProfileRef }
        : {}),
      ...(planArtifact.assumptionRef ? { assumptionRef: planArtifact.assumptionRef } : {})
    };

    const contentHash = calculateContentHash(artifact, CURRENT_HASH_VERSION);
    artifact.signedId = `signed-${contentHash.slice(0, 16)}`;
    artifact.contentHash = contentHash;
    if (artifact.lineage) {
      artifact.lineage.artifactId = contentHash;
    }

    return artifact;
  }

  if (account && account.kind === "external-wallet") {
    throw new Error("External wallet signing is not implemented yet.");
  }

  if (account && account.kind === "evm-private-key") {
    throw new Error(
      "EVM accounts are reserved for future Igra support and cannot sign Kaspa L1 transactions."
    );
  }

  const accountRecord = account as unknown as Record<string, string>;
  throw new Error(`Unsupported account kind for signing: ${accountRecord ? accountRecord.kind : "unknown"}`);
}
