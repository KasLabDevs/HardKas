import fs from "node:fs";
import path from "node:path";
import { HardkasError, HardkasSchemas, decodeKaspaAddress, loadManagedKaspaWasmSync, stripBom } from "@hardkas/core";
import { createDeterministicAccounts } from "@hardkas/localnet";
import { HD_WALLETS_DIR, HdWatchKeyring, parseHdWalletKeystore } from "@hardkas/accounts";

/*
 * MAINNET-ONE-DOOR-1 · keys by key (REVIEW.md 16.6, item 3 step 6; finding F5). HardKAS never moves mainnet funds held
 * by a key it manages. The check compares the KEY each input spends from (the x coordinate its P2PK script commits to: a
 * Schnorr key and an ECDSA key with the same x are one key) with every key HardKAS manages for the workspace:
 *  - the dev seed: the five deterministic dev accounts (alice … erin), the same keys in every workspace, whose private
 *    keys are public;
 *  - the workspace's dev accounts and keystores (`.hardkas/dev-accounts`, `.hardkas/keystore`, `.hardkas/keystore.json`),
 *    by the address their metadata names (authenticated with the ciphertext in keystore format 2.1.0): nothing is
 *    decrypted;
 *  - the real account store (`.hardkas/accounts.real.json`): every entry that holds a key or points to one, by its
 *    address, its public key and, for a key in plain text or in the environment variable the entry names, the key itself;
 *  - the config's `kaspa-private-key` accounts: their declared address and the key in their environment variable;
 *  - the workspace's HD wallets that hold a recovery phrase (`.hardkas/wallets`, kind "hd"; a watch-only wallet holds no
 *    key): every receive and change key of each account, up to the wallet's next index plus a gap of 20.
 * By key, not by address, so a simnet or testnet key is recognised on mainnet. Never by label: nothing a signed artifact
 * says about its signer is read here.
 *
 * Fail closed: a store that cannot be read, an entry whose address or key cannot be read, and an input whose key cannot
 * be read each refuse (MAINNET_HARDKAS_KEY_REFUSED; nothing is signed, exported or sent).
 *
 * Limits (REVIEW.md section 17): a key HardKAS does not know (another workspace's stores, a key it never saw) is outside
 * this check, since a Kaspa signature names no network (MA-01); an HD key past the window is not derived; and none of
 * this is a boundary against code that runs as the user, which can edit or remove the stores themselves.
 */

export const MAINNET_HARDKAS_KEY_REFUSED = "MAINNET_HARDKAS_KEY_REFUSED";

/** The gap past an HD wallet's next index that the check derives (the BIP44 gap, HD_WALLET_DEFAULT_GAP_LIMIT). */
export const MAINNET_KEY_CHECK_HD_GAP = 20;
/** The most keys the check derives per HD chain (the wallet's state is not authenticated; this bounds the work). */
export const MAINNET_KEY_CHECK_HD_MAX_PER_CHAIN = 10_000;

export type MainnetKeyCheckAction = "send" | "sign" | "pskt";

export interface MainnetKeyCheckInput {
  /** The script the input spends: "<2-byte version><script>" hex (as the node lists it), a bare script, or { version, script }. */
  readonly scriptPublicKey: unknown;
  /** The outpoint ("txid:index"), for the message. */
  readonly outpoint?: string;
}

export interface MainnetKeyCheckContext {
  /** The workspace root (the SDK's `workspace.root`). */
  readonly workspaceRoot: string;
  /** The workspace's HardKAS directory when it is not `<root>/.hardkas` (a configured hardkasDir). */
  readonly hardkasDir?: string;
  /** The loaded config (`sdk.config.config`): its `kaspa-private-key` accounts. */
  readonly config?: unknown;
}

const VERB: Record<MainnetKeyCheckAction, { verb: string; nothing: string }> = {
  send: { verb: "broadcast on mainnet", nothing: "Nothing was sent or recorded." },
  sign: { verb: "sign on mainnet", nothing: "Nothing was signed." },
  pskt: { verb: "hand this mainnet transaction to a wallet", nothing: "Nothing was exported or imported." }
};

function refusal(action: MainnetKeyCheckAction, reason: "managed_key" | "store_unreadable" | "input_key_unreadable", text: string, metadata: Record<string, unknown>): HardkasError {
  const { verb, nothing } = VERB[action];
  return new HardkasError(MAINNET_HARDKAS_KEY_REFUSED, `Refusing to ${verb}: ${text} ${nothing}`, { metadata: { ...metadata, reason } });
}

const SCHNORR = /^(?:0000)?20([0-9a-f]{64})ac$/;
const ECDSA = /^(?:0000)?21(0[23][0-9a-f]{64})ab$/;

/**
 * The x coordinate of the key an input spends from: a Schnorr P2PK (`20 <x> ac`) or an ECDSA P2PK (`21 <02|03 x> ab`)
 * script of version 0. Undefined for any other script (a mainnet payment spends P2PK inputs only: the preflight refuses
 * the rest).
 */
export function inputKeyOf(spk: unknown): string | undefined {
  let text: string;
  if (typeof spk === "string") {
    text = spk.trim().toLowerCase();
  } else if (spk && typeof spk === "object") {
    const o = spk as { version?: unknown; script?: unknown; scriptPublicKey?: unknown };
    if (Number(o.version ?? 0) !== 0) return undefined;
    text = String(o.script ?? o.scriptPublicKey ?? "").trim().toLowerCase();
  } else {
    return undefined;
  }
  const schnorr = SCHNORR.exec(text);
  if (schnorr) return schnorr[1]!;
  const ecdsa = ECDSA.exec(text);
  if (ecdsa) return ecdsa[1]!.slice(2);
  return undefined;
}

/** The x coordinate of a P2PK address's key; undefined for a script-hash address (no key in it). Throws when it does not decode. */
function addressKeyOf(address: string): string | undefined {
  const decoded = decodeKaspaAddress(address);
  if (decoded.version === "PubKey") return decoded.payloadHex.toLowerCase();
  if (decoded.version === "PubKeyECDSA") return decoded.payloadHex.toLowerCase().slice(2);
  return undefined;
}

/** The x coordinate of a public key written as hex: x-only (32 bytes), compressed (33) or uncompressed (65). */
function publicKeyHexOf(hex: string): string {
  const h = hex.trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(h)) return h;
  if (/^0[23][0-9a-f]{64}$/.test(h)) return h.slice(2);
  if (/^04[0-9a-f]{128}$/.test(h)) return h.slice(2, 66);
  throw new Error("it is not a secp256k1 public key in hex");
}

/** The x coordinate of a private key's public key (kaspa-wasm, the pinned SDK). */
function privateKeyXOf(privateKeyHex: string): string {
  const k: any = loadManagedKaspaWasmSync();
  const key = new k.PrivateKey(String(privateKeyHex).trim());
  try {
    return String(key.toPublicKey().toXOnlyPublicKey().toString()).toLowerCase();
  } finally {
    key.free?.();
  }
}

class ManagedKeys {
  /** x coordinate → where HardKAS keeps that key (the first source found). */
  readonly byKey = new Map<string, string>();

  constructor(
    private readonly action: MainnetKeyCheckAction,
    private readonly root: string
  ) {}

  rel(p: string): string {
    const r = path.relative(this.root, p);
    return r && !r.startsWith("..") && !path.isAbsolute(r) ? r : p;
  }

  unreadable(what: string, why: unknown, metadata: Record<string, unknown> = {}): HardkasError {
    const detail = why instanceof Error ? why.message : String(why);
    return refusal(
      this.action,
      "store_unreadable",
      `HardKAS could not read ${what} (${detail}), so it cannot tell whether an input spends from a key it manages. Fix or remove it and try again.`,
      metadata
    );
  }

  add(x: string, source: string): void {
    if (!this.byKey.has(x)) this.byKey.set(x, source);
  }

  addAddress(address: unknown, source: string, where: string): void {
    if (typeof address !== "string" || address.trim() === "") throw this.unreadable(where, "it names no address");
    let x: string | undefined;
    try {
      x = addressKeyOf(address.trim());
    } catch (e) {
      throw this.unreadable(where, e);
    }
    if (x) this.add(x, source);
  }
}

/** The `.json` files of a directory, sorted; [] when it does not exist. Throws (unreadable) when it cannot be listed. */
function jsonFilesOf(keys: ManagedKeys, dir: string, filter: (name: string) => boolean = (n) => n.toLowerCase().endsWith(".json")): string[] {
  let names: string[];
  try {
    if (!fs.existsSync(dir)) return [];
    if (!fs.statSync(dir).isDirectory()) throw new Error("it is not a directory");
    names = fs.readdirSync(dir);
  } catch (e) {
    throw keys.unreadable(`the directory ${keys.rel(dir)}`, e);
  }
  return names.filter(filter).sort().map((n) => path.join(dir, n));
}

function readJson(keys: ManagedKeys, file: string): unknown {
  try {
    return JSON.parse(stripBom(fs.readFileSync(file, "utf8")));
  } catch (e) {
    throw keys.unreadable(keys.rel(file), e);
  }
}

/** The registered keystore schema without its version (`.v2`): a keystore of any format version holds a key. */
const KEYSTORE_TYPE_PREFIX = HardkasSchemas.EncryptedKeystoreV2.replace(/\.v\d+$/, "");

/** The dev accounts and keystores of one directory (`dev-accounts`, `keystore`): keystore files, by their metadata's address. */
function addKeystoreDir(keys: ManagedKeys, dir: string, kind: "dev account" | "keystore"): void {
  for (const file of jsonFilesOf(keys, dir)) {
    const json = readJson(keys, file) as any;
    // only a keystore holds a key; another JSON file there is not one HardKAS signs with
    if (!json || typeof json !== "object" || typeof json.type !== "string" || !json.type.startsWith(KEYSTORE_TYPE_PREFIX)) continue;
    const name = path.basename(file, ".json");
    const where = keys.rel(file);
    keys.addAddress(json.metadata?.address ?? json.payload?.address, `the ${kind} '${name}' (${where})`, where);
  }
}

/** `keystore.json`: every entry that is not a simulator identity, by its address. */
function addUnifiedKeystore(keys: ManagedKeys, file: string): void {
  if (!fs.existsSync(file)) return;
  const json = readJson(keys, file) as any;
  if (!json || typeof json !== "object") throw keys.unreadable(keys.rel(file), "it is not a JSON object");
  for (const [name, entry] of Object.entries(json as Record<string, any>)) {
    if (!entry || typeof entry !== "object" || entry.type === "simulated") continue;
    if (typeof entry.address === "string" && entry.address.startsWith("kaspa:sim_")) continue;
    const where = `the account '${name}' in ${keys.rel(file)}`;
    keys.addAddress(entry.address, where, where);
  }
}

/** The key in an environment variable an account names, when it is set (never printed; only its public key is kept). */
function addEnvKey(keys: ManagedKeys, envName: unknown, source: string): void {
  if (typeof envName !== "string" || envName.trim() === "") return;
  const value = process.env[envName.trim()];
  if (typeof value !== "string" || value.trim() === "") return;
  try {
    keys.add(privateKeyXOf(value), source);
  } catch {
    // the variable's value is never echoed
    throw keys.unreadable(`the key in the environment variable ${envName.trim()} (${source})`, "it is not a private key");
  }
}

/** `accounts.real.json`: every entry that holds a key or points to one. */
function addRealAccountStore(keys: ManagedKeys, file: string): void {
  if (!fs.existsSync(file)) return;
  const json = readJson(keys, file) as any;
  if (!json || typeof json !== "object" || !Array.isArray(json.accounts)) throw keys.unreadable(keys.rel(file), "it has no accounts list");
  for (const entry of json.accounts as any[]) {
    if (!entry || typeof entry !== "object") throw keys.unreadable(keys.rel(file), "an entry is not an object");
    const holdsKey = entry.privateKey !== undefined || entry.privateKeyEnv !== undefined || entry.keystoreRef !== undefined;
    if (!holdsKey) continue;
    const source = `the account '${String(entry.name)}' in ${keys.rel(file)}`;
    keys.addAddress(entry.address, source, source);
    if (typeof entry.publicKey === "string" && entry.publicKey !== "") {
      try {
        keys.add(publicKeyHexOf(entry.publicKey), source);
      } catch (e) {
        throw keys.unreadable(`the public key of ${source}`, e);
      }
    }
    if (typeof entry.privateKey === "string" && entry.privateKey !== "") {
      try {
        keys.add(privateKeyXOf(entry.privateKey), source);
      } catch {
        throw keys.unreadable(`the private key of ${source}`, "it is not a private key");
      }
    }
    addEnvKey(keys, entry.privateKeyEnv, source);
  }
}

/** The config's `kaspa-private-key` accounts: the declared address and the key in their environment variable. */
function addConfigAccounts(keys: ManagedKeys, config: unknown): void {
  const accounts = (config as { accounts?: unknown } | undefined)?.accounts;
  if (!accounts || typeof accounts !== "object") return;
  for (const [name, entry] of Object.entries(accounts as Record<string, any>)) {
    if (entry?.kind !== "kaspa-private-key") continue;
    const source = `the config account '${name}' (kaspa-private-key)`;
    if (entry.address !== undefined) keys.addAddress(entry.address, source, source);
    addEnvKey(keys, entry.privateKeyEnv, source);
  }
}

/** The HD wallets that hold a recovery phrase: every receive and change key up to the next index plus the gap. */
function addHdWallets(keys: ManagedKeys, dir: string): void {
  for (const file of jsonFilesOf(keys, dir, (n) => /^[0-9a-f]{32}\.json$/.test(n))) {
    const where = keys.rel(file);
    let wallet: ReturnType<typeof parseHdWalletKeystore>;
    try {
      wallet = parseHdWalletKeystore(readJson(keys, file), `wallet file ${where}`);
    } catch (e) {
      if (e instanceof HardkasError && e.code === MAINNET_HARDKAS_KEY_REFUSED) throw e;
      throw keys.unreadable(where, e);
    }
    if (wallet.header.kind !== "hd") continue;
    for (const account of wallet.header.accounts) {
      const state = wallet.state.accounts[String(account.index)] ?? { nextReceive: 0, nextChange: 0 };
      let watch: HdWatchKeyring;
      try {
        watch = new HdWatchKeyring(account.xpub);
      } catch (e) {
        throw keys.unreadable(`account ${account.index} of the HD wallet '${wallet.header.label}' (${where})`, e);
      }
      for (const chain of ["receive", "change"] as const) {
        const next = chain === "receive" ? state.nextReceive : state.nextChange;
        const count = Math.min(next + MAINNET_KEY_CHECK_HD_GAP, MAINNET_KEY_CHECK_HD_MAX_PER_CHAIN);
        let addresses: string[];
        try {
          addresses = watch.addresses(chain, 0, count, wallet.header.network);
        } catch (e) {
          throw keys.unreadable(`account ${account.index} of the HD wallet '${wallet.header.label}' (${where})`, e);
        }
        addresses.forEach((address, i) => {
          const x = addressKeyOf(address);
          if (x) keys.add(x, `the HD wallet '${wallet.header.label}' (${where}, account ${account.index}, ${chain} ${i})`);
        });
      }
    }
  }
}

/**
 * Every key HardKAS manages for a workspace (x coordinate → where it is kept). Throws MAINNET_HARDKAS_KEY_REFUSED
 * (store_unreadable) when a store cannot be read.
 */
export function managedKeysOf(context: MainnetKeyCheckContext, action: MainnetKeyCheckAction = "send"): ReadonlyMap<string, string> {
  const root = path.resolve(context.workspaceRoot);
  const keys = new ManagedKeys(action, root);
  createDeterministicAccounts().forEach((account) => {
    const x = addressKeyOf(account.address);
    if (x) keys.add(x, `the dev account '${account.name}' of HardKAS's dev seed (the same key in every workspace; its private key is public)`);
  });
  const dirs = [...new Set([path.join(root, ".hardkas"), ...(context.hardkasDir ? [path.resolve(context.hardkasDir)] : [])])];
  for (const dir of dirs) {
    addKeystoreDir(keys, path.join(dir, "dev-accounts"), "dev account");
    addKeystoreDir(keys, path.join(dir, "keystore"), "keystore");
    addUnifiedKeystore(keys, path.join(dir, "keystore.json"));
    addRealAccountStore(keys, path.join(dir, "accounts.real.json"));
  }
  addConfigAccounts(keys, context.config);
  addHdWallets(keys, path.join(root, HD_WALLETS_DIR));
  return keys.byKey;
}

/** The version 0 P2PK script of an address's key, or undefined for an address that names no key (P2SH) or does not decode. */
function scriptOfAddress(address: unknown): string | undefined {
  if (typeof address !== "string" || address.trim() === "") return undefined;
  try {
    const decoded = decodeKaspaAddress(address.trim());
    if (decoded.version === "PubKey") return `000020${decoded.payloadHex.toLowerCase()}ac`;
    if (decoded.version === "PubKeyECDSA") return `000021${decoded.payloadHex.toLowerCase()}ab`;
  } catch {
    // an address that does not decode names no key: the check refuses the input
  }
  return undefined;
}

/**
 * The inputs of a plan as the check reads them before a mainnet transaction is signed, one per input: the script the
 * plan states for it, else its address's (else the payer's) P2PK script. That is the plan's word; the send checks again
 * on the inputs as the node lists them. An input whose key cannot be read is passed as such, so the check refuses it.
 */
export function planInputsForKeyCheck(plan: unknown): MainnetKeyCheckInput[] {
  const p = plan as { inputs?: unknown; selectedUtxos?: unknown; from?: { address?: unknown } } | null | undefined;
  const inputs: any[] = Array.isArray(p?.inputs) ? (p!.inputs as any[]) : Array.isArray(p?.selectedUtxos) ? (p!.selectedUtxos as any[]) : [];
  return inputs.map((input) => {
    const o = input?.outpoint ?? input?.previousOutpoint;
    const outpoint = typeof o?.transactionId === "string" ? `${o.transactionId}:${String(o.index)}` : undefined;
    const script = input?.scriptPublicKey ?? input?.utxoEntry?.scriptPublicKey;
    const stated = script !== undefined && script !== null && script !== "";
    return {
      scriptPublicKey: stated ? script : scriptOfAddress(input?.address ?? input?.utxoEntry?.address ?? p?.from?.address),
      ...(outpoint !== undefined ? { outpoint } : {})
    };
  });
}

/**
 * Refuses (MAINNET_HARDKAS_KEY_REFUSED) when an input of a mainnet transaction spends from a key HardKAS manages, when
 * the key an input spends from cannot be read, or when a store cannot be read. Used at the send (the inputs as the node
 * lists them), and before a mainnet transaction is signed or handed to a wallet (the inputs as the plan states them).
 */
export function refuseHardkasKeysOnMainnet(args: MainnetKeyCheckContext & { readonly inputs: readonly MainnetKeyCheckInput[]; readonly action: MainnetKeyCheckAction }): void {
  const inputKeys = args.inputs.map((input, n) => {
    const x = inputKeyOf(input.scriptPublicKey);
    if (!x) {
      throw refusal(
        args.action,
        "input_key_unreadable",
        `the key input ${n}${input.outpoint ? ` (${input.outpoint})` : ""} spends from cannot be read from its script; on mainnet HardKAS handles P2PK inputs only (Schnorr or ECDSA), so it can tell whether the key is one it manages.`,
        { input: n, ...(input.outpoint ? { outpoint: input.outpoint } : {}) }
      );
    }
    return x;
  });
  const managed = managedKeysOf(args, args.action);
  inputKeys.forEach((x, n) => {
    const source = managed.get(x);
    if (source === undefined) return;
    const outpoint = args.inputs[n]!.outpoint;
    throw refusal(
      args.action,
      "managed_key",
      `input ${n}${outpoint ? ` (${outpoint})` : ""} spends from a key HardKAS manages: ${source}. HardKAS never moves mainnet funds held by its own keys (dev accounts, keystores, HD wallets with a recovery phrase, private keys in its config or stores); move them with a wallet that holds the key outside HardKAS.`,
      { input: n, ...(outpoint ? { outpoint } : {}) }
    );
  });
}
