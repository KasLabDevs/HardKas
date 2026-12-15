import {
  loadHardkasConfig as loadConfig,
  LoadedHardkasConfig as LoadedConfig,
  defineHardkasConfig,
  resolveWorkspaceExecution,
  resolveNodeEndpoint,
  type ResolvedWorkspaceExecution
} from "@hardkas/config";
import { isNetworkEndpointRequired, unresolvedEndpointRpc } from "./unresolved-endpoint-rpc.js";
import { mainnetLockedRpc, assertSdkMayConnect } from "./mainnet-lockdown.js";
import { resolveHardkasAccount, HardkasAccount } from "@hardkas/accounts";
import { ExternalHardkasSigner } from "@hardkas/artifacts";
import { JsonWrpcKaspaClient, KaspaRpcClient, canonicalNetworkId } from "@hardkas/kaspa-rpc";
import { NetworkId, HardkasError, getCoinbaseMaturity, declaredNetworkIdOf, isMainnetConnectionDisabledError, type HardkasExecutionTarget } from "@hardkas/core";
import { assertPublicNetworkAllowed } from "./policy.js";
import { HardkasAccounts } from "./accounts.js";
import { HardkasTx } from "./tx.js";
import { HardkasFees } from "./fees.js";
import { HardkasL2 } from "./l2.js";
import { HardkasQuery } from "./query.js";
import { HardkasLocalnet } from "./localnet.js";
import { HardkasReplay } from "./replay.js";
import { HardkasLineage } from "./lineage.js";
import { HardkasWorkspace } from "./workspace.js";
import { HardkasArtifactsManager } from "./artifacts-manager.js";
import { HardkasWorkflow } from "./workflow.js";
import { HardkasCapabilitiesApi, createHardkasCapabilities } from "./capabilities.js";
import { HardkasCorpus } from "./corpus.js";
import { HardkasSilver } from "./silver.js";
import { HardkasZk } from "./zk.js";
import { HardkasVprogs } from "./vprogs.js";
import { HardkasObserve } from "./observe/index.js";
import { HardkasProgrammability } from "./programmability.js";
import { HardkasPluginManager } from "./plugin-manager.js";
import { HardkasIgra } from "./igra.js";
import { HardkasExperimental } from "./experimental.js";
import { HardkasCovenants } from "./covenants.js";
import { HardkasEscrow } from "./escrow.js";
import { HardkasKcc20 } from "./kcc20.js";
import { HardkasUtxos } from "./utxos.js";
import { WalletToolkit, WalletToolkitOptions } from "@hardkas/toolkit";
import { HardkasNodeApi, FundDevWalletsOptions } from "./node.js";
export type { FundDevWalletsOptions } from "./node.js";

// Curated explicit exports only. No `export *`
export { HardkasAccounts } from "./accounts.js";
export { HardkasTx } from "./tx.js";
// TX-SEND-STAGE-1: where a failed send() stood (an error's code alone never says that nothing was sent)
export { txSendFailureStage, TX_SEND_STAGE_KEY } from "./tx.js";
export type { TxSendFailureStage } from "./tx.js";
// FORENSIC 2026-11-27 · PLAN-AUTHORSHIP-1: plans this user made, recorded outside the workspace (tx.sign reads them)
export { authoredPlansDir, isAuthoredPlan, recordAuthoredPlan } from "./plan-authorship.js";
export { PAYMENT_PREFLIGHT_GUARANTEE, preflightPaymentSend } from "./payment-preflight.js";
// ECDSA spends: the preflight's guarantee for a send with an ECDSA input
export { PAYMENT_PREFLIGHT_GUARANTEE_ECDSA } from "./payment-preflight.js";
// RC1 · D3: tx.send's synced-node rule (NODE_NOT_SYNCED) and its explicit local escape (allowUnsyncedNode)
export { unsyncedSendAllowedOn, type SendNodeSyncOptions } from "./send-node-sync.js";
export type { SendTxOptions } from "./tx.js";
// MB-02 (review of the mainnet branch, R-2): the rule tx.plan applies before it plans a payment — refused while an
// earlier submission of that same payment has an outcome nobody knows. Exported so that every planner applies the one
// rule (the CLI's `tx plan` runner plans by itself and never applied it).
export { assertNoUnresolvedPaymentConflict, type PaymentGuardRecipient, type UnresolvedPaymentCheckInput } from "./payment-guard.js";
// R4-T · one recipient of tx.plan({ outputs }): several recipients paid by one transaction
export type { TxPlanRecipient } from "./tx.js";
// R3-C · browser wallets (KasWare, Kastle, Kaspire) sign, HardKAS builds, verifies, assembles, sends and records. The
// browser half (wallets/index.ts) is also exported by the browser-safe entry @hardkas/sdk/client.
export {
  BROWSER_WALLET_KINDS,
  WALLET_SIGN_REQUEST_SCHEMA,
  WalletSignerError,
  addressNetworkFamily,
  checkWalletSignedTransaction,
  connectBrowserWallet,
  deriveWalletSignSummary,
  describeBrowserWallet,
  detectBrowserWallets,
  formatWalletSignSummary,
  isMainnetName,
  networkFamilyOf,
  normalizeWalletMessageSignature,
  readWalletPaymentTransaction,
  validateWalletSignSummary,
  verifyWalletMessageSignature,
  walletNetworkIdOf,
  type BrowserWalletKind,
  type BrowserWalletSession,
  type ConnectBrowserWalletOptions,
  type KaspaMessageVerifier,
  type WalletMessageSignature,
  type WalletMessageSignatureShape,
  type WalletNetworkFamily,
  type WalletPaymentReading,
  type WalletPaymentReadingResult,
  type WalletSignExpectation,
  type WalletSignOptions,
  type WalletSignRequest,
  type WalletSignSummary,
  type WalletSignatureCheck,
  type WalletSignedMessage,
  type WalletSignedTransaction,
  type WalletSummaryOutput
} from "./wallets/index.js";
export {
  completeWalletPayment,
  prepareWalletPayment,
  verifyWalletMessage,
  verifyWalletSignedTransaction,
  walletPaymentRequestOf,
  walletPublicKeyOf,
  type UnsignedWalletTransaction,
  type WalletPaymentOptions
} from "./wallets/wallet-payments.js";
export { silverSpendSignatureFromWallet, silverSpendWalletRequest } from "./wallets/silver-spend-wallet.js";
// MAINNET-ONE-DOOR-1 (R-14): the wallet route's review on mainnet (every output, the change, the fee), built from the
// transaction and a plan checked by sdk.tx.checkMainnetWalletPlan
export { mainnetWalletReviewText, reviewMainnetWalletPlan, type MainnetWalletReview } from "./mainnet-door/wallet-review.js";
export type { MainnetReviewOutput } from "./mainnet-door/question.js";
// WALLET-HD-1: recoverable BIP39/BIP32 HD wallets (the manager from @hardkas/accounts) and their spending (scan, plan, send)
export {
  HardkasHdWallets,
  HD_WALLET_DEFAULT_GAP_LIMIT,
  HD_WALLET_MAX_GAP_LIMIT,
  type HdWalletScan,
  type HdWalletScanEntry,
  type HdWalletPayment,
  type HdWalletPaymentOptions,
  type HdWalletPlannedInput,
  type HdWalletSendResult
} from "./hd-wallet.js";
export { HdWalletManager, type HdWalletDescriptor, type HdWalletAddress } from "@hardkas/accounts";
// ESCROW-SAFETY-2 / MULTINODE-READ-1: one look at a node about a txId (mempool, accepting chain block), for callers that
// hold their own client (the dev-server escrow; one look per node of a read-only set)
export { observeTxOnce, rpcObserverFor } from "./tx-observer.js";
// WATCH-CLI-1: the toolkit's UTXO watch for any address (`hardkas watch <address>`)
export { watchAddress, type AddressWatchEvent, type AddressWatchListener, type AddressWatchHandle, type WalletWatchMaturityEvent, type UtxoWatchEngineOptions } from "@hardkas/toolkit";
// R3-D · an address's history over a bounded window of a node's selected chain (`hardkas history`), and the lookup of a
// transaction through it (`tx status --address`, `artifact verify --address`)
export { readAddressHistoryOnNode, locateTransactionOnNode, type AddressHistorySdk, type SdkAddressHistoryOptions } from "./address-history.js";
export {
  readAddressHistory,
  locateTransactionByAddress,
  ADDRESS_HISTORY_DEFAULT_LOOKBACK,
  ADDRESS_HISTORY_MAX_LOOKBACK,
  ADDRESS_HISTORY_DEFAULT_MAX_CHAIN_BLOCKS,
  ADDRESS_HISTORY_MAX_CHAIN_BLOCKS,
  ADDRESS_HISTORY_DEFAULT_LIMIT,
  ADDRESS_HISTORY_MAX_LIMIT,
  ADDRESS_HISTORY_DEFAULT_TIMEOUT_MS,
  ADDRESS_HISTORY_MAX_TIMEOUT_MS,
  type AddressHistoryOptions,
  type AddressHistoryResult,
  type AddressHistoryEntry,
  type AddressHistoryCoverage,
  type AddressHistoryWindow,
  type AddressHistoryAcceptance,
  type AddressHistoryRpc
} from "@hardkas/query";
// INT9-A (I-1): the network and consensus levels of `artifact verify`
export {
  artifactNetworkSubject,
  verifyArtifactOnNetwork,
  notCheckedNetworkVerification,
  CONSENSUS_LEVEL_SCOPE,
  type ArtifactNetworkSubject,
  type ArtifactSubjectOutput,
  type ArtifactNetworkVerification,
  type ArtifactNetworkObservation,
  type ArtifactNetworkLevel,
  type ArtifactConsensusLevel,
  type ArtifactNetworkReason,
  // R3-D: the `--address` lookup of `artifact verify`
  type ArtifactAddressLookup,
  type ArtifactAddressLookupRequest
} from "./artifact-network-verify.js";
export type { ObserveTxOptions, TxObserverRpc, TxObserverRpcRecorder } from "./tx-observer.js";
export {
  MULTINODE_GUARANTEE,
  MULTINODE_SCOPE,
  compareUtxosAcrossNodes,
  observeTxAcrossNodes,
  readNodeSet
} from "./multinode-read.js";
export type {
  MultinodeDisagreement,
  MultinodeLag,
  NodeReading,
  NodeSetReading,
  NodeStanding,
  ReadNode,
  TxAcrossNodes,
  UtxoComparison
} from "./multinode-read.js";
export { HardkasFees } from "./fees.js";
export { HardkasL2 } from "./l2.js";
export {
  HardkasCovenants,
  composeV1Facts,
  deriveCovenantStatus,
  createCovenantTransitionFactArtifact,
  type CompositeV1FactsRef,
  type CompositeV1FactsRoute,
  type CovenantTransitionFamily,
  type CovenantMultiTransitionOptions,
  type CovenantTransitionFact,
  type CovenantStatusResult
} from "./covenants.js";
export type { CovenantHistory, CovenantInspection, CovenantLineage, CovenantLineageOptions, CovenantStateCheck, CovenantStateView } from "./covenants.js";
export { COVENANT_LINEAGE_SCOPE, collectCovenantTransactions, reconstructCovenantLineage } from "./covenant-lineage.js";
// R3-F · CLTV: what a contract entry's `require(tx.daa >= x)` / `require(tx.time >= t)` ask of a spend's lock time
export { assertLockTimeMeetsContractEntry, contractEntryLockTimeRequirements, type ContractEntryLockTimeRequirement } from "./contract-lock-time.js";
// R3-A3 · KCC-20 tokens on a node through the v1 engine (deploy, transfer, balance)
export { HardkasKcc20, KCC20_DEFAULT_OUTPUT_SOMPI, KCC20_SDK_SCOPE, kcc20ProgramFacts, kcc20StateOfProgramState, kcc20TransferFeeSource } from "./kcc20.js";
export type {
  Kcc20Balance,
  Kcc20BorrowReceiveOptions,
  Kcc20DeployOptions,
  Kcc20FeeSource,
  Kcc20Holder,
  Kcc20Holding,
  Kcc20Holdings,
  Kcc20PlannedTransfer,
  Kcc20Program,
  Kcc20SignOptions,
  Kcc20TransferOptions
} from "./kcc20.js";
export * from "./escrow-core/index.js";
// ESCROW-LIFECYCLE-1: sdk.escrow, and the lifecycle rules the dev server's escrow routes share with it
export {
  HardkasEscrow,
  ESCROW_CHAIN_ACCEPTED,
  ESCROW_DEFAULT_FEE_BUDGET_SOMPI,
  ESCROW_DEFAULT_FEE_CEILING_SOMPI,
  applyEscrowFundingFinding,
  applyEscrowPreparedRelease,
  applyEscrowReleaseFinding,
  checkEscrowRelease,
  escrowAddressRefusal,
  escrowFundingAmount,
  escrowFundingCheck,
  escrowFundingRefusal,
  escrowIsLegacy,
  escrowModeOf,
  escrowOutputsHash,
  escrowPolicyOf,
  escrowRefusalBody,
  escrowRefusalError,
  escrowReleaseFeeCheck,
  escrowSignCheck,
  escrowSignatureOf,
  invalidEscrowReleaseSignature,
  newEscrowRecord,
  prepareEscrowRelease,
  recordEscrowSignature,
  toEscrowContractUtxo,
  type EscrowDomainState,
  type EscrowPreparedRelease,
  type EscrowRecord,
  type EscrowRefusal,
  type EscrowReleaseReady,
  type EscrowReleaseRequest,
  type EscrowSendResult,
  type EscrowSignOptions
} from "./escrow.js";
export type { CovenantLineageOutput, CovenantLineageSkeleton, CovenantLineageTx } from "./covenant-lineage.js";
export { HardkasQuery } from "./query.js";
export { HardkasLocalnet } from "./localnet.js";
export { HardkasReplay } from "./replay.js";
export { HardkasLineage } from "./lineage.js";
export { HardkasWorkspace } from "./workspace.js";
export { HardkasArtifactsManager } from "./artifacts-manager.js";
export { HardkasCapabilitiesApi, createHardkasCapabilities, probeSilverReadiness } from "./capabilities.js";
export type { SilverReadiness, SilverReadinessOptions, ReadinessCheck } from "./capabilities.js";
export { HardkasCorpus, verifyToccataCorpus } from "./corpus.js";
export { HardkasSilver } from "./silver.js";
export {
  HardkasZk,
  createZkCapabilities,
  inspectZkProof,
  verifyZkProofLocal,
  verifyZkProofMath,
  verifyZkCorpus,
  MAX_ZK_FILE_SIZE,
  buildR0Groth16Plan,
  spendR0Groth16Lock,
  assertSpendableZkLock,
  type ZkSpendParams,
  type ZkSpendResult,
  observeZkSpendOnce,
  deriveZkOperationStatus,
  createZkVerificationFactArtifact,
  type ZkVerificationFact,
  type ZkOperationStatusResult,
  buildR0Groth16Scripts,
  prepareR0Groth16Proof,
  buildR0Groth16Transaction,
  verifyR0Groth16Scripts,
  getToccataPrecompileRules,
  estimateToccataZkFee,
  OP_ZK_PRECOMPILE,
  GROTH16_PROVING_SYSTEM_TAG,
  DEFAULT_ZK_COMPUTE_BUDGET,
  DEFAULT_ZK_FEE_SOMPI,
  HISTORICAL_TRIAL_ZK_FEE_SOMPI,
  DEFAULT_MEMPOOL_SOMPI_PER_MASS,
  DEFAULT_FEE_SAFETY_MARGIN_PERCENT,
  DEFAULT_MAX_FEE_CAP_SOMPI,
  STANDARD_MAX_TRANSACTION_MASS,
  COMPUTE_BUDGET_MAX,
  GRAMS_PER_COMPUTE_BUDGET_UNIT,
  SCRIPT_UNITS_PER_COMPUTE_BUDGET_UNIT,
  FREE_SCRIPT_UNITS_PER_INPUT,
  GROTH16_PRECOMPILE_COST_GRAMS,
  GROTH16_PRECOMPILE_COST_SCRIPT_UNITS,
  KASPA_WASM_ZK_BUILDER_CLAIM,
  parseKaspaScript,
  verifyR0Groth16ReceiptLocal,
  computeR0ReceiptClaimDigest,
  parseR0Groth16Receipt,
  r0Groth16PublicSignals,
  findPublicR0TestVector,
  isHardkasR0Groth16Verification,
  PUBLIC_R0_TEST_VECTORS,
  R0_GROTH16_VERIFICATION_KEY,
  R0_GROTH16_COMPRESSED_VERIFICATION_KEY_HEX,
  R0_GROTH16_CONTROL_ROOT,
  R0_GROTH16_BN254_CONTROL_ID,
  R0_GROTH16_VERIFIER_PARAMETERS_DIGEST,
  r0VerifierParametersIssue,
  R0_GROTH16_VERIFIER_ID,
  R0_GROTH16_PINNED_KEY_ID,
  minimumR0Groth16ComputeBudget,
  groth16VkElementsInRedeemScript,
  GROTH16_VK_ELEMENT_COST_SCRIPT_UNITS,
  R0_GROTH16_VK_ELEMENTS,
  R0_GROTH16_OBSERVED_SCRIPT_OVERHEAD_SCRIPT_UNITS,
  BLOCK_COMPUTE_MASS_LIMIT,
  ZK_LOCK_BINDS_IMAGE_ID_ONLY_WARNING,
  type R0Groth16LocalVerificationResult,
  type R0Groth16ReceiptParse,
  type ZkAddressNetwork,
  type KaspaScriptOp,
  type ZkProofMathOptions,
  type ZkMathBinding,
  type ZkMathVerificationClaim,
  type R0Groth16ScriptParams,
  type R0Groth16ScriptsResult,
  type BuildR0Groth16TxParams,
  type R0Groth16TxResult,
  type R0Groth16VerifyScriptsParams,
  type R0Groth16VerifyScriptsResult,
  type ToccataPrecompileRules,
  type ToccataFeePolicyOptions,
  type ToccataZkFeeEstimate,
  ZK_OUTPUT_BINDING_DOMAIN,
  ZK_OUTPUT_BINDING_MAGIC,
  createZkOutputBindingJournal,
  type ZkBindingMode,
  type ZkOutputTarget,
  type ZkReplayBinding,
  type ZkOutputBindingPolicy,
  type ZkJournalBindingParams,
  type ZkJournalBindingResult
} from "./zk.js";
export {
  verifyGroth16Math,
  assessVerificationKeyStrength,
  validatePublicSignals,
  validateProofCoordinates,
  validateVerificationKeyStructure,
  normalizeVerifyTimeout,
  BN254_SCALAR_FIELD_ORDER,
  BN254_BASE_FIELD_PRIME,
  BN254_G1_GENERATOR,
  BN254_G2_GENERATOR,
  DEFAULT_GROTH16_VERIFY_TIMEOUT_MS,
  MAX_GROTH16_VERIFY_TIMEOUT_MS,
  groth16VerificationKeyFingerprint,
  findPinnedGroth16VerificationKey,
  PINNED_GROTH16_VERIFICATION_KEYS,
  GROTH16_VK_FINGERPRINT_DOMAIN,
  BN254_G1_INFINITY_JSON,
  BN254_G2_INFINITY_JSON,
  type Groth16VerifyMathOptions,
  type Groth16MathVerificationOutput,
  type Groth16MathStatus,
  type Groth16VerificationKeyStrength,
  type Groth16VerificationKeyAnchor,
  type PinnedGroth16VerificationKey
} from "./zk/groth16-verifier.js";
export {
  HardkasVprogs,
  createVprogsCapabilities,
  createVprogsStatus,
  inspectVprogsArtifact
} from "./vprogs.js";
export {
  HardkasProgrammability,
  createProgrammabilityCapabilities,
  programmabilityClaims
} from "./programmability.js";

export { HardkasIgra } from "./igra.js";
export { HardkasExperimental } from "./experimental.js";
export type { HardkasCapabilities } from "./capabilities.js";
export type { CorpusVerifyResult, CorpusIssue } from "./corpus.js";
export type {
  ZkCapabilities,
  ZkCorpusVerifyResult,
  ZkIssue,
  ZkProofInspectResult,
  ZkProofSystem,
  ZkProofVerifyResult,
  ZkProofMathVerifyResult
} from "./zk.js";
export type {
  VprogsCapabilitiesResult,
  VprogsClaims,
  VprogsInspectResult,
  VprogsStatusResult
} from "./vprogs.js";
export type {
  ProgrammabilityAppPlan,
  ProgrammabilityArtifactEvidence,
  ProgrammabilityCapabilitiesResult,
  ProgrammabilityClaims,
  ProgrammabilityCorpusReport,
  ProgrammabilityInspectResult,
  ProgrammabilityKind,
  ProgrammabilityVerifyResult
} from "./programmability.js";
export type { SilverCompileOptions, SilverP2sh } from "./silver.js";
export { defineHardkasConfig } from "@hardkas/config";
export { defineTask, type TaskContext, type TaskArgs } from "./tasks.js";
export { planPaymentWithGenerator } from "@hardkas/tx-builder";
export { signTxPlanArtifact } from "@hardkas/accounts";
export {
  writeArtifact,
  createTxPlanArtifact,
  ARTIFACT_SCHEMAS,
  HARDKAS_VERSION,
  type TxPlanArtifact,
  type SignedTxArtifact,
  type TxReceiptArtifact,
  type TxTraceArtifact
} from "@hardkas/artifacts";

export {
  SOMPI_PER_KAS,
  HardkasError,
  parseKasToSompi,
  formatSompiToKas,
  type TxId,
  type KaspaAddress,
  type ArtifactId,
  type LineageId
} from "@hardkas/core";
export type { NetworkId } from "@hardkas/core";

export interface HardkasOptions {
  cwd?: string;
  configPath?: string;
  workspaceRoot?: string;
  hardkasDir?: string;
  mode?: "developer" | "agent";
  /**
   * A network id (a key of the config's `networks`, built-ins included: simulated, simnet, devnet, testnet-10, mainnet…)
   * to run on instead of the workspace's default execution target. Validated as a network id — never read as a target
   * name; with `target` it must be that target's network.
   */
  network?: string;
  /**
   * WORKSPACE-AUTHORITY-2: a named execution target of the config (`execution.targets[name]`, as `--target` in the
   * CLI). Without `target` and `network` the workspace's `execution.default` (or its single `execution`) decides.
   */
  target?: string;
  /**
   * Explicit node wRPC endpoint URL override for non-simulated networks. Validated through `resolveNodeEndpoint`
   * (TLS `wss://` required for remote public endpoints unless `allowInsecureTransport` is true).
   */
  rpcUrl?: string;
  /** MB-06: explicitly allow plaintext ws:// / http:// on remote public network hosts (default: wss:// TLS required). */
  allowInsecureTransport?: boolean;
  autoBootstrap?: boolean;
  /**
   * INT9-A (I-3b): the default RPC client of a real Kaspa world also refuses (NODE_NOT_SYNCED) a node that does not say
   * it is synced — for callers whose operations need the current chain state (the CLI's `tx wait`). Off by default:
   * a well-identified node is used for reads and diagnostics whatever its sync state.
   */
  requireSyncedNode?: boolean;
  signer?: ExternalHardkasSigner;
  logger?: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
    debug: (msg: string) => void;
    [key: string]: any;
  };
  policy?: {
    allowNetwork?: boolean;
    allowPublic?: boolean;
    allowExternalWallet?: boolean;
    requireDryRun?: boolean;
  };
  wasm?: {
    provider: "managed" | "local" | "release-asset";
    path?: string;
  };
}

/**
 * HardKAS SDK - Main Entry Point
 *
 * Provides a high-level facade for interacting with the Kaspa ecosystem.
 * Acts as a DI container and coordinator.
 */
export class Hardkas {
  public readonly workspace: HardkasWorkspace;
  public readonly node: HardkasNodeApi;
  public readonly artifacts: HardkasArtifactsManager;
  public readonly accounts: HardkasAccounts;
  public readonly tx: HardkasTx;
  public readonly utxos: HardkasUtxos;
  public readonly localnet: HardkasLocalnet;
  public readonly lineage: HardkasLineage;
  public readonly plugins: HardkasPluginManager;
  public readonly experimental: HardkasExperimental;
  public readonly fees: HardkasFees;
  public readonly covenants: HardkasCovenants;
  /** ESCROW-LIFECYCLE-1: the v2 escrow lifecycle (create, fund, prepare, sign, release, reconcile) on this instance's node. */
  public readonly escrow: HardkasEscrow;
  /** R3-A3 · KCC-20 tokens on a node (deploy, transfer, balance) through the v1 engine of `covenants`. */
  public readonly kcc20: HardkasKcc20;
  public readonly l2: HardkasL2;
  public readonly capabilities: HardkasCapabilitiesApi;
  public readonly replay: HardkasReplay;
  public readonly workflow: HardkasWorkflow;
  public readonly observe: HardkasObserve;
  public readonly query: HardkasQuery;

  public readonly wallet = {
    open: (name: string, opts?: Omit<WalletToolkitOptions, "rpc" | "signer">) => {
      // MAINNET POLICY: a wallet on a mainnet instance would only reach a mainnet node (balance, UTXOs, watch, fee
      // estimate) or sign/broadcast there: refused at open, before anything is derived, resolved or read, while
      // MAINNET_CONNECTIONS_ENABLED is off. It is on in this build: the wallet opens, and its synthetic identity refuses
      // mainnet before any address is derived (WALLET_SYNTHETIC_NETWORK_BLOCKED, simnet only)
      assertSdkMayConnect(this, "sdk.wallet.open", opts?.networkId);
      const activeNetwork = this.network;
      const networkConfig = this.config.config.networks?.[activeNetwork];
      const coinbaseMaturity = getCoinbaseMaturity(activeNetwork, networkConfig?.kind === "kaspa-node" || networkConfig?.kind === "kaspa-rpc" || networkConfig?.kind === "simulated" ? networkConfig.consensusParams : undefined);
      // P0-TX-SAFETY-1B (v2): the network this instance declares (its config entry's, else its name) is a CONSTRAINT on the
      // wallet, not a default: a caller cannot open it on another network, nor hand it another node or signer. Every
      // spend is then checked against this network and the node's identity; the node's own network is never adopted.
      const instanceNetworkId = declaredNetworkIdOf(this.config.config, activeNetwork);
      const callerOpts: Record<string, unknown> = { ...(opts ?? {}) };
      for (const forbidden of ["rpc", "signer"]) {
        if (callerOpts[forbidden] !== undefined) {
          throw new HardkasError(
            "WALLET_OPTION_NOT_ALLOWED",
            `sdk.wallet.open: \`${forbidden}\` cannot be given — the wallet uses this instance's ${forbidden}. Open a Hardkas instance on the node and signer you mean.`
          );
        }
      }
      if (callerOpts.networkId !== undefined) {
        const asked = typeof callerOpts.networkId === "string" ? canonicalNetworkId(callerOpts.networkId) : undefined;
        if (instanceNetworkId === undefined || asked !== canonicalNetworkId(instanceNetworkId)) {
          throw new HardkasError(
            "WALLET_NETWORK_OVERRIDE_REFUSED",
            `sdk.wallet.open: networkId ${JSON.stringify(callerOpts.networkId)} is not this instance's network (${instanceNetworkId ?? "none"}). ` +
              "A wallet opened through the SDK spends only on the network the instance is authorized for."
          );
        }
      }
      return WalletToolkit.open(name, {
        ...(callerOpts as Omit<WalletToolkitOptions, "rpc" | "signer">),
        // watch() needs the node endpoint; only a node client has one (the simulator does not).
        ...(this.rpc instanceof JsonWrpcKaspaClient ? { rpcUrl: this.resolveRpcUrl() } : {}),
        coinbaseMaturity,
        // set LAST: nothing the caller passed replaces them
        rpc: this.rpc,
        signer: this.signer,
        ...(instanceNetworkId !== undefined ? { networkId: instanceNetworkId } : {})
      });
    }
  };

  public readonly signer?: ExternalHardkasSigner | undefined;

  public readonly mode: "developer" | "agent";
  public readonly policy: Required<NonNullable<HardkasOptions["policy"]>>;

  public readonly rpc: KaspaRpcClient;

  /**
   * WORKSPACE-AUTHORITY-2 (WA2-I1): the execution target this instance runs on — resolved once, at open, by the
   * resolver the CLI uses too (`resolveWorkspaceExecution`, @hardkas/config): the `target` option, else the `network`
   * option, else the workspace's `execution` contract (else its legacy `defaultNetwork`). Every reader of "which world"
   * in the SDK follows it: `network`, the provider, the accounts, the plans, the workflows, the observers.
   */
  public readonly execution: HardkasExecutionTarget;
  /** What decided `execution`: "target", "network", "execution" or "defaultNetwork". */
  public readonly executionSource: ResolvedWorkspaceExecution["source"];
  private readonly activeNetwork: string;

  /**
   * RESOURCE-LIFECYCLE-1 (RL-I1/RL-I2): the RPC client this instance owns, and so releases in close(). Marked when it
   * is created, never inferred from a type or a state: the default client the constructor creates, or the one open()
   * created for it. A client handed in from outside, or assigned to `rpc` later, is never this instance's.
   */
  private readonly ownedRpc: KaspaRpcClient | undefined;
  private readonly explicitRpcUrl: string | undefined;
  private readonly allowInsecureTransport: boolean;

  private constructor(
    public readonly config: LoadedConfig,
    options?: HardkasOptions,
    rpc?: KaspaRpcClient,
    rpcOwnership: "owned" | "borrowed" = "borrowed",
    resolved?: ResolvedWorkspaceExecution
  ) {
    // decided before anything that depends on the world (the RPC endpoint below included)
    const resolvedExecution = resolved ?? resolveWorkspaceExecution({ config: config.config });
    this.execution = resolvedExecution.execution;
    this.executionSource = resolvedExecution.source;
    this.activeNetwork = resolvedExecution.networkId;
    this.explicitRpcUrl = options?.rpcUrl;
    this.allowInsecureTransport = options?.allowInsecureTransport === true;

    this.mode = options?.mode || "developer";
    this.policy = {
      allowNetwork: options?.policy?.allowNetwork ?? this.mode === "developer",
      allowPublic: options?.policy?.allowPublic ?? this.config.config.network?.allowPublic ?? false,
      allowExternalWallet:
        options?.policy?.allowExternalWallet ?? this.mode === "developer",
      requireDryRun: options?.policy?.requireDryRun ?? this.mode === "agent"
    };

    // Default to the standard client if none provided
    if (rpc) {
      this.rpc = rpc;
      this.ownedRpc = rpcOwnership === "owned" ? rpc : undefined;
    } else {
      // TESTNET-PORT-COLLISION-1: the endpoint by the shared authority; a public network with none chosen gets a client
      // that refuses every request (NETWORK_ENDPOINT_REQUIRED) and never connects — never an inferred node.
      // MAINNET POLICY: while MAINNET_CONNECTIONS_ENABLED is off, a mainnet network gets no endpoint
      // (MAINNET_CONNECTION_DISABLED from the same authority): the instance opens offline, with a client that never
      // connects and refuses every request (mainnet-lockdown.ts). The switch is on in this build: a mainnet network gets
      // the endpoint the user names (else the client above) and a client that holds the node to that network
      let rpcUrl: string | undefined;
      let mainnetLocked = false;
      try {
        rpcUrl = this.resolveRpcUrl();
      } catch (e) {
        if (isMainnetConnectionDisabledError(e)) mainnetLocked = true;
        else if (!isNetworkEndpointRequired(e)) throw e;
      }
      this.rpc = mainnetLocked
        ? mainnetLockedRpc(this.activeNetwork)
        : rpcUrl === undefined
          ? unresolvedEndpointRpc(this.activeNetwork)
          : new JsonWrpcKaspaClient({
              rpcUrl,
              allowInsecureTransport: this.allowInsecureTransport || Boolean((this.config.config.networks?.[this.activeNetwork] as { allowInsecureTransport?: unknown } | undefined)?.allowInsecureTransport),
              // NODE-NETWORK-IDENTITY-1: a real Kaspa world uses its node only once the node says it serves that network
              ...(this.execution.mode !== "simulator" && this.execution.domain === "kaspa-l1"
                ? {
                    expectedNetworkId: declaredNetworkIdOf(this.config.config, this.activeNetwork) ?? this.activeNetwork,
                    ...(options?.requireSyncedNode === true ? { requireSynced: true } : {})
                  }
                : {})
            });
      this.ownedRpc = this.rpc;
    }

    this.workspace = new HardkasWorkspace(this.config.cwd, options?.hardkasDir);
    this.artifacts = new HardkasArtifactsManager(this);

    this.accounts = new HardkasAccounts(this);
    this.tx = new HardkasTx(this);
    this.utxos = new HardkasUtxos(this);
    this.signer = options?.signer;
    this.localnet = new HardkasLocalnet(this);
    this.lineage = new HardkasLineage(this);
    this.node = new HardkasNodeApi(this);
    this.plugins = new HardkasPluginManager(this);
    this.experimental = new HardkasExperimental(this);
    this.fees = new HardkasFees(this);
    this.covenants = new HardkasCovenants(this);
    this.escrow = new HardkasEscrow(this);
    this.kcc20 = new HardkasKcc20(this);
    this.l2 = new HardkasL2(this);
    this.capabilities = new HardkasCapabilitiesApi(this);
    this.replay = new HardkasReplay(this);
    this.workflow = new HardkasWorkflow(this);
    this.observe = new HardkasObserve(this);
    this.query = new HardkasQuery(this);
  }

  private resolveRpcUrl(): string {
    // TESTNET-PORT-COLLISION-1: the one endpoint authority the CLI uses too — the user's declared endpoint, else a local
    // network's default (CANONICAL-RPC-URL: the canonical localnet for simnet), else NETWORK_ENDPOINT_REQUIRED.
    return resolveNodeEndpoint({
      config: this.config.config,
      networkId: this.activeNetwork,
      ...(this.explicitRpcUrl !== undefined ? { explicitUrl: this.explicitRpcUrl } : {}),
      ...(this.allowInsecureTransport ? { allowInsecureTransport: true } : {})
    }).url;
  }

  /**
   * Opens a HardKAS project in the given directory.
   */
  static async open(dirOrOptions: string | HardkasOptions = "."): Promise<Hardkas> {
    const path = await import("node:path");
    const cwd = path.resolve(typeof dirOrOptions === "string" ? dirOrOptions : (dirOrOptions.cwd || process.cwd()));
    const options = typeof dirOrOptions === "string" ? { cwd } : { ...dirOrOptions, cwd };
    const loadedConfig = await loadConfig(options);
    // A workspace without hardkas.config.ts loads the shared built-in object: this instance's adjustments below (the
    // mirror, `wasm`) are made on a copy, never on the module constant every later load would inherit.
    const loaded: LoadedConfig = loadedConfig.path ? loadedConfig : { ...loadedConfig, config: { ...loadedConfig.config } };

    // WORKSPACE-AUTHORITY-2 (WA2-I1): one resolver for the SDK and the CLI. `target` names an execution target;
    // `network` is a network id (never a target name); without either the workspace's `execution` contract decides.
    // Unknown names, missing targets and a target/network disagreement are typed refusals — no fallback to the
    // simulator (`resolveWorkspaceExecution`, @hardkas/config).
    const resolved = resolveWorkspaceExecution({
      config: loaded.config,
      ...(options.target !== undefined ? { target: options.target } : {}),
      ...(options.network !== undefined ? { network: options.network } : {})
    });
    const activeNetwork = resolved.networkId;
    const isSimulated = resolved.execution.mode === "simulator";
    const autoBootstrap = options.autoBootstrap ?? (isSimulated ? true : false);

    const effectiveAllowPublic = options.policy?.allowPublic ?? loaded.config.network?.allowPublic;
    assertPublicNetworkAllowed(activeNetwork, effectiveAllowPublic === true ? { allowPublic: true } : {});
    if (isSimulated && options.rpcUrl !== undefined && options.rpcUrl !== "") {
      throw new HardkasError(
        "ENDPOINT_ON_SIMULATOR",
        `Cannot use explicit rpcUrl (${options.rpcUrl}) on the simulated execution target; specify a node network (e.g. 'simnet', 'devnet', 'testnet-10').`
      );
    }

    if (options.wasm) {
      loaded.config.wasm = options.wasm;
    }

    const fs = await import("node:fs");
    // WORKSPACE-AUTHORITY-1 (WA-I0): the workspace is the one the config walk found (`loaded.cwd`, the directory of the
    // nearest hardkas.config.*, else `cwd`). Its bootstrap and its simulated provider live there too, never in the
    // unwalked `cwd` a command happened to run from.
    const root = loaded.cwd;
    const hardkasDir = options.hardkasDir || path.join(root, ".hardkas");

    if (autoBootstrap) {
      if (!isSimulated) {
        if (options.logger) {
          options.logger.warn(
            "[HardKAS] autoBootstrap ignored for non-simulated network"
          );
        }
      } else {
        if (!fs.existsSync(hardkasDir)) {
          if (options.logger) {
            options.logger.info("[HardKAS] Auto-bootstrapping simulated workspace");
          }
          fs.mkdirSync(hardkasDir, { recursive: true });
        }
        try {
          const { loadOrCreateLocalnetState } = await import("@hardkas/localnet");
          await loadOrCreateLocalnetState({
            cwd: root,
            ...(options.hardkasDir ? { hardkasDir: options.hardkasDir } : {})
          });

          // We only need localnet state for simulator (e.g. UTXO snapshots).
          // We do NOT need real dev-accounts (Kaspa keypairs) since simulator uses synthetic accounts.
        } catch {
          // ignore error if it fails to init localnet
        }
      }
    } else {
      if (!fs.existsSync(hardkasDir)) {
        throw new HardkasError(
          "NOT_INITIALIZED",
          "Workspace not initialized. Run npx hardkas init . or pass autoBootstrap: true."
        );
      }
    }

    // The legacy key is this instance's in-memory mirror of the resolved authority (the readers of `defaultNetwork`
    // outside this class then follow the same world); it is never a second authority and never written to disk.
    loaded.config.defaultNetwork = activeNetwork;

    let provider: KaspaRpcClient | undefined;
    if (isSimulated) {
      const { LocalnetSimulatedProvider } = await import("@hardkas/localnet");
      provider = new LocalnetSimulatedProvider(root);
    }

    // open() created the simulated provider for this instance: the instance owns it.
    const hk = new Hardkas(loaded, options, provider, "owned", resolved);
    hk.plugins.loadPlugins();
    return hk;
  }

  /**
   * Releases what this instance created (its own RPC client), so a process that is done with the SDK can end by
   * itself. Never a client it was given, or one assigned to `rpc` afterwards: that one is its caller's. Idempotent; it
   * never throws, so it fits a `finally`. A later call that needs the node opens a new connection, which a later
   * close() releases.
   */
  async close(): Promise<void> {
    const own = this.ownedRpc;
    if (!own) return;
    try {
      await own.close();
    } catch {
      // nothing left to release
    }
  }

  /**
   * Alias for open(). Used in most examples.
   */
  static async create(dirOrOptions: string | HardkasOptions = "."): Promise<Hardkas> {
    return this.open(dirOrOptions);
  }

  /**
   * The network this instance runs on: the network of its resolved execution target (WORKSPACE-AUTHORITY-2), not a
   * reading of the legacy `defaultNetwork` key.
   */
  get network(): NetworkId {
    return this.activeNetwork as NetworkId;
  }

  get sdkConfig() {
    return this.config.config;
  }

  get cwd() {
    return this.config.cwd;
  }

  /**
   * Validates an action against the active security policy.
   * Throws HardkasError if the policy is violated.
   */
  public enforcePolicy(
    action: "network" | "mainnet" | "external-wallet" | "mutation",
    context?: string
  ): void {
    if (this.mode === "developer") return; // Developers are trusted

    const msg = (policy: string) =>
      `Agent Mode Policy Violation: '${action}' is restricted by policy '${policy}'. ${context || ""}`;

    switch (action) {
      case "network":
        if (!this.policy.allowNetwork)
          throw new HardkasError("POLICY_VIOLATION", msg("allowNetwork"));
        break;
      case "mainnet":
        if (!this.policy.allowPublic)
          throw new HardkasError("POLICY_VIOLATION", msg("allowPublic"));
        break;
      case "external-wallet":
        if (!this.policy.allowExternalWallet)
          throw new HardkasError("POLICY_VIOLATION", msg("allowExternalWallet"));
        break;
      case "mutation":
        if (this.policy.requireDryRun)
          throw new HardkasError("POLICY_VIOLATION", msg("requireDryRun"));
        break;
    }
  }
}

export {
  createHardkasClient,
  type HardkasClientOptions,
  type ClientEnvelope
} from "./client.js";

export {
  createHardkasEnvironment,
  type HardkasEnvironment,
  type HardkasEnvironmentOptions,
  type HardkasMode
} from "./environment.js";

export { EvidenceManager, type EvidencePackOptions, type EvidenceVerifyResult } from "./evidence.js";

export { StaticSignatureScriptAuthorizer, PrivateKeyAuthorizer, type TxInputAuthorizer, type TxInputAuthorizationContext } from '@hardkas/accounts';

export * as pskt from "./pskt.js";
