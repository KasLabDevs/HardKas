import fs from "node:fs/promises";
import path from "node:path";
import { UI } from "../../ui.js";
import { getOutput } from "../../output.js";
import { loadSession, saveSession } from "./fs.js";
import { HardkasCliError, HardkasExitCode } from "../../cli-errors.js";
import {
  Hardkas,
  pskt,
  completeWalletPayment,
  isAuthoredPlan,
  deriveWalletSignSummary,
  formatWalletSignSummary,
  checkWalletSignedTransaction,
  mainnetWalletReviewText,
  reviewMainnetWalletPlan,
  verifyWalletSignedTransaction,
  walletPaymentRequestOf,
  walletPublicKeyOf,
  WALLET_SIGN_REQUEST_SCHEMA,
  type WalletSignRequest,
  type WalletSignSummary
} from "@hardkas/sdk";
import { ArtifactStoreMutation, calculateContentHash, CURRENT_HASH_VERSION } from "@hardkas/artifacts";
import { stripBom, assertMainnetTransactionsDisabled, declaredNetworkIdOf, isMainnetNetworkId, kaspaSighashInputsFromWasm } from "@hardkas/core";
import { explicitWorkspaceOrCwd } from "../../workspace-root.js";

/**
 * R1-5 (2026-12-07) · the transaction the payment signer builds for a plan off mainnet (kaspa-wasm's safe JSON and its
 * id): the one `pskt sign --external-signed` verifies a wallet's signatures against. Undefined when the signer builds none
 * for this plan (not a payment it signs, or kaspa-wasm unavailable). Nothing is signed: each input's unlock is an all-zero
 * placeholder in the shape of a P2PK unlock, never a signature, and what the signer returns is discarded.
 */
async function paymentTransactionOfPlan(plan: any): Promise<{ json: string; id: string } | undefined> {
  const networkId = typeof plan?.networkId === "string" ? plan.networkId : undefined;
  const inputs: unknown[] = Array.isArray(plan?.inputs) ? plan.inputs : [];
  if (!networkId || inputs.length === 0) return undefined;
  try {
    const { signTxPlanArtifact } = await import("@hardkas/accounts");
    const { resolveExecutionTarget, loadHardkasConfig } = await import("@hardkas/config");
    const loaded = await loadHardkasConfig();
    let captured: { json: string; id: string } | undefined;
    await signTxPlanArtifact({
      target: plan.execution || resolveExecutionTarget({ config: loaded.config, network: networkId }).target,
      planArtifact: plan,
      authorizers: Object.fromEntries(
        inputs.map((_, i) => [
          i,
          {
            authorize(ctx: any) {
              if (!captured) captured = { json: String(ctx.wasmTransaction.serializeToSafeJSON()), id: String(ctx.wasmTransaction.id) };
              return { kind: "signature-script" as const, signatureScript: `41${"00".repeat(65)}` };
            }
          }
        ])
      ),
      config: loaded.config,
      allowMainnet: false
    }).catch(() => undefined);
    return captured as { json: string; id: string } | undefined;
  } catch {
    return undefined;
  }
}

/**
 * R1-5 (2026-12-07) · the plan as the wallet route builds its PSKT from it, so that the PSKT handed to a wallet is the
 * payment signer's transaction itself — the one checked before the wallet is asked and the one its signatures are
 * verified against — not another with the same outputs: an input that states no sequence gets 0, as the signer gives it
 * (TX-SEQUENCE-1; a PSKT input that states none is final, u64::MAX: another transaction, with another id), and the inputs
 * of a version 1 plan get sig-op count 0, as the signer sets them. A copy: the plan itself is not changed. Whether the
 * PSKT then is that transaction is checked field by field (`psktTransactionIssue`): its id alone does not cover a compute
 * budget or a storage mass, which the PSKT HardKAS builds does not carry.
 */
function walletPsktPlanOf(plan: any): any {
  const copy = structuredClone(plan);
  const v1 = Number(copy?.txVersion ?? 0) === 1;
  for (const key of ["inputs", "selectedUtxos"] as const) {
    if (!Array.isArray(copy?.[key])) continue;
    copy[key] = copy[key].map((input: any) =>
      input && typeof input === "object"
        ? { ...input, ...(input.sequence === undefined || input.sequence === null ? { sequence: "0" } : {}), ...(v1 ? { sigOpCount: 0 } : {}) }
        : input
    );
  }
  return copy;
}

/**
 * R1-5 (2026-12-07) · what differs between a PSKT session's one transaction, as a wallet builds it from the PSKT, and the
 * transaction a wallet route checked (`checkedJson`, kaspa-wasm safe JSON): every field a signature commits to and the id,
 * compared as the import compares what a wallet returns (`checkWalletSignedTransaction`, with no input asked to be
 * signed: none may carry a signature script). Undefined when the PSKT is exactly that transaction.
 */
function psktTransactionIssue(session: any, checkedJson: string): string | undefined {
  try {
    checkWalletSignedTransaction(checkedJson, pskt.unsignedTransactionJsonOf(session?.payload), []);
    return undefined;
  } catch (e: any) {
    const said = String(e?.message ?? e);
    return /sign: (.*?)\. A signature/.exec(said)?.[1] ?? said;
  }
}

/** A mainnet address (by its prefix): what a file's network label cannot hide. */
function isMainnetAddress(value: unknown): boolean {
  return typeof value === "string" && /^kaspa:/i.test(value.trim());
}

/**
 * MAINNET-ONE-DOOR-1 (R-14): whether a wallet-route file is about mainnet. Its network names (a plan's `networkId` and
 * execution network, a session's `networkId`) are read through this workspace's config (a workspace may name its mainnet
 * anything), the plan's addresses by their prefix. A file that names another network while its plan pays, spends or
 * returns change to a mainnet address is refused (PSKT_NETWORK_MISMATCH): a signature does not commit to a network, and
 * the label is the file's own. Reads the config only; contacts nothing.
 */
async function walletRouteOnMainnet(networks: readonly unknown[], plan: any): Promise<boolean> {
  const { loadHardkasConfig } = await import("@hardkas/config");
  const config = ((await loadHardkasConfig()) as { config?: any }).config ?? {};
  const names = networks.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  const labelled = names.some((n) => isMainnetNetworkId(declaredNetworkIdOf(config, n) ?? n));
  const addresses: unknown[] = [
    plan?.from?.address,
    plan?.to?.address,
    plan?.change?.address,
    ...(Array.isArray(plan?.outputs) ? plan.outputs.map((o: any) => o?.address) : []),
    ...(Array.isArray(plan?.inputs) ? plan.inputs.map((i: any) => i?.address) : [])
  ];
  const mainnetAddresses = [...new Set(addresses.filter(isMainnetAddress) as string[])];
  if (mainnetAddresses.length > 0 && !labelled) {
    throw new HardkasCliError(
      "PSKT_NETWORK_MISMATCH",
      `The plan names ${names.length > 0 ? `network ${names.map((n) => JSON.stringify(n)).join(" / ")}` : "no network"} and mainnet address(es) ` +
        `(${mainnetAddresses.slice(0, 3).join(", ")}${mainnetAddresses.length > 3 ? ", ..." : ""}). A signature does not commit to a network: ` +
        "a mainnet payment is planned and handed to a wallet as one. Nothing was exported or imported.",
      { exitCode: HardkasExitCode.POLICY_DENIED }
    );
  }
  return labelled;
}

/** The SDK on the network a mainnet wallet-route file names, in this workspace (it holds the plan store). */
async function openMainnetWalletSdk(network: unknown): Promise<Hardkas> {
  if (typeof network !== "string" || network.trim() === "") {
    throw new HardkasCliError("PSKT_NETWORK_MISMATCH", "The plan names no network. Nothing was exported or imported.", { exitCode: HardkasExitCode.POLICY_DENIED });
  }
  return Hardkas.open({ cwd: explicitWorkspaceOrCwd(), network });
}

/**
 * MAINNET-ONE-DOOR-1 (R-14) · `pskt export` of a mainnet plan. The file only names the plan (its contentHash): what is
 * exported is this workspace's stored copy, checked by `tx.checkMainnetWalletPlan` (full identity, strict verification,
 * planned by this user on this computer, the header, the change to the payer, the fee limit, freshness, keys by key).
 * The PSKT is built from that copy, and the review printed is read back from the PSKT itself: every output, the change,
 * the fee. The session file carries no summary (on mainnet nothing reads one). R1-5: the PSKT is exactly the transaction
 * of the request `walletPaymentRequestOf` builds from that copy (with every check made before a wallet is asked), by id,
 * or nothing is exported (MAINNET_REVIEW_UNREADABLE).
 */
async function exportMainnetPskt(filePlan: any, options: { out: string; adapter?: string; force: boolean; json: boolean }): Promise<void> {
  const sdk = await openMainnetWalletSdk(filePlan?.networkId);
  try {
    const checked: any = await sdk.tx.checkMainnetWalletPlan(String(filePlan?.contentHash ?? ""));
    // R1-5 (2026-12-07): the request HardKAS would hand a wallet for this plan, built with every check made before a wallet
    // is asked (its transaction read as a page reads it, held to the plan: inputs, every output, the change, the fee), and
    // the PSKT exported must be exactly its transaction (the id the review reads from the PSKT itself)
    const { request } = await walletPaymentRequestOf(sdk, checked);
    const session: any = await pskt.exportSession(walletPsktPlanOf(checked), options.adapter);
    const review = reviewMainnetWalletPlan({ plan: checked, payload: session.payload });
    if (
      session.planId !== checked.planId ||
      session.networkId !== checked.networkId ||
      (session.unsignedTransactionId !== review.txId && session.unsignedTransactionId !== checked.planId)
    ) {
      throw new HardkasCliError(
        "MAINNET_REVIEW_UNREADABLE",
        "Refusing to hand this mainnet plan to a wallet: the PSKT session does not name the checked plan, its network and its transaction. Nothing was exported or imported.",
        { exitCode: HardkasExitCode.POLICY_DENIED }
      );
    }
    const issue = review.txId !== request.txId ? `the PSKT is transaction ${review.txId}, the one checked is ${request.txId}` : psktTransactionIssue(session, request.txJsonString);
    if (issue !== undefined) {
      throw new HardkasCliError(
        "MAINNET_REVIEW_UNREADABLE",
        `Refusing to hand this mainnet plan to a wallet: the PSKT is not exactly the transaction HardKAS checked and verifies the wallet's signatures against (${issue}). Nothing was exported or imported.`,
        { exitCode: HardkasExitCode.POLICY_DENIED }
      );
    }
    await saveSession(session, options.out, options.force);
    if (!options.json) {
      UI.logHuman("\n" + mainnetWalletReviewText(review) + "\n");
      UI.success(`PSKT session exported to ${options.out}`);
    }
  } finally {
    await sdk.close();
  }
}

/**
 * A18-1 (audit of 2026-12-12) · the wallet route off mainnet. A signature does not commit to a network, and a plan
 * file's network label and address prefixes are the file's own word: a plan that names a test network can spend outputs
 * of another one, mainnet included, and what a wallet signs for it is valid wherever those outputs exist. So a plan is
 * handed to a wallet, and a wallet's signature of it is taken, only when:
 *  - this user made that exact plan here (PLAN-AUTHORSHIP-1: an authenticated record of its contentHash under the user's
 *    own HARDKAS_HOME, and the file still hashes to it) — HardKAS's planner chose its inputs from the node; or
 *  - the caller says it is someone else's (`--foreign-plan`, as `tx sign` asks) AND the signer's own node of that network
 *    (`--network`, else the workspace's; never the file's label) lists every input as unspent, as `pskt sign` requires of
 *    a session it signs with a key (A1). No node for it (the simulator, a network with no endpoint): refused.
 * `whether` says which of the two held. Reads no key; a foreign plan contacts the signer's own node only.
 */
async function assertWalletRoutePlan(
  plan: any,
  session: any,
  options: { readonly foreignPlan?: boolean | undefined; readonly network?: string | undefined },
  action: "exported" | "imported"
): Promise<"authored" | "foreign-checked"> {
  // the record is of a contentHash: it counts only for a file that still hashes to it, under the current hash version
  // (an older one left material fields outside the hash)
  let intact = false;
  try {
    intact = plan?.hashVersion === CURRENT_HASH_VERSION && typeof plan?.contentHash === "string" && calculateContentHash(plan, CURRENT_HASH_VERSION) === plan.contentHash;
  } catch {
    intact = false;
  }
  if (intact && isAuthoredPlan(plan)) return "authored";
  if (options.foreignPlan !== true) {
    throw new HardkasCliError(
      "TX_PLAN_NOT_AUTHORED",
      `Refusing to hand this plan to a wallet: it was not made by this user here (no record of its contentHash ${String(plan?.contentHash ?? "(none)")}, ` +
        "or the file no longer hashes to it): it was planned on another machine or by someone else, or changed after it was planned. " +
        "A signature does not commit to a network: a plan that names a test network can spend outputs of another one, mainnet included, " +
        "and a wallet's signature of it is valid wherever those outputs exist. If it is a plan you mean to use, pass --foreign-plan: " +
        "HardKAS then asks your own node of that network (--network, default the workspace's) and goes on only when it lists every input as unspent. " +
        `Nothing was ${action}.`,
      { exitCode: HardkasExitCode.POLICY_DENIED }
    );
  }
  // the refusals are `pskt sign`'s own (one rule, one set of codes); here no key was about to sign, so they end by
  // saying what did not happen
  const relabelled = (e: unknown): unknown => {
    const cli: any = asCliError(e);
    if (!(cli instanceof HardkasCliError)) return cli;
    return new HardkasCliError(cli.code, `${String(cli.message).replace(/ Nothing was signed\.$/, "")} Nothing was ${action}.`, { exitCode: cli.exitCode });
  };
  let signer: Awaited<ReturnType<typeof resolvePsktSigner>>;
  try {
    signer = await resolvePsktSigner(options.network);
  } catch (e) {
    throw relabelled(e);
  }
  const count = Array.isArray(plan?.inputs) ? plan.inputs.length : 0;
  const { JsonWrpcKaspaClient } = await import("@hardkas/kaspa-rpc");
  const node = new JsonWrpcKaspaClient({ rpcUrl: signer.rpcUrl, expectedNetworkId: signer.networkId });
  try {
    await pskt.assertSessionSignable(session, Array.from({ length: count }, (_, i) => i), { networkId: signer.networkId, node });
  } catch (e) {
    throw relabelled(e);
  } finally {
    await node.close();
  }
  return "foreign-checked";
}

export async function runPsktExport(options: { plan: string, out: string, adapter?: string, foreignPlan?: boolean, network?: string, force: boolean, json: boolean }) {
  if (options.json) UI.setJsonMode(true);

  const planPath = path.resolve(options.plan);
  const planStr = await fs.readFile(planPath, "utf8");
  const plan = JSON.parse(stripBom(planStr));

  try {
    if (await walletRouteOnMainnet([plan?.networkId, plan?.execution?.network], plan)) {
      await exportMainnetPskt(plan, options);
      return;
    }
  } catch (e) {
    throw asCliError(e);
  }

  // R1-5 (2026-12-07): a payment a wallet signs — the transaction the payment signer builds for this plan, read as a page
  // reads it (the payer's inputs, standard outputs) — is summarized from that transaction, never from the plan's header
  // (`to`, `amountSompi`, `change`), and the PSKT handed to the wallet must be that transaction exactly: else nothing is
  // exported. Any other plan (multisig, a sweep the payment signer does not build…) is exported with no summary.
  const built = await paymentTransactionOfPlan(plan);
  const from = typeof plan?.from?.address === "string" ? plan.from.address : undefined;
  const derived =
    built !== undefined && from !== undefined
      ? deriveWalletSignSummary({ networkId: String(plan.networkId), address: from, txJsonString: built.json, txId: built.id })
      : undefined;
  const summary: WalletSignSummary | undefined = derived !== undefined && "summary" in derived ? derived.summary : undefined;
  const session = await pskt.exportSession(summary !== undefined ? walletPsktPlanOf(plan) : plan, options.adapter);
  if (summary !== undefined) {
    const mismatch =
      session.unsignedTransactionId !== built!.id
        ? `the PSKT names transaction ${String(session.unsignedTransactionId)}, the one checked is ${built!.id}`
        : psktTransactionIssue(session, built!.json);
    if (mismatch !== undefined) {
      throw new HardkasCliError(
        "WALLET_SIGN_REQUEST_INVALID",
        `The PSKT built from this plan is not the transaction HardKAS checks and verifies the wallet's signatures against (${mismatch}): ` +
          "a wallet would be asked to sign another transaction than the one shown. Nothing was exported.",
        { exitCode: HardkasExitCode.RUNTIME_FAILURE }
      );
    }
  }
  if (summary !== undefined) {
    (session as any).metadata = { ...((session as any).metadata ?? {}), summary };
  }

  // A18-1: this user's own plan, or a foreign one whose every input the signer's own node lists as unspent
  await assertWalletRoutePlan(plan, session, options, "exported");

  await saveSession(session, options.out, options.force);
  if (!options.json) {
    UI.logHuman(
      "\n" +
        (summary !== undefined
          ? formatWalletSignSummary(summary)
          : "No summary: HardKAS does not read this plan's transaction as a payment of one wallet, so nothing here says what this PSKT pays. Check every output in the signer before signing.") +
        "\n"
    );
    UI.success(`PSKT session exported to ${options.out}`);
  }
}

export async function runPsktImport(options: { file: string, payload: string, out: string, force: boolean, json: boolean }) {
  throw new HardkasCliError("PSKT_NOT_IMPLEMENTED", "import command not fully implemented yet", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
}

/**
 * TX-09: the inputs a `pskt sign` signs: `--inputs 0,2` when given, else the session requirements this participant is
 * eligible for. Never an empty list (the adapters refuse one), never every input by default.
 */
export function psktInputsToSign(
  session: { requirements?: readonly { inputIndex: number; eligibleParticipants?: readonly string[] }[] },
  participantId: string,
  inputs?: string
): number[] {
  if (inputs !== undefined) {
    const parts = String(inputs).split(",").map((s) => s.trim()).filter((s) => s !== "");
    const indexes = parts.map((s) => (/^\d+$/.test(s) ? Number(s) : NaN));
    if (indexes.length === 0 || indexes.some((i) => !Number.isSafeInteger(i)) || new Set(indexes).size !== indexes.length) {
      throw new HardkasCliError("INVALID_ARGUMENT", `--inputs ${JSON.stringify(inputs)} must be a comma-separated list of distinct input indexes (e.g. 0,2).`, { exitCode: HardkasExitCode.USAGE_ERROR });
    }
    return indexes;
  }
  const eligible = (session.requirements ?? []).filter((r) => (r.eligibleParticipants ?? []).includes(participantId)).map((r) => r.inputIndex);
  if (eligible.length === 0) {
    throw new HardkasCliError(
      "INVALID_ARGUMENT",
      `No input of this session names "${participantId}" as an eligible signer; pass --inputs <indexes> to choose them explicitly. Nothing was signed.`,
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }
  return eligible;
}

/** A HardkasError (code + message) of the SDK as the CLI's typed error, with the exit code its kind calls for. */
function asCliError(e: any): unknown {
  if (e instanceof HardkasCliError || typeof e?.code !== "string") return e;
  const policy = /^MAINNET_/.test(e.code) || e.code === "PSKT_NETWORK_MISMATCH";
  const usage = e.code === "PSKT_SIGNER_NETWORK_REQUIRED" || e.code === "NETWORK_ENDPOINT_INVALID";
  return new HardkasCliError(e.code, String(e.message ?? e).replace(new RegExp(`^${e.code}: `), ""), {
    exitCode: policy ? HardkasExitCode.POLICY_DENIED : usage ? HardkasExitCode.USAGE_ERROR : HardkasExitCode.RUNTIME_FAILURE
  });
}

export interface PsktSigner {
  /** The network name as the caller gave it (`--network` or the workspace's). */
  readonly name: string;
  /** The network that name declares (`networks[name].network`, else the name): what the session must say. */
  readonly networkId: string;
  /** The signer's node for that network, by the shared endpoint authority. */
  readonly rpcUrl: string;
}

/**
 * A1 (audit 2026-11-13): the signer's OWN network and node, never the session file's label (a signature does not commit to a
 * network). The network is `--network`, else the workspace's (its execution default's, else `defaultNetwork`) when a
 * workspace config file exists; none is PSKT_SIGNER_NETWORK_REQUIRED. Mainnet is refused. Its node is the one the shared
 * endpoint authority gives (the declared `rpcUrl`, or a local network's default); a network without one (the simulator,
 * a public testnet that declares none) leaves the inputs unverified: PSKT_INPUTS_UNVERIFIED, nothing signed. Reads no key
 * and contacts nothing.
 */
export async function resolvePsktSigner(explicitNetwork: string | undefined): Promise<PsktSigner> {
  const { loadHardkasConfig, resolveNodeEndpoint } = await import("@hardkas/config");
  const { declaredNetworkIdOf, assertNoHardkasKeyOnMainnet } = await import("@hardkas/core");
  const loaded: { path?: string; config: any } = await loadHardkasConfig();
  const config = loaded.config ?? {};
  let name = typeof explicitNetwork === "string" && explicitNetwork.trim() !== "" ? explicitNetwork.trim() : undefined;
  let simulatorTarget = false;
  if (!name && loaded.path) {
    const exec = config.execution;
    const target = exec?.default ? exec.targets?.[exec.default] : undefined;
    name = typeof target?.network === "string" ? target.network : typeof config.defaultNetwork === "string" ? config.defaultNetwork : undefined;
    simulatorTarget = target?.mode === "simulator";
  }
  if (!name) {
    throw new HardkasCliError(
      "PSKT_SIGNER_NETWORK_REQUIRED",
      "Name the network you sign for with --network, or run in a workspace whose config names one. A PSKT is never signed for the network the session file declares (a signature does not commit to a network). Nothing was signed.",
      { exitCode: HardkasExitCode.USAGE_ERROR }
    );
  }
  const networkId = declaredNetworkIdOf(config, name) ?? name;
  try {
    assertNoHardkasKeyOnMainnet([name, networkId], "pskt sign");
  } catch (e) {
    throw asCliError(e);
  }
  const entry = config.networks?.[name];
  if (networkId === "simulated" || entry?.kind === "simulated" || simulatorTarget) {
    throw new HardkasCliError(
      "PSKT_INPUTS_UNVERIFIED",
      `Network '${name}' is the HardKAS simulator: it has no node that could list the inputs to be signed, and a PSKT is signed only on inputs the signer's own node lists as unspent. Use --network with a node network (simnet, testnet-10, …). Nothing was signed.`,
      { exitCode: HardkasExitCode.RUNTIME_FAILURE }
    );
  }
  try {
    return { name, networkId, rpcUrl: resolveNodeEndpoint({ config, networkId: name }).url };
  } catch (e: any) {
    if (e?.code === "NETWORK_ENDPOINT_REQUIRED") {
      throw new HardkasCliError(
        "PSKT_INPUTS_UNVERIFIED",
        `No node is configured for '${name}', so the inputs to be signed cannot be checked on it, and a PSKT is signed only on inputs the signer's own node lists as unspent. Declare networks['${name}'].rpcUrl in hardkas.config.ts. Nothing was signed.`,
        { exitCode: HardkasExitCode.RUNTIME_FAILURE }
      );
    }
    throw asCliError(e);
  }
}

/**
 * MAINNET-ONE-DOOR-1 (R-14) · `pskt sign --external-signed` on mainnet. What is imported is the signed transaction a
 * wallet returns, with `--plan` naming the plan; a signed session file is refused (MAINNET_PSKT_SESSION_IMPORT_REFUSED).
 * The plan is this workspace's stored copy, checked by `tx.checkMainnetWalletPlan`; the session must be that plan's, on
 * its network, for its transaction. The transaction is rebuilt from the checked plan (`walletPaymentRequestOf`) and
 * reviewed from itself (every output, the change, the fee); the wallet's transaction and signatures are verified against
 * it and signed into the plan by `completeWalletPayment`, through `sdk.tx.sign` (stored like any signed transaction).
 * The session's summary and provenance are never read. Nothing is sent: `hardkas tx send` sends it, through the door.
 */
async function importExternalSignedPsktOnMainnet(session: any, extRaw: any, filePlan: any, options: { out: string; force: boolean; json: boolean }): Promise<void> {
  if (extRaw && typeof extRaw === "object" && extRaw.kind === "hardkas-portable-signing-session") {
    throw new HardkasCliError(
      "MAINNET_PSKT_SESSION_IMPORT_REFUSED",
      "Refusing to import this mainnet signature: on mainnet HardKAS imports the signed transaction a wallet returns " +
        "(`pskt sign <session> --external-signed <signed-tx.json> --plan <plan.json>`), verified against the plan in this workspace's store. " +
        "A signed PSKT session file is not imported (HardKAS signs no mainnet PSKT with a key of its own, and what a session file says of itself verifies nothing). " +
        "Nothing was exported or imported.",
      { exitCode: HardkasExitCode.POLICY_DENIED }
    );
  }
  if (filePlan === undefined) {
    throw new HardkasCliError("INVALID_ARGUMENT", "Pass --plan <planPath> when importing an externally signed raw transaction JSON into a PSKT session.", { exitCode: HardkasExitCode.USAGE_ERROR });
  }
  const sdk = await openMainnetWalletSdk(filePlan?.networkId);
  try {
    const checked: any = await sdk.tx.checkMainnetWalletPlan(String(filePlan?.contentHash ?? ""));
    if (typeof session?.planId !== "string" || session.planId !== checked.planId) {
      throw new HardkasCliError("WALLET_REQUEST_MISMATCH", "The plan does not match this PSKT session's planId. Nothing was written.", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
    }
    if (session.networkId !== checked.networkId) {
      throw new HardkasCliError(
        "PSKT_NETWORK_MISMATCH",
        `The PSKT session is for ${JSON.stringify(session.networkId)} and its plan for ${JSON.stringify(checked.networkId)}. Nothing was written.`,
        { exitCode: HardkasExitCode.POLICY_DENIED }
      );
    }
    const { request, unsignedTransaction } = await walletPaymentRequestOf(sdk, checked);
    const exportedId = reviewMainnetWalletPlan({ plan: checked }).txId;
    if (![request.txId, exportedId, checked.planId].includes(session.unsignedTransactionId)) {
      throw new HardkasCliError("WALLET_REQUEST_MISMATCH", "The plan does not build this PSKT session's unsigned transaction. Nothing was written.", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
    }
    // the review is read from the transaction the wallet's signatures are verified against, before anything is signed
    const review = reviewMainnetWalletPlan({ plan: checked, transaction: unsignedTransaction, txId: request.txId });
    const done = await completeWalletPayment(sdk, { plan: checked, request, returned: extRaw });
    // what is written is what `sdk.tx.sign` stored
    await saveSession(done.signed as any, options.out, options.force);
    if (!options.json) {
      UI.logHuman("\n" + mainnetWalletReviewText(review, "MAINNET - real funds. The transaction the wallet signed (verified; not sent):") + "\n");
      UI.success(`Externally signed transaction verified and saved to ${options.out}. Send it with \`hardkas tx send ${options.out}\`.`);
    }
  } finally {
    await sdk.close();
  }
}

async function importExternalSignedPskt(
  session: any,
  externalSignedPath: string,
  options: { plan?: string; foreignPlan?: boolean; network?: string; out: string; force: boolean; json: boolean }
): Promise<void> {
  assertMainnetTransactionsDisabled("sign", [session.networkId], "pskt sign --external-signed");
  const extStr = await fs.readFile(path.resolve(externalSignedPath), "utf8");
  const extRaw = JSON.parse(stripBom(extStr));
  // MAINNET-ONE-DOOR-1 (R-14): mainnet is decided from the session's network and the plan file's, and the plan's
  // addresses, before anything is printed. A plan file that cannot be read fails where it is needed (the raw branch).
  let filePlan: any;
  let filePlanError: unknown;
  if (options.plan) {
    try {
      filePlan = JSON.parse(stripBom(await fs.readFile(path.resolve(options.plan), "utf8")));
    } catch (e) {
      filePlanError = e;
    }
  }
  if (await walletRouteOnMainnet([session?.networkId, filePlan?.networkId, filePlan?.execution?.network], filePlan)) {
    if (filePlanError !== undefined) throw filePlanError;
    await importExternalSignedPsktOnMainnet(session, extRaw, filePlan, options);
    return;
  }
  // R1-5: a session file's summary is that file's own word, never shown as what the wallet signed. The raw route below
  // shows the summary read from the transaction the wallet's signatures are verified against; a merged session keeps the
  // file's metadata as it came.
  const summary: WalletSignSummary | undefined = session?.metadata?.summary;

  if (extRaw && typeof extRaw === "object" && extRaw.kind === "hardkas-portable-signing-session") {
    if (extRaw.sessionId !== session.sessionId || extRaw.networkId !== session.networkId || extRaw.unsignedTransactionId !== session.unsignedTransactionId) {
      throw new HardkasCliError("WALLET_REQUEST_MISMATCH", "The externally signed PSKT session does not match this session's identity, network, or unsigned transaction. Nothing was written.", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
    }
    const merged = await pskt.mergeSessions([session, extRaw]);
    if (summary) (merged as any).metadata = { ...((merged as any).metadata ?? {}), summary };
    await saveSession(merged, options.out, options.force);
    if (!options.json) UI.success(`Externally signed PSKT session verified and saved to ${options.out}`);
    return;
  }

  if (!options.plan) {
    throw new HardkasCliError("INVALID_ARGUMENT", "Pass --plan <planPath> when importing an externally signed raw transaction JSON into a PSKT session.", { exitCode: HardkasExitCode.USAGE_ERROR });
  }
  if (filePlanError !== undefined) throw filePlanError;
  const plan = filePlan;
  const { StaticSignatureScriptAuthorizer, signTxPlanArtifact } = await import("@hardkas/accounts");
  const { resolveExecutionTarget, loadHardkasConfig } = await import("@hardkas/config");
  const loaded = await loadHardkasConfig();
  const fromAddress = String(plan?.from?.address ?? "");
  const inputs: any[] = Array.isArray(plan?.inputs) ? plan.inputs : [];
  if (!fromAddress || inputs.length === 0) {
    throw new HardkasCliError("INVALID_ARGUMENT", "The plan must include inputs and a from.address to verify external signatures.", { exitCode: HardkasExitCode.USAGE_ERROR });
  }
  let captured: { json: string; id: string; object: any } | undefined;
  const target = plan.execution || resolveExecutionTarget({ config: loaded.config, network: plan.networkId }).target;
  try {
    await signTxPlanArtifact({
      target,
      planArtifact: plan,
      authorizers: Object.fromEntries(inputs.map((_, i) => [i, {
        authorize(ctx: any) {
          if (!captured) captured = { json: String(ctx.wasmTransaction.serializeToSafeJSON()), id: String(ctx.wasmTransaction.id), object: ctx.wasmTransaction.serializeToObject() };
          return { kind: "signature-script" as const, signatureScript: `41${"00".repeat(65)}` };
        }
      }])),
      config: loaded.config,
      // MAINNET-ONE-DOOR-1: this branch never takes a mainnet plan (importExternalSignedPsktOnMainnet does); the signer
      // refuses one that got here anyway
      allowMainnet: false
    });
  } catch (e) {
    if (!captured) throw asCliError(e);
  }
  if (session.planId && String(plan.planId ?? "") !== String(session.planId)) {
    throw new HardkasCliError("WALLET_REQUEST_MISMATCH", "The plan does not match this PSKT session's planId. Nothing was written.", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
  }
  const exportedForPlan = await pskt.exportSession(plan, session.runtimeBinding?.adapterId);
  if (!captured || (captured.id !== session.unsignedTransactionId && exportedForPlan.unsignedTransactionId !== session.unsignedTransactionId)) {
    throw new HardkasCliError("WALLET_REQUEST_MISMATCH", "The plan does not build this PSKT session's unsigned transaction. Nothing was written.", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
  }
  // A18-1: a wallet's signature is taken for this user's own plan, or for a foreign one whose every input the signer's
  // own node lists as unspent. What the node is asked about is the PSKT built from the plan here (the transaction the
  // signatures are verified against), never the session file's own payload
  await assertWalletRoutePlan(plan, exportedForPlan, options, "imported");
  const publicKey = walletPublicKeyOf(fromAddress);
  // R1-5: what is shown is derived from the transaction the signatures are verified against, not from the plan's header
  const derived = deriveWalletSignSummary({ networkId: String(plan.networkId), address: fromAddress, txJsonString: captured.json, txId: captured.id });
  const builtSummary = "summary" in derived ? derived.summary : undefined;
  const request: WalletSignRequest = {
    schema: WALLET_SIGN_REQUEST_SCHEMA,
    purpose: "payment",
    networkId: String(plan.networkId),
    address: fromAddress,
    publicKey,
    txJsonString: captured.json,
    txId: captured.id,
    signInputs: inputs.map((_, index) => ({ index, sighashType: 1 as const })),
    autoFinalized: true,
    planArtifactId: String(plan.contentHash ?? session.planId),
    ...(builtSummary ? { summary: builtSummary } : {})
  };
  const sighash = kaspaSighashInputsFromWasm(captured.object);
  const check = checkWalletSignedTransaction(request.txJsonString, extRaw, request.signInputs.map((i) => i.index));
  verifyWalletSignedTransaction({ request, returned: extRaw, sighash });
  const signedArtifact = await signTxPlanArtifact({
    target,
    planArtifact: plan,
    authorizers: Object.fromEntries(inputs.map((_, i) => [i, new StaticSignatureScriptAuthorizer(check.signatureScripts[i]!)])),
    config: loaded.config,
    allowMainnet: false
  });
  const sealedSigned: any = {
    ...signedArtifact,
    provenance: {
      ...((signedArtifact as any).provenance ?? {}),
      signingMethod: "external-pskt"
    }
  };
  delete sealedSigned.contentHash;
  delete sealedSigned.signedId;
  if (sealedSigned.lineage) sealedSigned.lineage = { ...sealedSigned.lineage, artifactId: "" };
  const hashVersion = sealedSigned.hashVersion ?? CURRENT_HASH_VERSION;
  const hash = calculateContentHash(sealedSigned, hashVersion);
  sealedSigned.signedId = `signed-${hash.slice(0, 16)}`;
  sealedSigned.contentHash = hash;
  if (sealedSigned.lineage) sealedSigned.lineage.artifactId = hash;
  await saveSession(sealedSigned, options.out, options.force);
  if (!options.json) {
    if (builtSummary) UI.logHuman("\n" + formatWalletSignSummary(builtSummary) + "\n");
    UI.success(`Externally signed transaction verified and saved to ${options.out}`);
  }
}

export async function runPsktSign(sessionPath: string, options: { account?: string, keystore?: string, keyStdin?: boolean, privateKeyFile?: string, externalSigned?: string, plan?: string, foreignPlan?: boolean, inputs?: string, network?: string, out: string, force: boolean, json: boolean }) {
  if (options.json) UI.setJsonMode(true);

  if (options.externalSigned) {
    if (options.account || options.keystore || options.keyStdin || options.privateKeyFile) {
      throw new HardkasCliError("INVALID_ARGUMENT", "--external-signed cannot be combined with local signing flags (--account, --keystore, --key-stdin, --private-key-file).", { exitCode: HardkasExitCode.USAGE_ERROR });
    }
    const session = await loadSession(sessionPath);
    try {
      await importExternalSignedPskt(session, options.externalSigned, options);
    } catch (e) {
      throw asCliError(e);
    }
    return;
  }

  let privateKey: string | undefined;

  if (options.privateKeyFile) {
    if (process.env.NODE_ENV !== "test") {
      UI.warning("--private-key-file is intended for TEST ONLY.");
    }
    // A1: the key file is read only after the signer's network and node have accepted the session (below)
  } else if (options.keyStdin) {
    // Read from stdin... not implemented for brevity
    throw new HardkasCliError("PSKT_NOT_IMPLEMENTED", "stdin not implemented in this prototype", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
  } else if (options.account) {
    throw new HardkasCliError("PSKT_NOT_IMPLEMENTED", "Wallet integration for signing not yet implemented", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
  } else if (options.keystore) {
    throw new HardkasCliError("PSKT_NOT_IMPLEMENTED", "Keystore integration for signing not yet implemented", { exitCode: HardkasExitCode.RUNTIME_FAILURE });
  } else {
    throw new HardkasCliError("INVALID_ARGUMENT", "You must provide a signing source (--external-signed, --account, --keystore, --key-stdin, or --private-key-file)", { exitCode: HardkasExitCode.USAGE_ERROR });
  }

  const { assertNoHardkasKeyOnMainnet } = await import("@hardkas/core");
  const session = await loadSession(sessionPath);
  // HK-13 / MA-04: no local-key PSKT signature on mainnet, first of all (MAINNET_SIGNING_DISABLED)
  try {
    assertNoHardkasKeyOnMainnet([session.networkId], "pskt sign");
  } catch (e) {
    throw asCliError(e);
  }
  // A1: the signer's own network (never the session's label) and its node; the session must be for that network and
  // the node must list every input to be signed as unspent, all before the key file is read. Resolved before the inputs
  // are read, so a mainnet signer network is refused first, whatever `--inputs` says (re-audit F4).
  const signer = await resolvePsktSigner(options.network);
  const participantId = options.account || "cli-user";
  const inputIndexes = psktInputsToSign(session as any, participantId, options.inputs);
  const { JsonWrpcKaspaClient } = await import("@hardkas/kaspa-rpc");
  const node = new JsonWrpcKaspaClient({ rpcUrl: signer.rpcUrl, expectedNetworkId: signer.networkId });
  const context = { networkId: signer.networkId, node };
  let keyMaterial: Uint8Array | undefined;
  let newSession;
  try {
    try {
      await pskt.assertSessionSignable(session, inputIndexes, context);
    } catch (e) {
      throw asCliError(e);
    }

    privateKey = (await fs.readFile(path.resolve(options.privateKeyFile!), "utf8")).trim();
    // TX-09: the adapters read `keyMaterial` (bytes) and refuse an empty `inputIndexes`; this used to pass `privateKey`
    // (a field no adapter reads) and `inputIndexes: []`, so `hardkas pskt sign` could never sign
    if (!privateKey || !/^[0-9a-fA-F]{64}$/.test(privateKey)) {
      throw new HardkasCliError("INVALID_ARGUMENT", "The private key file must hold one 32-byte key as 64 hex characters.", { exitCode: HardkasExitCode.USAGE_ERROR });
    }
    keyMaterial = Uint8Array.from(Buffer.from(privateKey, "hex"));
    privateKey = undefined;
    const request = { participantId, keyMaterial, inputIndexes };
    try {
      newSession = await pskt.signSession(session, request, context);
    } catch (e) {
      throw asCliError(e);
    }
  } finally {
    keyMaterial?.fill(0);
    privateKey = undefined;
    await node.close();
  }
  await saveSession(newSession, options.out, options.force);

  if (!options.json) {
    UI.success(`PSKT session signed and saved to ${options.out}`);
  }
}

export async function runPsktMerge(sessionA: string, sessionB: string, options: { out: string, force: boolean, json: boolean }) {
  if (options.json) UI.setJsonMode(true);

  const sA = await loadSession(sessionA);
  const sB = await loadSession(sessionB);

  const merged = await pskt.mergeSessions([sA, sB]);
  await saveSession(merged, options.out, options.force);

  if (!options.json) {
    UI.success(`PSKT sessions merged and saved to ${options.out}`);
  }
}

export async function runPsktFinalize(sessionPath: string, options: { out: string, force: boolean, json: boolean }) {
  if (options.json) UI.setJsonMode(true);

  const session = await loadSession(sessionPath);
  const finalized = await pskt.finalizeSession(session);

  await saveSession(finalized, options.out, options.force);

  if (!options.json) {
    UI.success(`PSKT session finalized and saved to ${options.out}`);
  }
}

export async function runPsktExtract(sessionPath: string, options: { out: string, force: boolean, json: boolean }) {
  if (options.json) UI.setJsonMode(true);

  const session = await loadSession(sessionPath);
  const tx = await pskt.extractSession(session);

  // tx is a KaspaRpcTransaction (or whatever format)
  // We need to atomic write it
  const outPath = path.resolve(options.out);
  if (!options.force) {
    try {
      await fs.access(outPath);
      throw new HardkasCliError("INVALID_ARGUMENT", `Output file already exists: ${options.out}. Use --force to overwrite.`, { exitCode: HardkasExitCode.USAGE_ERROR });
    } catch (e: any) {
      if (e.code !== "ENOENT" && !(e instanceof HardkasCliError)) throw e;
      if (e instanceof HardkasCliError) throw e;
    }
  }

  // An output inside the artifact store goes through the store's gate (ARTIFACT-MUTATION-1)
  const inStore = ArtifactStoreMutation.forPath(outPath);
  if (inStore && inStore.relPath) {
    try {
      await inStore.store.writeFile(inStore.relPath, JSON.stringify(tx, null, 2) + "\n", { mode: 0o600 });
    } catch (err: any) {
      throw new HardkasCliError("SAVE_FAILED", `Failed to save extracted transaction: ${err.message}`, { exitCode: HardkasExitCode.RUNTIME_FAILURE });
    }
    if (!options.json) {
      UI.success(`Transaction extracted to ${options.out}`);
    }
    return;
  }

  const tempPath = `${outPath}.tmp.${Date.now()}`;
  try {
    await fs.writeFile(tempPath, JSON.stringify(tx, null, 2) + "\n", { mode: 0o600, flag: "w" });
    await fs.rename(tempPath, outPath);
  } catch (err: any) {
    try { await fs.unlink(tempPath); } catch (_) {}
    throw new HardkasCliError("SAVE_FAILED", `Failed to save extracted transaction: ${err.message}`, { exitCode: HardkasExitCode.RUNTIME_FAILURE });
  }

  if (!options.json) {
    UI.success(`Transaction extracted to ${options.out}`);
  }
}
