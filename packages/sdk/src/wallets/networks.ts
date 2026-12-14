/*
 * R3-C · the networks a browser wallet names, read as HardKAS network ids. BROWSER-SAFE: no Node import.
 *
 * A wallet says its network in its own words — `getNetwork()`: KasWare "kaspa_testnet_10" (and "kaspa_mainnet", …),
 * Kaspire and Kastle "testnet-10" (read from the real extensions on 21-nov-2026); without it, Kastle the id it was
 * connected with and Kaspire nothing but its address prefix. Anything HardKAS cannot read as one Kaspa L1 network is
 * refused (WALLET_NETWORK_UNKNOWN): a KasWare on the IGRA L2 has a Kaspa-looking address that does not say so, and a guess
 * would sign for another chain.
 */

export type WalletNetworkFamily = "mainnet" | "testnet" | "simnet" | "devnet";

/** A HardKAS network id ("mainnet", "testnet-10", "simnet", "devnet") from a wallet's or a workspace's network name; undefined if none. */
export function walletNetworkIdOf(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase().replace(/^kaspa[_-]?/, "").replace(/_/g, "-");
  if (s === "mainnet") return "mainnet";
  if (s === "simnet") return "simnet";
  if (s === "devnet") return "devnet";
  const t = /^testnet-?(\d+)$/.exec(s);
  return t ? `testnet-${Number(t[1])}` : undefined;
}

/** Fail closed: any network name that reads as mainnet, merely mentions it, or is the bare "kaspa" (core's spelling of mainnet), is mainnet. */
export function isMainnetName(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  return walletNetworkIdOf(raw) === "mainnet" || /mainnet/i.test(raw) || /^\s*kaspa\s*$/i.test(raw);
}

/** The network family an address prefix settles ("kaspa:" is mainnet, "kaspatest:" a testnet whose number it does not say). */
export function addressNetworkFamily(address: unknown): WalletNetworkFamily | undefined {
  if (typeof address !== "string") return undefined;
  const prefix = address.split(":")[0]?.toLowerCase();
  if (prefix === "kaspa") return "mainnet";
  if (prefix === "kaspatest") return "testnet";
  if (prefix === "kaspasim") return "simnet";
  if (prefix === "kaspadev") return "devnet";
  return undefined;
}

/** The family of a HardKAS network id. */
export function networkFamilyOf(networkId: string): WalletNetworkFamily | undefined {
  const id = walletNetworkIdOf(networkId);
  if (id === undefined) return undefined;
  return id.startsWith("testnet-") ? "testnet" : (id as WalletNetworkFamily);
}

/**
 * Phase 2: whether external browser wallets may connect and sign on mainnet. This is a COPY of @hardkas/core's
 * MAINNET_WALLET_SIGNING_ENABLED (`packages/core/src/mainnet-policy.ts`), not a second decision: this file runs in a
 * page and may import only its sibling browser modules, so it cannot import that one. Change both together;
 * packages/sdk/test/phase2-external-wallet-mainnet.test.ts fails when they differ. Off in this release (mainnet is
 * read-only); the internal validation profile (vitest.mainnet-sends.config.ts) loads it as `true` in a test run only.
 */
export const MAINNET_WALLET_SIGNING_ENABLED = false as const;

/**
 * Whether this process is under the read-only rule of `hardkas run` and `hardkas task` (P3b, confirmed by the owner on
 * 2026-12-07): no wallet is asked to sign a mainnet transaction there. A COPY of @hardkas/core's isMainnetRunReadOnly,
 * for the reason above: the same mark (a registered symbol on the global object) or the same variable. In a page neither
 * exists, and it is false. packages/sdk/test/task-mainnet-read-only-rule.sdk.test.ts fails when the two differ. As in
 * core, the symbol and the function that reads the mark are taken once, when this module loads: code that replaces
 * `Symbol.for` or `Object.getOwnPropertyDescriptor` later does not change what this reads.
 */
export const MAINNET_RUN_READ_ONLY_MARK_KEY_COPY = "@hardkas/core:mainnet-run-read-only" as const;
export const MAINNET_RUN_READ_ONLY_ENV_COPY = "HARDKAS_RUN_MAINNET_READ_ONLY" as const;
const MAINNET_RUN_READ_ONLY_MARK_COPY: symbol = Symbol.for(MAINNET_RUN_READ_ONLY_MARK_KEY_COPY);
const ownDescriptorOf = Object.getOwnPropertyDescriptor;
export function isMainnetRunReadOnlyHere(): boolean {
  const mark = ownDescriptorOf(globalThis, MAINNET_RUN_READ_ONLY_MARK_COPY);
  if (mark !== undefined && "value" in mark && mark.value === true) return true;
  try {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    return env?.[MAINNET_RUN_READ_ONLY_ENV_COPY] === "1";
  } catch {
    return false;
  }
}
