import { TxPlanArtifact, recomputeDeclaredContentHash } from "@hardkas/artifacts";
import {
  HardkasKaspaAccount,
  HardkasTxPlanSigner,
  SignTxPlanInput,
  SignTxPlanResult,
  HardkasSignerKind
} from "./types.js";
import { HardkasError, MAINNET_WALLET_SIGNING_ENABLED, NetworkId, getNetworkPrefix, assertMainnetTransactionsDisabled, assertNoHardkasKeyOnMainnet, isMainnetNetworkId } from "@hardkas/core";
import { loadKaspaWasm, WasmProviderConfig } from "./signer-backend.js";
import { KeystoreManager } from "./keystore.js";
import { DEV_ACCOUNTS_PASSWORD } from "./dev-accounts.js";
import { parseWasmTxToRpc } from "./internal/wasm-rpc-serialization.js";
import { createBalancedTransaction, toWasmScriptPublicKey } from "./wasm-transaction.js";
import { accountKeyScheme, addressOfKeyByScheme } from "./account-key-scheme.js";
import { isEcdsaInputSigner } from "./authorizers.js";
import { assertLockTimeEnforceable, ecdsaSpendNotSupported, isEcdsaP2pkScript, kaspaAddressVersion, planLockTimeValue } from "@hardkas/tx-builder";

export interface KaspaWasmSignerOptions {
  account?: HardkasKaspaAccount;
  /**
   * @deprecated HK-12: never lifts the ban on HardKAS's own keys on mainnet. With MAINNET_WALLET_SIGNING_ENABLED on (in
   * the internal validation profile; off in this release), `true` lets a mainnet plan through when external authorizers sign every input (no local account,
   * not v1, no covenant output).
   */
  allowMainnet?: boolean;
  wasmConfig?: WasmProviderConfig;
  /** The password of the account's keystore, in memory only: never stored, logged or echoed. */
  keystorePassword?: string;
}

const keystoreError = (code: string, message: string) => Object.assign(new Error(`${code}: ${message}`), { code });

/**
 * Opens the keystore of `account` and returns its private key. A development account (marked by the
 * resolver for `.hardkas/dev-accounts/`) opens with the published development password; any other
 * keystore only with `password`, its owner's, given explicitly. Nothing is tried silently: a missing
 * password is KEYSTORE_PASSWORD_REQUIRED, one that does not open the keystore KEYSTORE_PASSWORD_INVALID.
 */
export async function unlockAccountKeystore(
  account: { name: string; keystorePath: string; keystoreKind?: "dev-account" | undefined },
  password: string | undefined
): Promise<string> {
  const devAccount = account.keystoreKind === "dev-account";
  const secret = devAccount ? DEV_ACCOUNTS_PASSWORD : password;
  if (!secret) {
    throw keystoreError("KEYSTORE_PASSWORD_REQUIRED", `account '${account.name}' is an encrypted keystore and no password was given to open it.`);
  }
  const keystore = await KeystoreManager.loadEncryptedKeystore(account.keystorePath);
  assertNoHardkasKeyOnMainnet([(keystore as any)?.metadata?.network], "unlockAccountKeystore");
  const unlock = await KeystoreManager.decryptEncryptedKeystore(keystore, secret);
  if (!unlock.success || !unlock.payload?.privateKey) {
    throw devAccount
      ? keystoreError("DEV_ACCOUNT_KEY_UNAVAILABLE", `the development keystore of account '${account.name}' does not open.`)
      : keystoreError("KEYSTORE_PASSWORD_INVALID", `the password does not open the keystore of account '${account.name}' (wrong password, or a damaged keystore).`);
  }
  return unlock.payload.privateKey;
}

/**
 * SILVER-KEYS-1: the private key of a local account, in the one order every HardKAS signer follows: the variable its
 * `privateKeyEnv` names; else its plaintext key (a legacy store entry; refused on mainnet); else its keystore
 * (unlockAccountKeystore: a development account opens with the published development password, any other only with
 * `keystorePassword`, its owner's). Returns 64-hex key material and never logs it.
 */
export async function resolveAccountPrivateKey(
  account: { name: string; privateKeyEnv?: string | undefined; privateKey?: string | undefined; keystorePath?: string | undefined; keystoreKind?: "dev-account" | undefined },
  options: { networkId: string; keystorePassword?: string | undefined }
): Promise<string> {
  // A6 (audit 2026-11-13): plaintext fallback check runs before general own-key ban and never reads env or keystore
  if (account.privateKey && isMainnetNetworkId(options.networkId)) {
    throw new HardkasError(
      "PLAINTEXT_MAINNET_FORBIDDEN",
      `Mainnet guard: Unsafe plaintext privateKey fallback is forbidden on mainnet for account '${account.name}'. Use privateKeyEnv instead.`
    );
  }
  assertNoHardkasKeyOnMainnet([options.networkId], "resolveAccountPrivateKey");
  let pkValue = account.privateKeyEnv ? process.env[account.privateKeyEnv] : undefined;

  if (!pkValue && account.privateKey) {
    pkValue = account.privateKey;
  }

  if (!pkValue && account.keystorePath) {
    pkValue = await unlockAccountKeystore(
      { name: account.name, keystorePath: account.keystorePath, keystoreKind: account.keystoreKind },
      options.keystorePassword
    );
  }

  if (!pkValue) {
    const err = new Error(`DEV_ACCOUNT_KEY_UNAVAILABLE: Missing required private key for account '${account.name}'.`);
    (err as any).code = "DEV_ACCOUNT_KEY_UNAVAILABLE";
    throw err;
  }

  if (typeof pkValue !== "string" || pkValue.trim() === "" || !/^[0-9a-fA-F]{64}$/.test(pkValue)) {
    const err = new Error("INVALID_PRIVATE_KEY_MATERIAL: Private key must be a valid 64-character hex string.");
    (err as any).code = "INVALID_PRIVATE_KEY_MATERIAL";
    throw err;
  }
  return pkValue;
}

/**
 * Real Kaspa signer using the official WASM SDK (the pinned managed toolchain).
 */
export class KaspaWasmPrivateKeySigner implements HardkasTxPlanSigner {
  kind: HardkasSignerKind = "kaspa";

  constructor(
    private options: KaspaWasmSignerOptions
  ) {}

  async signTxPlan(input: SignTxPlanInput): Promise<SignTxPlanResult> {
    const plan = input.planArtifact as TxPlanArtifact;

    // 1. Load SDK & Capabilities
    const sdk = await loadKaspaWasm(this.options.wasmConfig);
    const { detectCapabilities } = await import("./signer-backend.js");
    const capabilities = detectCapabilities(sdk);

    if (plan.computeBudget !== undefined || plan.outputs.some(o => o.covenant)) {
      if (!capabilities.transactionV1Signing) {
        throw new Error("Transaction V1 signing is not supported by the installed kaspa-wasm version");
      }
    }

    // 2. Mainnet guard (HK-12 + Phase 2 external-wallet assembly):
    // HardKAS local/own-key signing on mainnet is permanently disabled (`assertSigningNetworkAllowed`),
    // while building an unsigned tx or assembling caller-supplied external signatures (all inputs covered by
    // `input.authorizers`, no local account, standard non-v1 plan, `allowMainnet: true`) is permitted in Phase 2.
    const planSourceInputs: any[] = plan.inputs || (plan as any).selectedUtxos || [];
    const usesOnlyExternalAuthorizers =
      !this.options.account &&
      this.options.allowMainnet === true &&
      MAINNET_WALLET_SIGNING_ENABLED &&
      plan.txVersion !== 1 &&
      !(Array.isArray(plan.outputs) && plan.outputs.some((o: any) => (o as any)?.covenant !== undefined)) &&
      planSourceInputs.length > 0 &&
      planSourceInputs.every((_, i) => Boolean(input.authorizers?.[i]));
    if (!usesOnlyExternalAuthorizers) {
      assertSigningNetworkAllowed({
        network: plan.networkId,
        mode: plan.mode,
        allowMainnet: this.options.allowMainnet
      });
    } else {
      // P3b (confirmed by the owner, 2026-12-07): the caller's authorizers sign a mainnet plan only outside the read-only
      // rule of `hardkas run` / `hardkas task` (MAINNET_RUN_READ_ONLY), as on signTxPlanArtifact's route; this class is
      // exported, so it checks for itself
      assertMainnetTransactionsDisabled("sign", [plan.networkId, (plan as any).execution?.network], "KaspaWasmPrivateKeySigner");
    }
    if (this.options.account) {
      assertNoHardkasKeyOnMainnet([plan.networkId, (this.options.account as any)?.network], "KaspaWasmPrivateKeySigner");
    }

    // 2a. CLTV · the lock time the plan authorizes (typed; absent = 0, as before), refused before any key is resolved when
    // it is not a valid typed value (LOCK_TIME_INVALID) or an input it signs has the maximum sequence, which would void it
    // (LOCK_TIME_VOID_SEQUENCE). Every input is signed at sequence 0 (or the one the plan states), never the maximum, so
    // the lock is enforced by consensus; the lock time is written into the transaction, covered by its id and its sighash.
    // (RC1 · D7 refused every lock time other than 0: LOCK_TIME_NOT_SUPPORTED.)
    const planLockTime = planLockTimeValue(plan);
    assertLockTimeEnforceable(
      planLockTime,
      (plan.inputs || (plan as any).selectedUtxos || []).map((u: any) => (u?.sequence !== undefined ? BigInt(u.sequence) : undefined))
    );
    // ECDSA spends · each input's scheme is decided by its UTXO's script (`21 <33-byte key> ab` is ECDSA P2PK), never by
    // an address string (only an input that states no script falls back to its address's version). An ECDSA input is
    // signed with ECDSA by an ECDSA account whose address it is (or by a caller's ECDSA authorizer, or takes the caller's
    // own unlocking script); a key of the other scheme is refused before any key is read (INPUT_KEY_SCHEME_MISMATCH). A
    // v1 transaction keeps ECDSA inputs out (ECDSA_SPEND_NOT_SUPPORTED: no node evidence for them). RC1 · D7 refused
    // every ECDSA input.
    const signingAccount = this.options.account;
    const accountScheme = signingAccount ? accountKeyScheme(signingAccount as any) : undefined;
    const ecdsaInputs = new Set<number>();
    (plan.inputs || (plan as any).selectedUtxos || []).forEach((u: any, i: number) => {
      const byScript = isEcdsaP2pkScript(u?.scriptPublicKey);
      if (byScript || (u?.scriptPublicKey === undefined && kaspaAddressVersion(u?.address) === 1)) {
        ecdsaInputs.add(i);
        if (plan.txVersion === 1) throw ecdsaSpendNotSupported(`input ${i} of a v1 transaction`, u?.address);
        if (!input.authorizers?.[i] && accountScheme !== "ecdsa") {
          throw schemeMismatch(
            `input ${i} is an ECDSA P2PK input${u?.address ? ` (${u.address})` : ""} and ${signingAccount ? `the signing account '${signingAccount.name}' has a Schnorr key` : "no signing account was given"}: ` +
              "sign it with the ECDSA account that owns it (accounts real generate|import --ecdsa). Nothing was signed.",
            i
          );
        }
      }
    });

    // 2b. Each input's compute budget, before any key is resolved. v1: the budget the plan states for the input
    // (`inputs[].computeBudget`, the v1 planner's and the ZK lock's), or the legacy plan-level one; both stated must agree.
    // It used to read the plan-level budget only, so a v1 plan's per-input budgets were signed as 0 (9 999 script units:
    // another transaction than the plan, and too few for any signature check). None stated is refused: every v1 unlock
    // is metered against it, and the signer cannot tell what a caller-supplied unlock needs. v0: unchanged.
    const budgetInputs: any[] = plan.inputs || (plan as any).selectedUtxos || [];
    const inputBudgets = budgetInputs.map((u: any, i: number) => v1InputComputeBudget(plan, u, i));

    // 3. Synthesize missing authorizers from account
    let authorizers = input.authorizers ? { ...input.authorizers } : {};
    const numInputs = plan.inputs?.length || (plan as any).selectedUtxos?.length || 0;
    
    if (this.options.account) {
        const account = this.options.account;
        // SILVER-KEYS-1: the shared key-resolution order (`hardkas silver` resolves keys through it too)
        const pkValue = await resolveAccountPrivateKey(account as any, { networkId: plan.networkId, keystorePassword: this.options.keystorePassword });

        // ECDSA spends · the account's address under its own scheme; it signs the inputs of that scheme at that address
        const ecdsaAccount = accountScheme === "ecdsa";
        const expectedAddress = ecdsaAccount
          ? addressOfKeyByScheme(sdk, pkValue, getNetworkPrefix(plan.networkId || "simnet"), "ecdsa")
          : (new sdk.PrivateKey(pkValue) as any).toKeypair().toAddress(getNetworkPrefix(plan.networkId || "simnet")).toString();
        const { PrivateKeyAuthorizer, EcdsaPrivateKeyAuthorizer } = await import("./authorizers.js");
        const sourceInputs = plan.inputs || (plan as any).selectedUtxos || [];

        for (let i = 0; i < numInputs; i++) {
            if (!authorizers[i]) {
                const inputAddress = (sourceInputs[i] as any)?.address;
                if (inputAddress === expectedAddress && ecdsaInputs.has(i) === ecdsaAccount) {
                    authorizers[i] = ecdsaAccount ? new EcdsaPrivateKeyAuthorizer(account.name, pkValue) : new PrivateKeyAuthorizer(account.name, pkValue);
                }
            }
        }
    }

    // A p2sh input without a contract (assertV1PlanShape allows it: a ZK lock's plan) has no unlock this signer could
    // make: only an unlocking script the caller supplies (a signature-script authorization) is used for it.
    const sourcePlanInputs: any[] = plan.inputs || (plan as any).selectedUtxos || [];
    const p2shWithoutContract = (i: number) => sourcePlanInputs[i]?.kind === "p2sh" && sourcePlanInputs[i]?.contract === undefined;
    const p2shUnlockUnavailable = (i: number) =>
      Object.assign(
        new Error(
          `V1_P2SH_UNLOCK_UNAVAILABLE: input ${i} is a p2sh input without a contract; this signer makes no unlock for it. Supply its unlocking script (a signature-script authorization), or spend it with the builder that does.`
        ),
        { code: "V1_P2SH_UNLOCK_UNAVAILABLE" }
      );
    for (let i = 0; i < numInputs; i++) {
      if (p2shWithoutContract(i) && !authorizers[i]) throw p2shUnlockUnavailable(i);
    }

    // 4. Verify all inputs have authorizers
    for (let i = 0; i < numInputs; i++) {
        if (!authorizers[i]) {
            throw new Error(`MISSING_INPUT_AUTHORIZER: No authorizer was provided for input index ${i}.`);
        }
    }

    try {
      const sourceInputs = plan.inputs || (plan as any).selectedUtxos || [];
      const utxos = sourceInputs.map((u: any) => {
        if (!u.outpoint.transactionId || u.outpoint.index === undefined) {
          throw new Error(`UTXO is missing transactionId or index. Re-run tx plan.`);
        }

        const spk = (u as { scriptPublicKey?: any }).scriptPublicKey;
        if (!spk) {
          throw new Error(
            "UTXO is missing scriptPublicKey. Real signing flows must never fabricate cryptographic state."
          );
        }

        // ADJ-002 Transport Rule (toWasmScriptPublicKey): `{ version, scriptPublicKey }` keeps its explicit version and
        // script bytes; a string starting with `0000` is version 0 + its script of any length (L1-12: it used to be
        // decoded at 72 hex only, a 34-byte script); any other string is a bare version-0 script.
        return {
          address: (u as any).address || plan.from.address,
          outpoint: {
            transactionId: u.outpoint.transactionId,
            index: u.outpoint.index
          },
          utxoEntry: {
            amount: BigInt(u.amountSompi),
            scriptPublicKey: toWasmScriptPublicKey(sdk, spk),
            blockDaaScore: BigInt((u as any).blockDaaScore || "0"),
            isCoinbase: !!(u as any).isCoinbase
          }
        };
      });

      const priorityFee = BigInt(plan.estimatedFeeSompi);

      const createFreshTx = () => {
        const isV1 = plan.txVersion === 1;
        if (isV1 && !capabilities.transactionV1Signing) {
          throw new Error("Transaction V1 signing is not supported by the installed kaspa-wasm version");
        }

        // kaspa-wasm 2.x adds no change output: change is an explicit output, and
        // createBalancedTransaction refuses plans whose values do not balance.
        const allOutputs = [...plan.outputs];
        if (plan.change && BigInt(plan.change.amountSompi) > 0n) {
          allOutputs.push({
            address: plan.change.address,
            amountSompi: plan.change.amountSompi
          });
        }

        // WASM objects are consumed when passed by value, so each call builds fresh ones.
        const outputs = allOutputs.map((o) => {
          if (!o.address) throw new Error("Output is missing address.");
          const amount = BigInt(o.amountSompi);
          if (isV1 && o.covenant && o.covenant.covenantId) {
            const binding = new sdk.CovenantBinding(o.covenant.authorizingInput, new sdk.Hash(o.covenant.covenantId));
            return { amountSompi: amount, output: sdk.PaymentOutput.withCovenant(new sdk.Address(o.address), amount, binding) };
          }
          return { amountSompi: amount, output: new sdk.PaymentOutput(new sdk.Address(o.address), amount) };
        });

        // TX-SEQUENCE-1 / L1-14: every input gets sequence 0, v1 included (the v1 path used to keep kaspa-wasm's numbering,
        // input k = sequence k: a relative lock of k DAA); an input whose plan states a sequence (V1-ENGINE-2) gets that one.
        const unsignedTx = createBalancedTransaction(sdk, { utxos, outputs, feeSompi: priorityFee });
        const statedSequences = sourceInputs.map((u: any) => (u?.sequence !== undefined ? BigInt(u.sequence) : undefined));
        const hasStatedSequence = statedSequences.some((s: bigint | undefined) => s !== undefined && s !== 0n);

        if (isV1) {
          // Group outputs with empty covenantId by authorizingInput to populate genesis covenants
          const genesisGroups = new Map<number, number[]>();
          allOutputs.forEach((o, idx) => {
            if (o.covenant && !o.covenant.covenantId) {
              const authIn = o.covenant.authorizingInput;
              if (!genesisGroups.has(authIn)) genesisGroups.set(authIn, []);
              genesisGroups.get(authIn)!.push(idx);
            }
          });

          if (genesisGroups.size > 0) {
            const groupsArray = Array.from(genesisGroups.entries()).map(([authIn, outIndices]) => {
              return new sdk.GenesisCovenantGroup(authIn, outIndices);
            });
            unsignedTx.populateGenesisCovenants(groupsArray);
          }
          unsignedTx.version = 1;

          if (plan.storageMass !== undefined) {
            unsignedTx.storageMass = BigInt(plan.storageMass);
          }
        }

        const inputs = unsignedTx.inputs;
        for (let i = 0; i < inputs.length; i++) {
          const budget = inputBudgets[i];
          if (budget !== undefined) inputs[i].computeBudget = budget;
          if (unsignedTx.version === 1) {
            inputs[i].sigOpCount = 0;
          }
          const stated = statedSequences[i];
          if (stated !== undefined) inputs[i].sequence = stated;
        }
        // CLTV · the plan's lock time (0 when it states none: the transaction as before)
        if (planLockTime !== 0n) unsignedTx.lockTime = planLockTime;
        // V1-TXID-1: the version, compute budgets, sig-op counts, stated sequences and lock time set above are covered by
        // the transaction's id, which kaspa-wasm recomputes only on finalize(): without it the txId declared below would be
        // the id of the transaction as built (version 0), not of the one signed and serialized. (RC1 · D1: the storage
        // mass is not covered by the id, in v0 or v1 — measured with the official kaspa-wasm 2.1.0; it is committed.)
        if (isV1 || plan.computeBudget !== undefined || hasStatedSequence || planLockTime !== 0n) unsignedTx.finalize();
        if (BigInt(unsignedTx.lockTime ?? 0n) !== planLockTime) {
          throw Object.assign(new Error(`LOCK_TIME_NOT_APPLIED: the SDK did not keep the plan's lock time ${planLockTime} on the transaction`), { code: "LOCK_TIME_NOT_APPLIED" });
        }
        return unsignedTx;
      };

      // 5. Execute authorizers per input
      const inputOverrides: Record<number, { signatureScript: string }> = {};
      
      if (!authorizers || Object.keys(authorizers).length === 0) {
        throw new Error("MISSING_INPUT_AUTHORIZER: No authorizers were provided for the transaction.");
      }
      
      // Need a temporary transaction to get the number of inputs
      const dummyTx = createFreshTx();
      const numInputsWasm = dummyTx.inputs.length;
      
      for (let i = 0; i < numInputsWasm; i++) {
        const authorizer = authorizers[i];
        if (!authorizer) {
           throw new Error(`MISSING_INPUT_AUTHORIZER: No authorizer was provided for input index ${i}.`);
        }
        
        // Use a fresh transaction for each authorizer to avoid mutation side-effects
        const txForAuth = createFreshTx();
        
        const authorization = await authorizer.authorize({
          inputIndex: i,
          plan: plan,
          wasmTransaction: txForAuth,
          wasm: sdk
        });
        
        let sigScript: string | undefined;

        if (p2shWithoutContract(i) && authorization.kind !== "signature-script") throw p2shUnlockUnavailable(i);
        // ECDSA spends · an ECDSA input is signed by an ECDSA signer (or takes the caller's own unlocking script), never with
        // Schnorr (RC1 · D7: it used to be signed with Schnorr); an ECDSA signer signs nothing else
        if (authorization.kind === "wasm-signer" && ecdsaInputs.has(i) !== isEcdsaInputSigner(authorization)) {
          throw schemeMismatch(
            ecdsaInputs.has(i)
              ? `input ${i} is an ECDSA P2PK input and its authorizer signs Schnorr: it would carry a signature the node can only reject. Nothing was signed.`
              : `input ${i} is not an ECDSA P2PK input and its authorizer signs ECDSA. Nothing was signed.`,
            i
          );
        }

        if (authorization.kind === "signature-script") {
          sigScript = authorization.signatureScript;
        } else if (authorization.kind === "wasm-signer") {
          sigScript = await authorization.signer.signInput({
            inputIndex: i,
            plan: plan,
            wasmTransaction: txForAuth,
            wasm: sdk
          });
        }
        
        if (!sigScript || sigScript.trim() === "") {
           throw new Error(`INVALID_SIGNATURE_SCRIPT: Authorizer for input ${i} failed to return a signatureScript.`);
        }
        
        if (!/^[0-9a-fA-F]+$/.test(sigScript)) {
           throw new Error(`INVALID_SIGNATURE_SCRIPT: Authorizer for input ${i} returned a non-hex signatureScript.`);
        }
        
        inputOverrides[i] = { signatureScript: sigScript };
      }
      
      // Final transaction for JSON serialization
      const finalTx = createFreshTx();
      const signedTx = finalTx;

      // 6. Serialize (serializeToObject keeps amounts as exact bigints)
      const rpcTx = parseWasmTxToRpc(signedTx.serializeToObject(), signedTx, inputOverrides, plan);
      const rawTx = JSON.stringify(rpcTx);

      return {
        signatureKind: "kaspa",
        signerAddress: input.accountName || plan.from.address || "authorized",
        signedTransaction: {
          format: "hex",
          payload: rawTx
        },
        txId: signedTx.id,
        signature: {
          // We use the txid as the signature identifier in the artifact
          value: signedTx.id || plan.contentHash || recomputeDeclaredContentHash(plan)
        }
      };
    } catch (error: any) {
      // RC1 · D7 / ECDSA spends: the typed refusals of a scheme go out as they are (they name no key material)
      if (["ECDSA_SPEND_NOT_SUPPORTED", "INPUT_KEY_SCHEME_MISMATCH", "PRIVATE_KEY_DOES_NOT_CONTROL_INPUT", "UTXO_ENTRY_MISSING"].includes(error?.code)) throw error;
      // MAINNET-ONE-DOOR-1 (F8): a mainnet refusal (an authorizer's MAINNET_SIGNING_DISABLED, for one) goes out as it is,
      // with its code and metadata: it names no key material, and a caller sorts refusals by code
      if (/^MAINNET_[A-Z0-9_]+$/.test(String(error?.code ?? ""))) throw error;
      // Never log the private key
      const wrapped = new Error(
        `Kaspa WASM signing failed: ${error instanceof Error ? error.stack || error.message : JSON.stringify(error, Object.getOwnPropertyNames(error))}`
      );
      // a typed refusal keeps its code through the wrapper
      // (FINDINGS-CHECK 2026-12-02: the serializer's refusals too, RPC_SERIALIZATION_* and RPC_COMPUTE_BUDGET_*)
      if (error?.code === "V1_P2SH_UNLOCK_UNAVAILABLE" || error?.code === "LOCK_TIME_NOT_APPLIED" || /^RPC_(SERIALIZATION|COMPUTE_BUDGET)_[A-Z_]+$/.test(String(error?.code ?? ""))) {
        (wrapped as any).code = error.code;
      }
      throw wrapped;
    }
  }
}

const budgetError = (code: string, message: string) => Object.assign(new Error(`${code}: ${message}`), { code });

/** ECDSA spends · the typed refusal of a key or signer of the other scheme than the input's (no key material named). */
const schemeMismatch = (message: string, input: number) => Object.assign(new Error(`INPUT_KEY_SCHEME_MISMATCH: ${message}`), { code: "INPUT_KEY_SCHEME_MISMATCH", input });

/**
 * RC1 · D7: refuses a plan stating a lock time other than 0 (LOCK_TIME_NOT_SUPPORTED); an absent or explicit 0 passes.
 * @deprecated CLTV: the signer no longer calls it — it signs the typed lock time a plan authorizes (tx-builder
 * `planLockTimeValue`). Kept, unchanged, for callers that require lock time 0.
 */
export function assertPlanLockTimeZero(plan: unknown): void {
  const stated = (plan as { lockTime?: unknown } | null | undefined)?.lockTime;
  if (stated === undefined || stated === null) return;
  let value: bigint | undefined;
  try {
    value = typeof stated === "bigint" ? stated : typeof stated === "number" || (typeof stated === "string" && /^\d+$/.test(stated)) ? BigInt(stated) : undefined;
  } catch {
    value = undefined;
  }
  if (value === 0n) return;
  throw Object.assign(
    new Error(
      `LOCK_TIME_NOT_SUPPORTED: the plan states lock time ${JSON.stringify(typeof stated === "bigint" ? stated.toString() : stated)}; HardKAS builds and signs ` +
        "every transaction with lock time 0 (absolute time locks, CLTV, are not supported in this release). Nothing was signed."
    ),
    { code: "LOCK_TIME_NOT_SUPPORTED" }
  );
}

/**
 * The compute budget the internal signer commits for input `index` of `plan`. v1: the input's own `computeBudget` (a u16
 * number, as the plan schema has it) or the legacy plan-level one (a decimal string), equal when both are stated;
 * V1_COMPUTE_BUDGET_INVALID for anything else, V1_COMPUTE_BUDGET_REQUIRED when neither is. v0: the plan-level value as
 * before (undefined when absent).
 */
function v1InputComputeBudget(plan: any, input: any, index: number): number | undefined {
  if (plan.txVersion !== 1) return plan.computeBudget !== undefined ? Number(plan.computeBudget) : undefined;
  const u16 = (v: unknown, where: string): number => {
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,5}$/.test(v) ? Number(v) : Number.NaN;
    if (!Number.isInteger(n) || n < 0 || n > 0xffff) {
      throw budgetError("V1_COMPUTE_BUDGET_INVALID", `${where} ${JSON.stringify(v)} is not a compute budget (u16)`);
    }
    return n;
  };
  if (input?.computeBudget !== undefined && typeof input.computeBudget !== "number") {
    throw budgetError("V1_COMPUTE_BUDGET_INVALID", `input ${index}.computeBudget ${JSON.stringify(input.computeBudget)} is not a compute budget (u16 number)`);
  }
  const own = input?.computeBudget !== undefined ? u16(input.computeBudget, `input ${index}.computeBudget`) : undefined;
  const whole = plan.computeBudget !== undefined ? u16(plan.computeBudget, "the plan's computeBudget") : undefined;
  if (own !== undefined && whole !== undefined && own !== whole) {
    throw budgetError("V1_COMPUTE_BUDGET_INVALID", `input ${index} states compute budget ${own} and the plan ${whole}`);
  }
  const budget = own ?? whole;
  if (budget === undefined) {
    throw budgetError(
      "V1_COMPUTE_BUDGET_REQUIRED",
      `input ${index} of a v1 plan states no compute budget: its unlock runs metered against budget × 10 000 + 9 999 script units ` +
        "(a Schnorr signature check alone takes 100 000), and the signer does not sign with an unstated 0"
    );
  }
  return budget;
}

/**
 * Security guard for network types.
 */
export function assertSigningNetworkAllowed(input: {
  network: NetworkId;
  mode: string;
  allowMainnet?: boolean | undefined;
}): void {
  // MA-04 / HK-12: KaspaWasmPrivateKeySigner uses locally managed keys, which are permanently prohibited on mainnet.
  // `allowMainnet` (deprecated) no longer lifts it.
  void input.allowMainnet;
  assertNoHardkasKeyOnMainnet([input.network], "kaspa-wasm signer");
}
