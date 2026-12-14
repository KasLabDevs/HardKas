import { describe, it, expect, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { decodeKaspaAddress, encodeKaspaAddress, loadManagedKaspaWasmSync } from "@hardkas/core";
import { createDeterministicAccounts } from "@hardkas/localnet";
import { HdWalletManager } from "@hardkas/accounts";
import {
  MAINNET_HARDKAS_KEY_REFUSED,
  MAINNET_KEY_CHECK_HD_GAP,
  inputKeyOf,
  managedKeysOf,
  planInputsForKeyCheck,
  refuseHardkasKeysOnMainnet,
  type MainnetKeyCheckAction,
  type MainnetKeyCheckContext
} from "../src/mainnet-door/keys.js";

// -----------------------------------------------------------------------------
// MAINNET-ONE-DOOR-1 · keys by key (REVIEW.md 16.6 item 3 step 6; finding F5), unit by unit. The check compares the key
// each input spends from (the x coordinate of its P2PK script) with every key HardKAS manages for the workspace: the dev
// seed, dev accounts and keystores, the unified keystore, the real account store, the config's kaspa-private-key
// accounts and the HD wallets that hold a recovery phrase (up to the next index plus a gap of 20). It fails closed. No
// node, no network, nothing funded: throwaway keys and hand-written stores in temporary workspaces.
// -----------------------------------------------------------------------------

const made: string[] = [];
const envSet: string[] = [];

afterEach(() => {
  for (const name of envSet.splice(0)) delete process.env[name];
});

afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hk-door-keys-"));
  made.push(dir);
  fs.mkdirSync(path.join(dir, ".hardkas"), { recursive: true });
  return dir;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

function setEnv(name: string, value: string): void {
  process.env[name] = value;
  envSet.push(name);
}

const kaspa = (): any => loadManagedKaspaWasmSync();
const randomKey = (): string => crypto.randomBytes(32).toString("hex");
const randomX = (): string => xOf(randomKey());

/** The x coordinate of a private key's public key (kaspa-wasm). */
function xOf(privateKeyHex: string): string {
  const key = new (kaspa().PrivateKey)(privateKeyHex);
  return String(key.toPublicKey().toXOnlyPublicKey().toString()).toLowerCase();
}

const schnorrScript = (x: string): string => `000020${x}ac`;
const ecdsaScript = (x: string, parity: "02" | "03" = "02"): string => `000021${parity}${x}ab`;
const p2pkAddress = (x: string, prefix: "kaspa" | "kaspatest" | "kaspasim"): string => encodeKaspaAddress({ prefix, version: "PubKey", payload: x });
const ecdsaAddress = (x: string, prefix: "kaspa" | "kaspatest" | "kaspasim"): string => encodeKaspaAddress({ prefix, version: "PubKeyECDSA", payload: `02${x}` });
const p2shAddress = (prefix: "kaspa" | "kaspatest" = "kaspatest"): string => encodeKaspaAddress({ prefix, version: "ScriptHash", payload: crypto.randomBytes(32).toString("hex") });
const OUTPOINT = `${"ab".repeat(32)}:0`;

/** The refusal of a check, or undefined when it passes. */
function refusalOf(context: MainnetKeyCheckContext, scripts: unknown[], action: MainnetKeyCheckAction = "send"): any {
  try {
    refuseHardkasKeysOnMainnet({ ...context, action, inputs: scripts.map((scriptPublicKey, n) => ({ scriptPublicKey, outpoint: `${"ab".repeat(32)}:${n}` })) });
  } catch (e) {
    return e;
  }
  return undefined;
}

function expectManaged(e: any, source: string | RegExp, input = 0) {
  expect(e?.code, String(e?.message)).toBe(MAINNET_HARDKAS_KEY_REFUSED);
  expect(e.metadata?.reason).toBe("managed_key");
  expect(e.metadata?.input).toBe(input);
  if (typeof source === "string") expect(String(e.message)).toContain(source);
  else expect(String(e.message)).toMatch(source);
}

function expectUnreadableStore(e: any, what: string | RegExp) {
  expect(e?.code, String(e?.message)).toBe(MAINNET_HARDKAS_KEY_REFUSED);
  expect(e.metadata?.reason).toBe("store_unreadable");
  if (typeof what === "string") expect(String(e.message)).toContain(what);
  else expect(String(e.message)).toMatch(what);
}

describe("MAINNET-ONE-DOOR-1 · keys · inputKeyOf (the key an input spends from)", () => {
  it("reads the x coordinate of a version-0 Schnorr or ECDSA P2PK script, in the node's form, bare, in capitals or as an object", () => {
    const x = randomX();
    expect(inputKeyOf(schnorrScript(x))).toBe(x);
    expect(inputKeyOf(`20${x}ac`)).toBe(x);
    expect(inputKeyOf(schnorrScript(x).toUpperCase())).toBe(x);
    expect(inputKeyOf(`  ${schnorrScript(x)}  `)).toBe(x);
    // an ECDSA key with the same x is the same key, whatever its parity byte
    expect(inputKeyOf(ecdsaScript(x, "02"))).toBe(x);
    expect(inputKeyOf(ecdsaScript(x, "03"))).toBe(x);
    expect(inputKeyOf(`21 02${x}ab`.replace(" ", ""))).toBe(x);
    expect(inputKeyOf({ version: 0, script: `20${x}ac` })).toBe(x);
    expect(inputKeyOf({ version: 0, scriptPublicKey: `20${x}ac` })).toBe(x);
    expect(inputKeyOf({ script: `20${x}ac` })).toBe(x);
  });

  it("reads no key from any other script: another script version, a script hash, a truncated or padded key, garbage", () => {
    const x = randomX();
    for (const other of [
      { version: 1, script: `20${x}ac` },
      `0001${`20${x}ac`}`,
      `0000aa20${"cd".repeat(32)}87`,
      `000020${x.slice(2)}ac`,
      `000020${x}00ac`,
      `000021${x}ab`,
      `000021${"04"}${x}ab`,
      `000020${x}ab`,
      "",
      "zz",
      42,
      null,
      undefined,
      {},
      []
    ]) {
      expect(inputKeyOf(other), JSON.stringify(other)).toBeUndefined();
    }
  });
});

describe("MAINNET-ONE-DOOR-1 · keys · planInputsForKeyCheck (the plan's word, before a sign or a wallet request)", () => {
  it("one entry per input: the script the plan states, else its address's P2PK script, else the payer's; the outpoint in either form", () => {
    const payerX = randomX();
    const stated = randomX();
    const ownAddress = randomX();
    const ecdsa = randomX();
    const plan = {
      from: { address: p2pkAddress(payerX, "kaspa") },
      inputs: [
        { outpoint: { transactionId: "aa".repeat(32), index: 0 }, scriptPublicKey: schnorrScript(stated) },
        { previousOutpoint: { transactionId: "bb".repeat(32), index: 3 }, address: p2pkAddress(ownAddress, "kaspa") },
        { outpoint: { transactionId: "cc".repeat(32), index: 1 } },
        { outpoint: { transactionId: "dd".repeat(32), index: 2 }, utxoEntry: { scriptPublicKey: ecdsaScript(ecdsa) } },
        { outpoint: { transactionId: "ee".repeat(32), index: 4 }, address: ecdsaAddress(ecdsa, "kaspa") }
      ]
    };
    const read = planInputsForKeyCheck(plan);
    expect(read).toEqual([
      { scriptPublicKey: schnorrScript(stated), outpoint: `${"aa".repeat(32)}:0` },
      { scriptPublicKey: schnorrScript(ownAddress), outpoint: `${"bb".repeat(32)}:3` },
      { scriptPublicKey: schnorrScript(payerX), outpoint: `${"cc".repeat(32)}:1` },
      { scriptPublicKey: ecdsaScript(ecdsa), outpoint: `${"dd".repeat(32)}:2` },
      { scriptPublicKey: `000021${decodeKaspaAddress(ecdsaAddress(ecdsa, "kaspa")).payloadHex}ab`, outpoint: `${"ee".repeat(32)}:4` }
    ]);
    expect(read.map((i) => inputKeyOf(i.scriptPublicKey))).toEqual([stated, ownAddress, payerX, ecdsa, ecdsa]);
  });

  it("selectedUtxos when the plan lists no inputs; a script-hash payer, or an address that does not decode, names no key (the check then refuses the input)", () => {
    const payerX = randomX();
    expect(planInputsForKeyCheck({ from: { address: p2pkAddress(payerX, "kaspa") }, selectedUtxos: [{ outpoint: { transactionId: "aa".repeat(32), index: 7 } }] })).toEqual([
      { scriptPublicKey: schnorrScript(payerX), outpoint: `${"aa".repeat(32)}:7` }
    ]);
    const p2sh = planInputsForKeyCheck({ from: { address: p2shAddress("kaspa") }, inputs: [{ outpoint: { transactionId: "aa".repeat(32), index: 0 } }] });
    expect(p2sh).toEqual([{ scriptPublicKey: undefined, outpoint: `${"aa".repeat(32)}:0` }]);
    const garbage = planInputsForKeyCheck({ from: { address: "kaspa:not-an-address" }, inputs: [{}] });
    expect(garbage).toEqual([{ scriptPublicKey: undefined }]);
    expect(planInputsForKeyCheck({})).toEqual([]);
    expect(planInputsForKeyCheck(null)).toEqual([]);
    // an empty stated script is not a script: the address decides
    expect(planInputsForKeyCheck({ from: { address: p2pkAddress(payerX, "kaspa") }, inputs: [{ scriptPublicKey: "" }] })).toEqual([{ scriptPublicKey: schnorrScript(payerX) }]);
  });
});

describe("MAINNET-ONE-DOOR-1 · keys · the dev seed and an empty workspace", () => {
  it("each of the five dev accounts (alice … erin, the same keys in every workspace) is refused by key, Schnorr or ECDSA, at send, at sign and before a wallet request, each with its own words", () => {
    const ws = workspace();
    const seed = createDeterministicAccounts();
    expect(seed.map((a) => a.name)).toEqual(["alice", "bob", "carol", "dave", "erin"]);
    const said: Record<MainnetKeyCheckAction, [string, string]> = {
      send: ["Refusing to broadcast on mainnet: ", "Nothing was sent or recorded."],
      sign: ["Refusing to sign on mainnet: ", "Nothing was signed."],
      pskt: ["Refusing to hand this mainnet transaction to a wallet: ", "Nothing was exported or imported."]
    };
    for (const account of seed) {
      const x = decodeKaspaAddress(account.address).payloadHex.toLowerCase();
      for (const action of ["send", "sign", "pskt"] as const) {
        const e = refusalOf({ workspaceRoot: ws }, [schnorrScript(x)], action);
        expectManaged(e, `the dev account '${account.name}' of HardKAS's dev seed`);
        expect(String(e.message).startsWith(said[action][0]), action).toBe(true);
        expect(String(e.message).endsWith(said[action][1]), action).toBe(true);
        expect(e.metadata?.outpoint).toBe(`${"ab".repeat(32)}:0`);
      }
      expectManaged(refusalOf({ workspaceRoot: ws }, [ecdsaScript(x, "03")]), `the dev account '${account.name}'`);
    }
  });

  it("a key HardKAS does not manage passes; the input that spends from a managed key is named by its index", () => {
    const ws = workspace();
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX()), ecdsaScript(randomX())])).toBeUndefined();
    // an empty workspace manages the dev seed only
    expect(managedKeysOf({ workspaceRoot: ws }).size).toBe(5);
    const bob = decodeKaspaAddress(createDeterministicAccounts()[1]!.address).payloadHex.toLowerCase();
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX()), schnorrScript(bob)]), "the dev account 'bob'", 1);
  });

  it("an input whose key cannot be read is refused first (input_key_unreadable), before any store is read", () => {
    const ws = workspace();
    // a store that cannot be read: the input's refusal still comes first
    writeJson(path.join(ws, ".hardkas", "accounts.real.json"), "{ not json");
    for (const unreadable of [`0000aa20${"cd".repeat(32)}87`, undefined, "", { version: 1, script: `20${randomX()}ac` }]) {
      const e = refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX()), unreadable], "sign");
      expect(e?.code).toBe(MAINNET_HARDKAS_KEY_REFUSED);
      expect(e.metadata?.reason).toBe("input_key_unreadable");
      expect(e.metadata?.input).toBe(1);
      expect(String(e.message)).toContain("on mainnet HardKAS handles P2PK inputs only (Schnorr or ECDSA)");
      expect(String(e.message).endsWith("Nothing was signed.")).toBe(true);
    }
  });
});

describe("MAINNET-ONE-DOOR-1 · keys · the workspace's keystores (nothing is decrypted: the address their metadata names)", () => {
  it("a keystore and a dev account of the workspace are refused by key on mainnet although their address is a testnet or simnet one; another JSON file there is not a keystore", () => {
    const ws = workspace();
    const keystoreX = randomX();
    const devX = randomX();
    const notAKeystore = randomX();
    writeJson(path.join(ws, ".hardkas", "keystore", "k1.json"), { type: "hardkas.encryptedKeystore.v2", version: "2.1.0", metadata: { address: p2pkAddress(keystoreX, "kaspatest") } });
    writeJson(path.join(ws, ".hardkas", "dev-accounts", "bob2.json"), { type: "hardkas.encryptedKeystore.v2", payload: { address: p2pkAddress(devX, "kaspasim") } });
    writeJson(path.join(ws, ".hardkas", "keystore", "notes.json"), { type: "something-else", metadata: { address: p2pkAddress(notAKeystore, "kaspatest") } });
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(keystoreX)]), `the keystore 'k1' (${path.join(".hardkas", "keystore", "k1.json")})`);
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(devX)]), `the dev account 'bob2' (${path.join(".hardkas", "dev-accounts", "bob2.json")})`);
    // the same key as an ECDSA input
    expectManaged(refusalOf({ workspaceRoot: ws }, [ecdsaScript(keystoreX, "03")]), "the keystore 'k1'");
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(notAKeystore)])).toBeUndefined();
    // a script-hash address names no key: nothing is added for it, and nothing refused
    writeJson(path.join(ws, ".hardkas", "keystore", "k2.json"), { type: "hardkas.encryptedKeystore.v2", metadata: { address: p2shAddress() } });
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX())])).toBeUndefined();
  });

  it("a keystore whose address cannot be read, or a file there that is not JSON, refuses (store_unreadable): HardKAS cannot tell", () => {
    const noAddress = workspace();
    writeJson(path.join(noAddress, ".hardkas", "keystore", "k.json"), { type: "hardkas.encryptedKeystore.v2", metadata: {} });
    expectUnreadableStore(refusalOf({ workspaceRoot: noAddress }, [schnorrScript(randomX())]), `${path.join(".hardkas", "keystore", "k.json")} (it names no address)`);

    const badAddress = workspace();
    writeJson(path.join(badAddress, ".hardkas", "dev-accounts", "d.json"), { type: "hardkas.encryptedKeystore.v2", metadata: { address: "kaspatest:qqq" } });
    expectUnreadableStore(refusalOf({ workspaceRoot: badAddress }, [schnorrScript(randomX())]), path.join(".hardkas", "dev-accounts", "d.json"));

    const notJson = workspace();
    writeJson(path.join(notJson, ".hardkas", "keystore", "k.json"), "{ not json");
    expectUnreadableStore(refusalOf({ workspaceRoot: notJson }, [schnorrScript(randomX())], "pskt"), path.join(".hardkas", "keystore", "k.json"));

    const fileAsDir = workspace();
    writeJson(path.join(fileAsDir, ".hardkas", "keystore"), "a file where the keystore directory goes");
    expectUnreadableStore(refusalOf({ workspaceRoot: fileAsDir }, [schnorrScript(randomX())]), "it is not a directory");
  });

  it("keystore.json: every entry that is not a simulator identity, by its address; one that cannot be read refuses", () => {
    const ws = workspace();
    const x = randomX();
    writeJson(path.join(ws, ".hardkas", "keystore.json"), {
      acct: { address: p2pkAddress(x, "kaspatest") },
      sim: { type: "simulated", address: "kaspa:sim_alice" },
      simAddress: { address: "kaspa:sim_bob" }
    });
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(x)]), `the account 'acct' in ${path.join(".hardkas", "keystore.json")}`);
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX())])).toBeUndefined();

    const broken = workspace();
    writeJson(path.join(broken, ".hardkas", "keystore.json"), "{ not json");
    expectUnreadableStore(refusalOf({ workspaceRoot: broken }, [schnorrScript(randomX())]), path.join(".hardkas", "keystore.json"));
    const notAnObject = workspace();
    writeJson(path.join(notAnObject, ".hardkas", "keystore.json"), JSON.stringify("text"));
    expectUnreadableStore(refusalOf({ workspaceRoot: notAnObject }, [schnorrScript(randomX())]), "it is not a JSON object");
    const noAddress = workspace();
    writeJson(path.join(noAddress, ".hardkas", "keystore.json"), { acct: { label: "no address" } });
    expectUnreadableStore(refusalOf({ workspaceRoot: noAddress }, [schnorrScript(randomX())]), "it names no address");
  });

  it("a configured hardkasDir is read as well as <root>/.hardkas", () => {
    const ws = workspace();
    const x = randomX();
    writeJson(path.join(ws, "custom-hk", "keystore", "k.json"), { type: "hardkas.encryptedKeystore.v2", metadata: { address: p2pkAddress(x, "kaspatest") } });
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(x)])).toBeUndefined();
    expectManaged(refusalOf({ workspaceRoot: ws, hardkasDir: path.join(ws, "custom-hk") }, [schnorrScript(x)]), "the keystore 'k'");
  });
});

describe("MAINNET-ONE-DOOR-1 · keys · the real account store and the config", () => {
  it("accounts.real.json: an entry that holds a key or points to one is refused by its address, its public key, its private key and the key in the environment variable it names; a watch-only entry passes", () => {
    const ws = workspace();
    const byRef = randomX();
    const watchOnly = randomX();
    const pubKey = randomKey();
    const plainKey = randomKey();
    const envKey = randomKey();
    setEnv("HK_DOOR_KEYS_TEST_KEY", envKey);
    writeJson(path.join(ws, ".hardkas", "accounts.real.json"), {
      accounts: [
        { name: "ks", address: p2pkAddress(byRef, "kaspatest"), keystoreRef: "ks" },
        { name: "watch", address: p2pkAddress(watchOnly, "kaspatest") },
        // a script-hash address names no key: the public key does
        { name: "pub", address: p2shAddress(), publicKey: `03${xOf(pubKey)}`, keystoreRef: "pub" },
        { name: "plain", address: p2shAddress(), privateKey: plainKey },
        { name: "env", address: p2shAddress(), privateKeyEnv: "HK_DOOR_KEYS_TEST_KEY" },
        { name: "unset", address: p2shAddress(), privateKeyEnv: "HK_DOOR_KEYS_TEST_UNSET" }
      ]
    });
    const file = path.join(".hardkas", "accounts.real.json");
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(byRef)]), `the account 'ks' in ${file}`);
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(watchOnly)])).toBeUndefined();
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(xOf(pubKey))]), `the account 'pub' in ${file}`);
    expectManaged(refusalOf({ workspaceRoot: ws }, [ecdsaScript(xOf(plainKey))]), `the account 'plain' in ${file}`);
    const env = refusalOf({ workspaceRoot: ws }, [schnorrScript(xOf(envKey))]);
    expectManaged(env, `the account 'env' in ${file}`);
    // the keys themselves are never in a message
    for (const secret of [plainKey, envKey]) expect(JSON.stringify({ m: env.message, d: env.metadata })).not.toContain(secret);
  });

  it("accounts.real.json that cannot be read refuses: not JSON, no accounts list, an entry that is not an object, a bad public or private key, an environment variable that holds no key (its value never printed)", () => {
    const cases: Array<[unknown, string | RegExp]> = [
      ["{ not json", path.join(".hardkas", "accounts.real.json")],
      [{ accounts: "none" }, "it has no accounts list"],
      [{ accounts: [7] }, "an entry is not an object"],
      [{ accounts: [{ name: "pub", address: p2shAddress(), publicKey: "zz", keystoreRef: "x" }] }, "the public key of the account 'pub'"],
      [{ accounts: [{ name: "plain", address: p2shAddress(), privateKey: "not-a-key" }] }, "the private key of the account 'plain'"],
      [{ accounts: [{ name: "noaddr", keystoreRef: "x" }] }, "it names no address"]
    ];
    for (const [content, what] of cases) {
      const ws = workspace();
      writeJson(path.join(ws, ".hardkas", "accounts.real.json"), content);
      const e = refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX())]);
      expectUnreadableStore(e, what);
      expect(String(e.message)).not.toContain("not-a-key");
    }
    const ws = workspace();
    setEnv("HK_DOOR_KEYS_TEST_BAD", "this-is-not-a-private-key");
    writeJson(path.join(ws, ".hardkas", "accounts.real.json"), { accounts: [{ name: "env", address: p2shAddress(), privateKeyEnv: "HK_DOOR_KEYS_TEST_BAD" }] });
    const e = refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX())]);
    expectUnreadableStore(e, "the key in the environment variable HK_DOOR_KEYS_TEST_BAD");
    expect(JSON.stringify({ m: e.message, d: e.metadata })).not.toContain("this-is-not-a-private-key");
  });

  it("the config's kaspa-private-key accounts: their declared address and the key in their environment variable (never printed); other kinds are not read here", () => {
    const ws = workspace();
    const declared = randomX();
    const envKey = randomKey();
    setEnv("HK_DOOR_KEYS_CFG_KEY", envKey);
    const config = {
      accounts: {
        cfg: { kind: "kaspa-private-key", address: p2pkAddress(declared, "kaspatest"), privateKeyEnv: "HK_DOOR_KEYS_CFG_KEY" },
        other: { kind: "kaspa-address", address: p2pkAddress(randomX(), "kaspatest") }
      }
    };
    expectManaged(refusalOf({ workspaceRoot: ws, config }, [schnorrScript(declared)]), "the config account 'cfg' (kaspa-private-key)");
    const e = refusalOf({ workspaceRoot: ws, config }, [schnorrScript(xOf(envKey))]);
    expectManaged(e, "the config account 'cfg' (kaspa-private-key)");
    expect(JSON.stringify({ m: e.message, d: e.metadata })).not.toContain(envKey);
    // without the config, neither is known
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(declared)])).toBeUndefined();
    setEnv("HK_DOOR_KEYS_CFG_KEY", "not a key at all");
    const bad = refusalOf({ workspaceRoot: ws, config }, [schnorrScript(randomX())]);
    expectUnreadableStore(bad, "the key in the environment variable HK_DOOR_KEYS_CFG_KEY");
    expect(String(bad.message)).not.toContain("not a key at all");
  });
});

describe("MAINNET-ONE-DOOR-1 · keys · HD wallets with a recovery phrase", () => {
  const KDF = { memory: 19_456, iterations: 2, parallelism: 1 };

  it(`every receive and change key up to the next index plus ${MAINNET_KEY_CHECK_HD_GAP} is refused; past that window the check derives nothing (its documented limit); the window follows the wallet's state; a watch-only wallet holds no key`, async () => {
    const ws = workspace();
    const manager = new HdWalletManager({ workspaceRoot: ws, kdf: KDF });
    const created = await manager.create({ label: "door-hd", network: "simnet", password: "door-keys-test-password" });
    const file = path.join(".hardkas", "wallets", `${created.walletId}.json`);
    const keyOf = (chain: "receive" | "change", index: number) => decodeKaspaAddress(manager.watch("door-hd").address(chain, index, "simnet")).payloadHex.toLowerCase();
    for (const chain of ["receive", "change"] as const) {
      for (const index of [0, MAINNET_KEY_CHECK_HD_GAP - 1]) {
        expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(keyOf(chain, index))]), `the HD wallet 'door-hd' (${file}, account 0, ${chain} ${index})`);
      }
      expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(keyOf(chain, MAINNET_KEY_CHECK_HD_GAP))]), `${chain} ${MAINNET_KEY_CHECK_HD_GAP}`).toBeUndefined();
    }
    // a receive address used at index 5: the window becomes 0 … 5 + 1 + 20 - 1
    await manager.markUsed("door-hd", { account: 0, chain: "receive", index: 5 });
    expectManaged(refusalOf({ workspaceRoot: ws }, [schnorrScript(keyOf("receive", 25))]), "receive 25");
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(keyOf("receive", 26))])).toBeUndefined();
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(keyOf("change", MAINNET_KEY_CHECK_HD_GAP))])).toBeUndefined();

    // the same account's public key imported as a watch-only wallet in another workspace: no key there, nothing refused
    const watchWs = workspace();
    const watchManager = new HdWalletManager({ workspaceRoot: watchWs, kdf: KDF });
    await watchManager.importWatchOnly({ label: "door-watch", network: "simnet", xpub: created.accounts[0]!.xpub });
    expect(refusalOf({ workspaceRoot: watchWs }, [schnorrScript(keyOf("receive", 0))])).toBeUndefined();
  });

  it("a wallet file that cannot be read refuses (store_unreadable); a file whose name is not a wallet id is not a wallet", () => {
    const ws = workspace();
    writeJson(path.join(ws, ".hardkas", "wallets", "notes.json"), "{ not json");
    expect(refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX())])).toBeUndefined();
    const id = crypto.randomBytes(16).toString("hex");
    writeJson(path.join(ws, ".hardkas", "wallets", `${id}.json`), "{ not json");
    expectUnreadableStore(refusalOf({ workspaceRoot: ws }, [schnorrScript(randomX())]), path.join(".hardkas", "wallets", `${id}.json`));
    const other = workspace();
    writeJson(path.join(other, ".hardkas", "wallets", `${id}.json`), { schema: "not a wallet" });
    expectUnreadableStore(refusalOf({ workspaceRoot: other }, [schnorrScript(randomX())]), path.join(".hardkas", "wallets", `${id}.json`));
  });
});
