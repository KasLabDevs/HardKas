import { HardkasError } from "./errors.js";

/*
 * MAINNET TWO-PHASE POLICY (Phase 1 -> Phase 2 rollout, Approach B).
 *
 * MAINNET IS READ-ONLY IN THIS RELEASE (1.0.2, the owner's decision of 2026-12-13): Phase 1 is on, Phase 2 is off.
 * HardKAS reads mainnet; it asks no wallet to sign for it and broadcasts nothing to it.
 *
 *  - Phase 1 (on): MAINNET_CONNECTIONS_ENABLED — read-only mainnet inspection over TLS-protected endpoints (`wss://`
 *    for non-loopback; or explicit `allowInsecureTransport` recorded as plaintext), with explicit user-declared
 *    endpoints (`NETWORK_ENDPOINT_REQUIRED` otherwise) and sync/single-observer awareness.
 *  - Phase 2 (off): MAINNET_WALLET_SIGNING_ENABLED and MAINNET_BROADCAST_ENABLED — mainnet sends strictly through
 *    external wallets (KasWare / Kastle / Kaspire / external PSKT). Off, every mainnet signature request and send is
 *    refused before anything is asked or contacted (MAINNET_SIGNING_DISABLED, MAINNET_BROADCAST_DISABLED; the door's
 *    identity check refuses a send too, @hardkas/kaspa-rpc `broadcast-identity.ts`). The code behind them is kept: a
 *    mainnet transaction would go out only through ONE route (MAINNET-ONE-DOOR-1): `sdk.tx.send` in its terminal mode
 *    (`hardkas tx send`, the dev server), which checks the plan, its authorship, the inputs at the node and their keys,
 *    then asks the person at the computer's console for that exact transaction, then submits it on its own connection.
 *    HardKAS's RPC clients never submit to mainnet (`sdk.rpc`, a `hardkas run` script's client, the exported clients).
 *
 *    No flag, option, environment variable or configuration turns Phase 2 on. The code behind it is tested in the
 *    repository's internal validation profile only (`node scripts/mainnet-sends-validation.mjs`): it loads this file
 *    and the browser copy in `packages/sdk/src/wallets/networks.ts` with both switches `true` (vitest.mainnet-sends.config.ts),
 *    and runs the suites that need them against loopback stand-in nodes; it packs nothing, and the release tarballs are
 *    checked to refuse a mainnet signature and send (scripts/check-packaging-smoke.mjs). Change the browser copy
 *    together with this one: packages/sdk/test/phase2-external-wallet-mainnet.test.ts fails when the two differ.
 *  - PERMANENT OWNER BANS (never lifted in Phase 1 OR Phase 2):
 *      - MAINNET_OWN_KEY_SIGNING_ENABLED = false → `assertNoHardkasKeyOnMainnet`: HardKAS never creates, imports,
 *        unlocks, or signs mainnet transactions with its own locally managed private keys or keystores.
 *      - MAINNET_NODE_MANAGEMENT_ENABLED = false → `assertMainnetNodeManagementDisabled`: HardKAS never spawns local
 *        mainnet kaspad nodes (`node-runner` native or Docker).
 *      - `assertUnplannedSendNotOnMainnet`: MAINNET_UNPLANNED_SEND_REFUSED
 *      - `assertMainnetInteractiveConfirmation`: MAINNET_CONFIRMATION_REQUIRED (`--yes` / non-TTY forbidden on mainnet)
 *      - `assertMainnetNoPlaintext`: PLAINTEXT_MAINNET_FORBIDDEN (`--unsafe-plaintext` forbidden on mainnet)
 */

/** Phase 1: whether HardKAS connects to mainnet for read-only RPC inspection. */
export const MAINNET_CONNECTIONS_ENABLED = true as const;

/**
 * Phase 2: whether external wallets (KasWare/Kastle/Kaspire/external PSKT) may sign mainnet transactions. Off in this
 * release. Copied, not imported, by the browser half of the SDK (`packages/sdk/src/wallets/networks.ts`): change both
 * together.
 */
export const MAINNET_WALLET_SIGNING_ENABLED = false as const;

/**
 * Phase 2: whether HardKAS broadcasts externally signed, plan-verified mainnet transactions. Off in this release. `true`
 * would be necessary, never sufficient: a mainnet transaction goes out only through `sdk.tx.send`'s door, after its
 * checks and the person's confirmation at the console for that exact transaction (MAINNET-ONE-DOOR-1).
 */
export const MAINNET_BROADCAST_ENABLED = false as const;

/**
 * Aggregate (compatibility alias): mainnet transactions are possible only when BOTH Phase 2 switches are on. Derived
 * from them, so it cannot say "enabled" while one of the two is off. It never covers HardKAS's own keys
 * (MAINNET_OWN_KEY_SIGNING_ENABLED, permanently `false`).
 */
export const MAINNET_TRANSACTIONS_ENABLED = MAINNET_WALLET_SIGNING_ENABLED && MAINNET_BROADCAST_ENABLED;

/**
 * What a person is told about sending on mainnet, in the refusals and notices that can be reached whichever way the
 * switches stand (a feature kept off mainnet, a HardKAS key, `hardkas run` / `task` on mainnet, a direct submit): the one
 * route while Phase 2 is on; that there is none while mainnet is read-only, as in this release. A text that names the
 * route while it is off would tell the person something false.
 */
export function mainnetSendRouteText(): string {
  return MAINNET_TRANSACTIONS_ENABLED
    ? "A mainnet transaction is signed in the person's wallet and sent with `hardkas tx send <signed.json>`, from a terminal."
    : "This HardKAS release reads mainnet only: on mainnet it signs nothing, asks no wallet to sign and sends nothing, on any route.";
}

/**
 * PERMANENT POLICY (never enabled): HardKAS never generates, imports, unlocks, or signs on mainnet using locally
 * managed private keys or keystores.
 */
export const MAINNET_OWN_KEY_SIGNING_ENABLED = false as const;

/** PERMANENT POLICY (never enabled): HardKAS never starts or manages a local mainnet kaspad node. */
export const MAINNET_NODE_MANAGEMENT_ENABLED = false as const;

/** The Kaspa network types (rusty-kaspa `NetworkType`). */
export type KaspaNetworkType = "mainnet" | "testnet" | "devnet" | "simnet";

/**
 * MAINNET-PERIMETER-1 (B2): the network TYPE an id names, the way rusty-kaspa parses a NetworkId — `<type>[-<suffix>]`
 * (consensus/core/src/network.rs), so `mainnet-1` is mainnet — plus HardKAS's `kaspa` / `kaspa-` spellings, any case,
 * trimmed. `undefined` for any other name (a config alias such as "prod", "simulated"): such a name never decides by
 * itself; the network a config entry declares does (see `declaredNetworkIdOf`).
 */
export function networkTypeOf(networkId: unknown): KaspaNetworkType | undefined {
  if (typeof networkId !== "string") return undefined;
  let n = networkId.trim().toLowerCase();
  if (n === "kaspa") return "mainnet";
  if (n.startsWith("kaspa-")) n = n.slice("kaspa-".length);
  const m = /^(mainnet|testnet|devnet|simnet)(?:-\d+)?$/.exec(n);
  return m ? (m[1] as KaspaNetworkType) : undefined;
}

/** A network id of the mainnet type (`mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet[-<n>]`, any case). */
export function isMainnetNetworkId(networkId: unknown): boolean {
  return networkTypeOf(networkId) === "mainnet";
}

/**
 * WALLET-HD-0 · HardKAS's own spellings of its local simulated world, besides the rusty-kaspa simnet type itself
 * (`simnet`, `simnet-<n>`, `kaspa-simnet`): the simulator's `simulated` and the Docker localnet's `local-docker-simnet`.
 */
export const SIMNET_NETWORK_ALIASES: ReadonlySet<string> = new Set(["simulated", "local-docker-simnet"]);

/**
 * WALLET-HD-0 · whether a network NAME means the local simnet — the only network a synthetic (predictable-key) HardKAS
 * identity may exist on. Decided by the name alone, never by an address prefix: `kaspasim` (a prefix), a misspelling,
 * an empty string or any unknown name is NOT simnet (fail closed).
 */
export function isSimnetNetworkId(networkId: unknown): boolean {
  if (typeof networkId !== "string") return false;
  const n = networkId.trim().toLowerCase();
  return n !== "" && (networkTypeOf(n) === "simnet" || SIMNET_NETWORK_ALIASES.has(n));
}

/**
 * MAINNET-PERIMETER-1 (B2): the network a config entry DECLARES (`networks[name].network`), else the name itself. A
 * config may name an entry anything ("prod"); the guard decides from what the entry says it is, not from its name.
 */
export function declaredNetworkIdOf(config: unknown, name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const declared = (config as { networks?: Record<string, { network?: unknown } | undefined> } | undefined)?.networks?.[name]?.network;
  return typeof declared === "string" && declared.trim() !== "" ? declared : name;
}

export type MainnetTransactionOperation = "sign" | "broadcast";

/**
 * Refuses a sign or a broadcast when ANY of the network identities involved (the artifact's, the instance's, the node's
 * when known) is mainnet — never only the one a caller declares — before anything is signed, sent or recorded:
 *  - while the operation's switch is off (MAINNET_WALLET_SIGNING_ENABLED for "sign", MAINNET_BROADCAST_ENABLED for
 *    "broadcast"): `MAINNET_SIGNING_DISABLED` or `MAINNET_BROADCAST_DISABLED`. Both switches are off in this release;
 *  - then, in a process under the read-only rule of `hardkas run` and `hardkas task` (isMainnetRunReadOnly):
 *    `MAINNET_RUN_READ_ONLY`. Every HardKAS route that signs a mainnet transaction, asks a wallet to, or broadcasts one
 *    checks here (P3b, confirmed by the owner on 2026-12-07: that code reads mainnet only).
 */
export function assertMainnetTransactionsDisabled(
  operation: MainnetTransactionOperation,
  networkIds: ReadonlyArray<unknown>,
  context?: string
): void {
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  const sign = operation === "sign";
  const enabled = sign ? MAINNET_WALLET_SIGNING_ENABLED : MAINNET_BROADCAST_ENABLED;
  if (!enabled) {
    throw new HardkasError(
      sign ? "MAINNET_SIGNING_DISABLED" : "MAINNET_BROADCAST_DISABLED",
      `Mainnet ${sign ? "signing" : "broadcast"} is disabled in HardKAS${context ? ` (${context})` : ""}: ` +
        `allowPublic, an external signer or a direct call do not enable it. Use simnet or testnet for real transactions. ` +
        `Nothing was ${sign ? "signed" : "sent"} or recorded.`,
      { metadata: { operation, networks: [...new Set(seen)] } }
    );
  }
  if (isMainnetRunReadOnly()) throw mainnetRunReadOnlyError(operation, context, seen);
}

/**
 * Unconditional mainnet block for non-payment / experimental subsystems (SilverScript covenants, KCC-20 tokens,
 * Escrow contracts, ZK / Toccata R0 scripts & spends) excluded from Phase 1/2 Option B mainnet rollout.
 */
export function assertMainnetFeatureDisabled(
  operation: "connect" | "sign" | "broadcast",
  networkIds: ReadonlyArray<unknown>,
  context?: string
): void {
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  if (operation === "connect") {
    throw mainnetConnectionDisabledError(context, {
      operation,
      policy: "non-payment-feature-disabled",
      networks: [...new Set(seen)]
    });
  }
  const sign = operation === "sign";
  throw new HardkasError(
    sign ? "MAINNET_SIGNING_DISABLED" : "MAINNET_BROADCAST_DISABLED",
    `Mainnet ${sign ? "signing" : "broadcast"} is disabled in HardKAS${context ? ` (${context})` : ""}: ` +
      (MAINNET_TRANSACTIONS_ENABLED
        ? "only standard L1 payments via external wallets are enabled on mainnet. "
        : "this release reads mainnet only; it signs and sends nothing there. ") +
      `Nothing was ${sign ? "signed" : "sent"} or recorded.`,
    { metadata: { operation, policy: "non-payment-feature-disabled", networks: [...new Set(seen)] } }
  );
}

/**
 * PERMANENT MAINNET BAN (MA-04, never lifted, also with external-wallet signing on in Phase 2):
 * HardKAS never creates, imports, unlocks, or signs on mainnet using locally managed private keys or keystores.
 * Throws `MAINNET_SIGNING_DISABLED` before any key material is created, read, unlocked, or used.
 */
export function assertNoHardkasKeyOnMainnet(networkIds: ReadonlyArray<unknown>, context?: string): void {
  if (MAINNET_OWN_KEY_SIGNING_ENABLED) return;
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  throw new HardkasError(
    "MAINNET_SIGNING_DISABLED",
    `HardKAS never generates, imports, unlocks, or signs on mainnet with locally managed keys${context ? ` (${context})` : ""}: ` +
      (MAINNET_TRANSACTIONS_ENABLED
        ? "only external wallets/signers may sign mainnet transactions. "
        : "this release reads mainnet only, so no signer is asked to sign for it either. ") +
      "Nothing was signed or written.",
    { metadata: { operation: "sign", policy: "permanent-no-own-key", networks: [...new Set(seen)] } }
  );
}

/**
 * PERMANENT NODE-MANAGEMENT BAN (MB-01): HardKAS never starts or manages a local mainnet kaspad node,
 * even when read-only RPC connections to remote mainnet nodes are enabled in Phase 1.
 */
export function assertMainnetNodeManagementDisabled(networkIds: ReadonlyArray<unknown>, context?: string): void {
  if (MAINNET_NODE_MANAGEMENT_ENABLED) return;
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  throw mainnetConnectionDisabledError(context, { policy: "permanent-no-mainnet-node", networks: [...new Set(seen)] });
}

/** The typed code of the permanent refusal of an unplanned send on mainnet (see `assertUnplannedSendNotOnMainnet`). */
export const MAINNET_UNPLANNED_SEND_REFUSED = "MAINNET_UNPLANNED_SEND_REFUSED" as const;

/**
 * Owner rule (2026-11-11), permanent: NOT tied to MAINNET_TRANSACTIONS_ENABLED, so the switches being on (the internal
 * validation profile) does not lift it. A mainnet broadcast goes out only with the plan that authorized it, so that HardKAS can check the signed
 * transaction against that plan (SIGNED_PLAN_MISMATCH) and check its fee limit. The unplanned-send escape
 * (`allowUnplannedSignedTransaction`, CLI `--allow-unplanned`) is for simnet, devnet and testnets only. Throws when ANY
 * of the network identities involved is of the mainnet type. While MAINNET_BROADCAST_ENABLED is off, that switch's
 * refusal (MAINNET_BROADCAST_DISABLED) comes first.
 */
export function assertUnplannedSendNotOnMainnet(networkIds: ReadonlyArray<unknown>, context?: string): void {
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  throw new HardkasError(
    MAINNET_UNPLANNED_SEND_REFUSED,
    `An unplanned send is never allowed on mainnet${context ? ` (${context})` : ""}: a mainnet transaction goes out only ` +
      `with the plan that authorized it, so that HardKAS can check the signed transaction against it and check its fee limit. ` +
      `allowUnplannedSignedTransaction (CLI --allow-unplanned) applies to simnet, devnet and testnets only. Nothing was sent or recorded.`,
    { metadata: { networks: [...new Set(seen)] } }
  );
}

/** The typed code of every mainnet connection refusal (core, config, RPC transport, toolkit, CLI, SDK). */
export const MAINNET_CONNECTION_DISABLED = "MAINNET_CONNECTION_DISABLED" as const;

/**
 * The one text of a mainnet connection refusal. `context` names the operation or endpoint; `contacted` says whether
 * the refusal came after the node's single identity answer (an endpoint declared as another network) or before any
 * connection at all.
 */
export function mainnetConnectionDisabledMessage(context?: string, contacted: "nothing" | "identity-only" = "nothing"): string {
  const where = context ? ` (${context})` : "";
  return (
    (MAINNET_CONNECTIONS_ENABLED
      ? // connections are on: what still reaches this text is a refusal that no switch lifts (the features kept off
        // mainnet, L2, running a mainnet node), so it must not say that mainnet reads are off
        `MAINNET_CONNECTION_DISABLED: HardKAS does not reach mainnet for this${where}. On mainnet it reads` +
        (MAINNET_TRANSACTIONS_ENABLED ? ", and sends standard payments that an external wallet signed" : " only (this release signs and sends nothing there)") +
        `; SilverScript, covenants, KCC-20, escrow, ZK, L2 and running a ` +
        `mainnet node stay off. No flag, option, environment variable or configuration enables them ` +
        `(allowPublic, experimental, allowMainnet, HARDKAS_*). Use simnet, devnet or a testnet for them. `
      : `MAINNET_CONNECTION_DISABLED: mainnet connections are disabled in HardKAS${where}, reads ` +
        `included, even to an endpoint you declare. No flag, option, environment variable or configuration enables them ` +
        `(allowPublic, experimental, allowMainnet, HARDKAS_*). Use simnet, devnet or a testnet; mainnet records are verified ` +
        `offline only. `) +
    (contacted === "identity-only"
      ? `The node answered only its identity (getServerInfo); the connection was closed and nothing else was asked. Nothing was sent.`
      : `Nothing was contacted or sent.`)
  );
}

export function mainnetConnectionDisabledError(
  context?: string,
  metadata: Record<string, unknown> = {},
  contacted: "nothing" | "identity-only" = "nothing"
): HardkasError {
  return new HardkasError(MAINNET_CONNECTION_DISABLED, mainnetConnectionDisabledMessage(context, contacted), {
    metadata: { ...metadata, contacted }
  });
}

/** Whether an error is a mainnet connection refusal (any layer: a HardkasError or the RPC transport's typed error). */
export function isMainnetConnectionDisabledError(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === MAINNET_CONNECTION_DISABLED;
}

/**
 * MAINNET POLICY · while MAINNET_CONNECTIONS_ENABLED is off, refuses, before any connection, an operation when ANY of
 * the network identities involved (the name asked for, the network its config entry declares, the artifact's, the
 * instance's) is of the mainnet type — `mainnet`, `mainnet-<n>`, `kaspa`, `kaspa-mainnet[-<n>]`, any case. Throws
 * MAINNET_CONNECTION_DISABLED; nothing in the environment or the configuration can make it return on mainnet then. The
 * switch is on in this release (mainnet reads), so it returns at once.
 */
export function assertMainnetConnectionsDisabled(networkIds: ReadonlyArray<unknown>, context?: string): void {
  if (MAINNET_CONNECTIONS_ENABLED) return;
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  throw mainnetConnectionDisabledError(context, { networks: [...new Set(seen)] });
}

/** Permanent guard: mainnet transactions must never accept `--yes` or non-interactive execution. */
export const MAINNET_CONFIRMATION_REQUIRED = "MAINNET_CONFIRMATION_REQUIRED" as const;

/**
 * MAINNET-ONE-DOOR-1 (decision 3, and P3b confirmed by the owner on 2026-12-07) · the read-only rule of the code
 * `hardkas run` and `hardkas task` run: in a process under it, HardKAS signs no mainnet transaction, asks no wallet to,
 * and broadcasts none (MAINNET_RUN_READ_ONLY, from assertMainnetTransactionsDisabled and sdk.tx.send); reading mainnet
 * goes on, and so does every other network. This variable carries the rule to the processes started with the
 * environment: `hardkas run` sets it for the script's process, `hardkas task` for its own (enterMainnetRunReadOnly). It
 * only adds refusals: removing it reaches the question at the console like any other send, never a send without it.
 * No boundary: the code runs as the user.
 */
export const MAINNET_RUN_READ_ONLY_ENV = "HARDKAS_RUN_MAINNET_READ_ONLY" as const;

/** The typed code of the read-only rule's refusal (no mainnet sign, wallet request or broadcast; nothing done). */
export const MAINNET_RUN_READ_ONLY = "MAINNET_RUN_READ_ONLY" as const;

/**
 * The process's mark of the read-only rule: a property of the global object, under a registered symbol (so every copy of
 * this package a process loads sees it), that once set cannot be removed or changed (not writable, not configurable).
 * `hardkas task` sets it (enterMainnetRunReadOnly) before the task runs; the wrapper `hardkas run` writes for a script
 * sets the same property, with no import, before the script is imported. Exported for that wrapper and the tests.
 */
export const MAINNET_RUN_READ_ONLY_MARK_KEY = "@hardkas/core:mainnet-run-read-only" as const;
const MAINNET_RUN_READ_ONLY_MARK: symbol = Symbol.for(MAINNET_RUN_READ_ONLY_MARK_KEY);
// what the mark is set and read with, as they were when this module loaded (code that replaces them later does not
// change what the rule does; code that runs before this module loads is the process's own, as everything is: 17.8)
const defineGlobalProperty = Object.defineProperty;
const ownDescriptorOf = Object.getOwnPropertyDescriptor;

/**
 * The environment of this process where there is one (Node), read from the global object: this module is reachable from
 * the SDK's portable mobile entry, which names no Node global (packages/sdk/test/mobile-portable.test.ts). The same
 * object the bare `process` global names; undefined in a page or a mobile runtime.
 */
function processEnvironment(): Record<string, string | undefined> | undefined {
  try {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    return env !== null && typeof env === "object" ? env : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Puts this process under the read-only rule until it ends. There is no way back:
 *  - the mark is set on the global object, so neither code the rule outlives (a timer, a promise or a handler left
 *    behind) nor code that changes or replaces `process.env` afterwards lifts it;
 *  - the variable (MAINNET_RUN_READ_ONLY_ENV) is set, so processes and worker threads started with this environment
 *    are under the rule too. One started with another environment is not (17.8).
 * A mark already there that is not the rule's (a value other than `true`, a getter, writable) refuses: the code that
 * asked for the rule does not run (MAINNET_RUN_READ_ONLY_TAMPERED). So does a process whose `process` global has no
 * environment: the variable could not reach the processes it starts.
 */
export function enterMainnetRunReadOnly(): void {
  const env = processEnvironment();
  if (env === undefined) {
    // only `hardkas task` calls this, in Node: a process without an environment had its `process` global removed or replaced
    throw new HardkasError(
      "MAINNET_RUN_READ_ONLY_TAMPERED",
      "Refusing to run: this process has no environment to carry the mainnet read-only rule to the processes it starts " +
        "(its `process` global is missing or was replaced). Nothing was run.",
      { metadata: { mark: MAINNET_RUN_READ_ONLY_MARK_KEY } }
    );
  }
  env[MAINNET_RUN_READ_ONLY_ENV] = "1";
  const existing = ownDescriptorOf(globalThis, MAINNET_RUN_READ_ONLY_MARK);
  if (existing === undefined || existing.configurable === true) {
    defineGlobalProperty(globalThis, MAINNET_RUN_READ_ONLY_MARK, { value: true, enumerable: false, writable: false, configurable: false });
  } else if (!("value" in existing) || existing.value !== true || existing.writable !== false) {
    throw new HardkasError(
      "MAINNET_RUN_READ_ONLY_TAMPERED",
      "Refusing to run: the mark of the mainnet read-only rule was already set in this process by something other than HardKAS, " +
        "and it does not say read-only. Nothing was run.",
      { metadata: { mark: MAINNET_RUN_READ_ONLY_MARK_KEY } }
    );
  }
}

/** Whether this process is under the read-only rule: its mark (enterMainnetRunReadOnly, `hardkas run`'s wrapper) or the variable. */
export function isMainnetRunReadOnly(): boolean {
  const mark = ownDescriptorOf(globalThis, MAINNET_RUN_READ_ONLY_MARK);
  if (mark !== undefined && "value" in mark && mark.value === true) return true;
  return processEnvironment()?.[MAINNET_RUN_READ_ONLY_ENV] === "1";
}

/** MAINNET_RUN_READ_ONLY for a sign (a signature or a wallet request) or a broadcast: nothing signed, asked or sent. */
export function mainnetRunReadOnlyError(operation: MainnetTransactionOperation, context: string | undefined, networks: ReadonlyArray<string>): HardkasError {
  const sign = operation === "sign";
  return new HardkasError(
    MAINNET_RUN_READ_ONLY,
    `Refusing to ${sign ? "sign" : "broadcast"} on mainnet${context ? ` (${context})` : ""}: this process runs code \`hardkas run\` or ` +
      "`hardkas task` started, which reads mainnet only (or its environment sets HARDKAS_RUN_MAINNET_READ_ONLY=1). " +
      `${mainnetSendRouteText()} ` +
      `Nothing was ${sign ? "signed, asked of a wallet" : "sent"} or recorded.`,
    { metadata: { operation, networks: [...new Set(networks)], reason: "run_read_only" } }
  );
}

/**
 * Permanent mainnet safety rule (not tied to MAINNET_TRANSACTIONS_ENABLED): with mainnet transactions enabled (the
 * internal validation profile; off in this release), non-interactive execution (`--yes` or non-TTY stdin) is still refused on mainnet so AI agents or
 * unattended scripts cannot sign or broadcast real funds without explicit human confirmation.
 * Call after `assertMainnetTransactionsDisabled` so that guard's refusal stays first while its switch is off.
 */
export function assertMainnetInteractiveConfirmation(
  networkIds: ReadonlyArray<unknown>,
  opts: { yes?: boolean; isTTY?: boolean },
  context?: string
): void {
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  if (opts.yes === true) {
    throw new HardkasError(
      MAINNET_CONFIRMATION_REQUIRED,
      `Non-interactive confirmation (--yes) is forbidden on mainnet${context ? ` (${context})` : ""}: ` +
        `mainnet transactions require explicit interactive human confirmation.`,
      { metadata: { networks: [...new Set(seen)], reason: "yes_flag" } }
    );
  }
  if (opts.isTTY === false) {
    throw new HardkasError(
      MAINNET_CONFIRMATION_REQUIRED,
      `Non-interactive stdin (no TTY) is forbidden on mainnet${context ? ` (${context})` : ""}: ` +
        `mainnet transactions require an interactive terminal confirmation.`,
      { metadata: { networks: [...new Set(seen)], reason: "non_tty" } }
    );
  }
}

/** Permanent guard: plaintext private keys are never allowed on mainnet. */
export const PLAINTEXT_MAINNET_FORBIDDEN = "PLAINTEXT_MAINNET_FORBIDDEN" as const;

/**
 * Permanent mainnet safety rule (not tied to MAINNET_TRANSACTIONS_ENABLED): `--unsafe-plaintext` is never permitted
 * for mainnet accounts. Call after `assertMainnetTransactionsDisabled`, whose refusal then comes first while its switch
 * is off.
 */
export function assertMainnetNoPlaintext(
  networkIds: ReadonlyArray<unknown>,
  unsafePlaintext: boolean,
  context?: string
): void {
  if (!unsafePlaintext) return;
  const seen = networkIds.filter((n): n is string => typeof n === "string" && n.trim() !== "");
  if (!seen.some(isMainnetNetworkId)) return;
  throw new HardkasError(
    PLAINTEXT_MAINNET_FORBIDDEN,
    `Plaintext keys (--unsafe-plaintext) are forbidden on mainnet${context ? ` (${context})` : ""}.`,
    { metadata: { networks: [...new Set(seen)] } }
  );
}
