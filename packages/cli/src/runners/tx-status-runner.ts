// Demo-cut step 2 · Wave 2(f) / T-A14b — the CLI surface of the Q4 model.
//
// `hardkas tx status <txId>` and `hardkas tx wait <txId>` PRESENT what the SDK
// derives from the workspace evidence (`sdk.tx.observe` adds ONE sealed
// `hardkas.txObservation.v1`; `sdk.tx.status` derives from the submission plus every
// verified observation, under the HardKAS product policy). Nothing here decides a
// state: there is no second state machine, only formatting of `DerivedTxStatus`.
// Q4 as ratified: SUBMITTED ≠ in the mempool; confirmations are blue-score depth;
// FINALIZED is final according to the observed virtual-chain finality rule at an
// observation point — never "irreversible".

import type { DerivedTxStatus } from "@hardkas/artifacts";

export const SYNTHETIC_TXID = /^synthetic-[0-9a-f]{64}$/;
export const NETWORK_TXID = /^[0-9a-f]{64}$/;

export function isTxIdentifier(value: string): boolean {
  return SYNTHETIC_TXID.test(value) || NETWORK_TXID.test(value);
}

type Sdk = any;

export interface TxStatusLook {
  /** An observation was taken and persisted for this call. */
  taken: boolean;
  artifactId?: string;
  path?: string;
  /** Why no observation was taken (simulator txId, `--no-observe`, or the observer's error). */
  reason?: string;
}

export interface TxStatusRunnerResult {
  txId: string;
  network: string;
  derived: DerivedTxStatus;
  look: TxStatusLook;
  /** R3-D: the `--address` lookup, when one was asked. */
  addressLookup?: TxStatusAddressLookup;
}

/**
 * R3-D · `tx status --address`: the history of an address the transaction pays or spends from, over a bounded window of
 * the node's selected chain. Found: the chain block before its acceptance is the look's cursor, so the acceptance is the
 * look's own chain answer, sealed like any other observation (an output spent since is no longer in the UTXO set, but
 * its acceptance is still in the chain). Not found: the window read, and the look goes on from --since or the stored
 * evidence as without it.
 */
export interface TxStatusAddressLookup {
  address: string;
  found: boolean;
  acceptingBlockHash?: string;
  /** The look's cursor it gave: the chain block before the acceptance. */
  cursor?: string;
  window?: { from: string; firstCoveredDaaScore: string; to?: string; toDaaScore?: string; chainBlocks: number; reachedTip: boolean; startsAtPruningPoint: boolean };
  /** The lookup could not be made (its code and message); the look went on without it. */
  error?: string;
}

/**
 * Opens the SDK on the network the evidence belongs to: an explicit `--network`,
 * else the network of the submission recorded for `txId`, else the workspace default.
 * The observer is always the node configured for that network (no ad-hoc URL: an
 * observation must be attributed to the observer that actually answered).
 */
export async function openSdkForTx(
  txId: string,
  workspaceRoot: string,
  network?: string,
  /**
   * INT9-A (I-3b): `tx wait` needs the current chain state, so its node must say it is synced (`tx status` does not).
   * MAINNET POLICY: `observe` — the caller will look at the node (`tx wait`, `tx status` without
   * `--no-observe`, a network txId): while MAINNET_CONNECTIONS_ENABLED is off, a mainnet network (the explicit one, any
   * spelling or alias; the workspace's own when none is given; the recorded submission's) is refused first,
   * MAINNET_CONNECTION_DISABLED, before any name is resolved and before the public-network gate — never UNKNOWN_NETWORK,
   * PUBLIC_NETWORK_BLOCKED or a timeout. The switch is on in this build: a mainnet look goes on, to the public-network
   * gate and the node configured for mainnet.
   */
  options: { requireSyncedNode?: boolean; observe?: boolean; allowInsecureTransport?: boolean } = {}
): Promise<{ sdk: Sdk; network: string }> {
  const observing = options.observe === true && NETWORK_TXID.test(txId);
  if (observing) {
    const { workspaceConfigForGuard, refuseMainnetConnection } = await import("../mainnet-guard.js");
    refuseMainnetConnection(await workspaceConfigForGuard(workspaceRoot), [network], "tx status / tx wait: the observation would read mainnet", true);
  }
  const { Hardkas } = await import("@hardkas/sdk");
  const sync = options.requireSyncedNode === true ? { requireSyncedNode: true } : {};
  const transport = options.allowInsecureTransport === true ? { allowInsecureTransport: true } : {};
  const probe: Sdk = await Hardkas.open({ cwd: workspaceRoot, ...sync, ...transport });
  let recorded: string | undefined;
  try {
    const submission: any = await probe.artifacts.read({ tx: txId });
    if (typeof submission?.networkId === "string") recorded = submission.networkId;
  } catch {
    recorded = undefined;
  }
  const target = network ?? recorded ?? String(probe.network);
  if (observing) {
    try {
      const { refuseMainnetConnection } = await import("../mainnet-guard.js");
      refuseMainnetConnection(probe.config?.config, [target], "tx status / tx wait: the observation would read mainnet");
    } catch (e) {
      await probe.close();
      throw e;
    }
  }
  if (target === String(probe.network)) return { sdk: probe, network: target };
  // RESOURCE-LIFECYCLE-1: the probe is not handed out, so it is released here; the caller owns the SDK returned.
  await probe.close();
  return { sdk: await Hardkas.open({ cwd: workspaceRoot, network: target, ...sync, ...transport }), network: target };
}

/** ONE look (unless disabled or synthetic), then the derived state from the stored evidence. */
export async function runTxStatus(input: {
  txId: string;
  observe?: boolean;
  network?: string;
  /** TN10-CONFIRMATION-FIX-1: the new look's virtual-chain cursor (a chain block preceding the acceptance). */
  since?: string;
  /** R3-D: locate the acceptance first through the history of this address (see TxStatusAddressLookup). */
  address?: string;
  /** R3-D: with `address` and no `since`, the history's window in chain blocks back from the sink (default 1000). */
  lookback?: number;
  workspaceRoot?: string;
  allowInsecureTransport?: boolean;
  sdk?: Sdk;
}): Promise<TxStatusRunnerResult> {
  const workspaceRoot = input.workspaceRoot ?? process.cwd();
  const opened = input.sdk
    ? { sdk: input.sdk, network: String(input.network ?? input.sdk.network) }
    : await openSdkForTx(input.txId, workspaceRoot, input.network, {
        observe: input.observe !== false,
        ...(input.allowInsecureTransport === true ? { allowInsecureTransport: true } : {})
      });
  const { sdk, network } = opened;
  // RESOURCE-LIFECYCLE-1: an SDK opened here is released here (RL-I1); an injected one is its caller's (RL-I2).
  try {
    return await lookAndDerive(input, sdk, network);
  } finally {
    if (!input.sdk) await sdk.close();
  }
}

/** R3-D: the `--address` lookup (bounded; a failure is reported, never a state, and never stops the look). */
async function addressLookupFor(sdk: Sdk, input: { txId: string; since?: string; address: string; lookback?: number }): Promise<TxStatusAddressLookup> {
  const { locateTransactionOnNode } = await import("@hardkas/sdk");
  try {
    const located = await locateTransactionOnNode(sdk, input.txId, input.address, {
      ...(input.since !== undefined ? { since: input.since } : {}),
      ...(input.lookback !== undefined ? { lookback: input.lookback } : {})
    });
    const w = located.coverage.window;
    return {
      address: input.address,
      found: located.found,
      ...(located.acceptance ? { acceptingBlockHash: located.acceptance.chainBlockHash, cursor: located.acceptance.previousChainBlockHash } : {}),
      window: {
        from: w.from.hash,
        firstCoveredDaaScore: w.firstCoveredDaaScore,
        ...(w.to ? { to: w.to.hash, toDaaScore: w.to.daaScore } : {}),
        chainBlocks: w.chainBlocks,
        reachedTip: w.reachedTip,
        startsAtPruningPoint: w.startsAtPruningPoint
      }
    };
  } catch (e: any) {
    // MAINNET / TRANSPORT / IDENTITY DECISIONS: never hide a refusal or wrong-network mismatch as a degraded lookup
    if (
      /^(MAINNET_(CONNECTION|SIGNING|BROADCAST)_DISABLED|INSECURE_TRANSPORT_FORBIDDEN|NODE_NETWORK_MISMATCH|NODE_NETWORK_UNKNOWN|NETWORK_ENDPOINT_REQUIRED|NETWORK_ENDPOINT_INVALID|PUBLIC_NETWORK_BLOCKED)$/.test(
        String(e?.code ?? "")
      )
    ) {
      throw e;
    }
    return { address: input.address, found: false, error: `${e?.code ? `[${e.code}] ` : ""}${e?.message ?? String(e)}` };
  }
}

async function lookAndDerive(
  input: { txId: string; observe?: boolean; since?: string; address?: string; lookback?: number },
  sdk: Sdk,
  network: string
): Promise<TxStatusRunnerResult> {
  let look: TxStatusLook;
  let addressLookup: TxStatusAddressLookup | undefined;
  if (SYNTHETIC_TXID.test(input.txId)) {
    look = { taken: false, reason: "a simulator txId: there is no network to observe; the state derives from the simulator receipt" };
  } else if (input.observe === false) {
    look = { taken: false, reason: "not requested (--no-observe): derived from the evidence already in this workspace" };
  } else {
    let since = input.since;
    if (input.address !== undefined) {
      addressLookup = await addressLookupFor(sdk, { txId: input.txId, address: input.address, ...(input.since !== undefined ? { since: input.since } : {}), ...(input.lookback !== undefined ? { lookback: input.lookback } : {}) });
      if (addressLookup.found && addressLookup.cursor) since = addressLookup.cursor;
    }
    try {
      const r = await sdk.tx.observe(input.txId, since !== undefined ? { since } : {});
      look = { taken: true, artifactId: r.observation.contentHash, ...(r.observationPath ? { path: r.observationPath } : {}) };
    } catch (e: any) {
      // MAINNET / TRANSPORT / IDENTITY DECISIONS (O4 / O8): never downgrade a wrong-network / insecure / disabled node into a skipped observation
      // Note: NETWORK_ENDPOINT_REQUIRED stays a degraded skipped look (INSUFFICIENT_EVIDENCE, exit 0) per D-TPC-1/2/4.
      if (
        /^(MAINNET_(CONNECTION|SIGNING|BROADCAST)_DISABLED|INSECURE_TRANSPORT_FORBIDDEN|NODE_NETWORK_MISMATCH|NODE_NETWORK_UNKNOWN|NETWORK_ENDPOINT_INVALID|PUBLIC_NETWORK_BLOCKED)$/.test(
          String(e?.code ?? "")
        )
      ) {
        throw e;
      }
      look = { taken: false, reason: `the configured observer could not be read: ${e?.code ? `[${e.code}] ` : ""}${e?.message ?? String(e)}` };
    }
  }
  const derived: DerivedTxStatus = await sdk.tx.status(input.txId);
  return { txId: input.txId, network, derived, look, ...(addressLookup ? { addressLookup } : {}) };
}

/** R3-D: the `Address Lookup` row of `tx status --address`. */
export function addressLookupRow(l: TxStatusAddressLookup | undefined): string | undefined {
  if (!l) return undefined;
  if (l.error) return `not made at ${l.address}: ${l.error}`;
  const w = l.window;
  const window = w
    ? `chain blocks after ${w.from} (DAA score ≥ ${w.firstCoveredDaaScore})${w.to ? ` up to DAA score ${w.toDaaScore}` : ""}, ${w.chainBlocks} chain block(s)${w.reachedTip ? ", to the tip" : ", not to the tip"}`
    : "no window";
  return l.found
    ? `found in the history of ${l.address} (${window}): accepted by ${l.acceptingBlockHash}; this look scanned from ${l.cursor}`
    : `not in the history of ${l.address} over ${window}: an acceptance outside that window is not covered`;
}

/** `STATE` plus its depth when the model defines one, e.g. `CONFIRMED (142 blue-score confirmations)`. */
export function stateHeadline(derived: DerivedTxStatus): string {
  const blue = derived.confirmations?.blue;
  switch (derived.status) {
    case "ACCEPTED":
      return `ACCEPTED (${blue ?? "?"} blue-score confirmations; CONFIRMED at ${derived.policy.minConfirmations})`;
    case "CONFIRMED":
      return `CONFIRMED (${blue ?? "?"} blue-score confirmations ≥ ${derived.policy.minConfirmations})`;
    case "FINALIZED":
      // R-5: a finality only one node saw is said to be that node's view, in the headline itself
      return `FINALIZED (${blue ?? "?"} blue-score confirmations; finality depth ${derived.finality?.depth ?? "?"}${
        derived.trust && !derived.trust.corroboratedFinality ? "; one node's view, not corroborated by another node" : ""
      })`;
    default:
      return derived.status;
  }
}

/** Human rows, in the order they are read. Values come from the derived state only. */
export function renderTxStatusRows(result: TxStatusRunnerResult): Record<string, string | undefined> {
  const d = result.derived;
  const p = d.policy;
  const observers = d.observers
    .map((o) => {
      const tags = [
        o.observerId,
        o.isSynced === false ? "unsynced" : o.isSynced === true ? "synced" : undefined,
        o.transport
      ].filter(Boolean);
      return `${o.description} (${tags.join(", ")})`;
    })
    .join("; ");
  const trustRow = d.trust
    ? [
        d.trust.scope === "multi-observer"
          ? `multi-observer (${d.trust.observerCount} independent node(s))`
          : "single-observer (not corroborated across independent nodes)",
        d.trust.unsyncedObservationsIgnored > 0
          ? `${d.trust.unsyncedObservationsIgnored} unsynced observation(s) ignored`
          : undefined,
        // `trust.transport` is optional: observations recorded before the transport was recorded carry none, and the
        // row then leaves it out instead of printing "transport: undefined" (seen on Testnet-10, 14-dic)
        d.trust.transport && d.trust.transport.length > 0 ? `transport: ${d.trust.transport.join(", ")}` : undefined
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;
  const evidence = [
    d.evidence.submissionArtifactId ? `submission ${d.evidence.submissionArtifactId}` : "no submission recorded in this workspace",
    `${d.evidence.observationArtifactIds.length} deciding observation(s)`,
    d.evidence.ignored.length > 0 ? `${d.evidence.ignored.length} ignored` : undefined
  ]
    .filter(Boolean)
    .join(" · ");
  const perObserver =
    d.perObserver.length > 1 || d.status === "CONFLICTING_OBSERVATIONS"
      ? d.perObserver
          .map((h) => `${h.observerId}: ${h.status}${h.acceptingBlockHash ? ` (${h.acceptingBlockHash})` : ""}`)
          .join("; ")
      : undefined;
  return {
    "Tx ID": result.txId,
    Network: result.network,
    State: stateHeadline(d),
    "Accepting Block": d.acceptingBlockHash,
    Finality:
      d.status === "FINALIZED" && d.finality
        ? `final according to the observed Kaspa virtual-chain finality rule at sink blue score ${d.finality.asObservedAt.sinkBlueScore} (observer ${d.finality.observerId}); not a claim of irreversibility`
        : undefined,
    Policy: `${p.policyId} v${p.policyVersion}: CONFIRMED at ≥ ${p.minConfirmations} blue-score confirmations (${p.origin === "hardkas-product-default" ? "a HardKAS product default, not a Kaspa parameter" : "set by the caller"})`,
    "Observed Through": observers || undefined,
    Trust: trustRow,
    "Per Observer": perObserver,
    Evidence: evidence,
    "This Look": result.look.taken ? `new observation ${result.look.artifactId}` : `no new observation: ${result.look.reason}`,
    "Address Lookup": addressLookupRow(result.addressLookup),
    Why: d.reasons.join(" · ")
  };
}

export function txStatusJson(result: TxStatusRunnerResult): Record<string, unknown> {
  return {
    ok: true,
    command: "tx status",
    mode: "cli",
    txId: result.txId,
    network: result.network,
    state: result.derived.status,
    ...(result.derived.confirmations ? { confirmations: result.derived.confirmations } : {}),
    isFinal: result.derived.isFinal,
    // R-5: next to isFinal, so a script reading it sees whether the finality is one node's view (`derived.trust` holds
    // the same, deeper in the object)
    ...(result.derived.trust
      ? {
          trust: {
            scope: result.derived.trust.scope,
            observerCount: result.derived.trust.observerCount,
            corroboratedFinality: result.derived.trust.corroboratedFinality
          }
        }
      : {}),
    look: result.look,
    ...(result.addressLookup ? { addressLookup: result.addressLookup } : {}),
    derived: result.derived
  };
}
