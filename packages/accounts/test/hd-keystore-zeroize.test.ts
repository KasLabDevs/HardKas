/*
 * FINDINGS-CHECK 2026-12-02 · the HD wallet keystore zeroes every Buffer that held the recovery phrase or the key:
 *  - encrypt: the phrase goes to the cipher as a Buffer of ours, zeroed once encrypted (it was handed over as a string);
 *  - decrypt: the decipher's output and the joined plaintext are zeroed before it returns or throws. The decipher's output
 *    is unauthenticated until final() checks the tag: with an edited header it IS the real phrase, and final() throws;
 *  - the Argon2id key comes back as bytes (it was a hex string nobody could wipe); the same 32 bytes, so wallets made
 *    before open unchanged.
 * Only strings remain (the caller's phrase, the returned phrase): JS strings cannot be wiped.
 * The phrase is the public BIP39 test vector; comparisons of secrets are booleans, nothing secret is printed.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import crypto from "node:crypto";
import { argon2id } from "hash-wasm";
import { decryptHdWalletKeystore, encryptHdWalletKeystore, newHdWalletId } from "../src/hd-keystore.js";

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PW = "hd-zeroize-password-1";
const FAST = { memory: 19_456, iterations: 2, parallelism: 1 };
const header = (): any => ({
  walletId: newHdWalletId(),
  label: "zeroize",
  network: "simnet",
  networkType: "simnet",
  kind: "hd",
  derivation: { scheme: "kaspa-bip44", purpose: 44, coinType: 111111 },
  accounts: [{ index: 0, xpub: "ktub-test-only" }],
  passphraseRequired: false,
  mnemonicWords: 12,
  createdAt: "2026-12-02T00:00:00.000Z",
  origin: "imported"
});
const zeroed = (b: Buffer) => b.every((x) => x === 0);

afterEach(() => {
  vi.restoreAllMocks();
});

/** Records every Buffer the cipher is fed (encrypt) or gives back (decrypt), as the keystore holds them. */
function watchCiphers() {
  const fed: Buffer[] = [];
  const out: Buffer[] = [];
  const realCipher = crypto.createCipheriv.bind(crypto);
  const realDecipher = crypto.createDecipheriv.bind(crypto);
  vi.spyOn(crypto, "createCipheriv").mockImplementation(((...args: any[]) => {
    const c: any = (realCipher as any)(...args);
    const update = c.update.bind(c);
    c.update = (data: any, ...rest: any[]) => {
      fed.push(Buffer.isBuffer(data) ? data : Buffer.alloc(0, 1));
      return update(data, ...rest);
    };
    return c;
  }) as any);
  vi.spyOn(crypto, "createDecipheriv").mockImplementation(((...args: any[]) => {
    const d: any = (realDecipher as any)(...args);
    const update = d.update.bind(d);
    const final = d.final.bind(d);
    d.update = (...a: any[]) => {
      const r = update(...a);
      out.push(r);
      return r;
    };
    d.final = (...a: any[]) => {
      const r = final(...a);
      out.push(r);
      return r;
    };
    return d;
  }) as any);
  return { fed, out };
}

describe("FINDINGS-CHECK 2026-12-02 · hd-keystore zeroes the phrase and the key", () => {
  it("HZ-1 encrypt: the phrase reaches the cipher as one Buffer, zeroed once encrypted (it was passed as a string)", async () => {
    const w = watchCiphers();
    const file = await encryptHdWalletKeystore({ header: header(), mnemonic: PHRASE, password: PW, kdf: FAST });
    expect(w.fed.length).toBe(1);
    expect(w.fed[0]!.length, "the whole phrase, as bytes").toBe(Buffer.byteLength(PHRASE, "utf8"));
    expect(zeroed(w.fed[0]!), "zeroed after encryption").toBe(true);
    vi.restoreAllMocks();
    expect((await decryptHdWalletKeystore(file, PW)) === PHRASE, "it still opens to the phrase").toBe(true);
  });

  it("HZ-2 decrypt: the decipher's output is zeroed once the phrase is returned", async () => {
    const file = await encryptHdWalletKeystore({ header: header(), mnemonic: PHRASE, password: PW, kdf: FAST });
    const w = watchCiphers();
    const phrase = await decryptHdWalletKeystore(file, PW);
    expect(phrase === PHRASE).toBe(true);
    expect(w.out.length).toBeGreaterThanOrEqual(1);
    expect(w.out.reduce((n, b) => n + b.length, 0), "the plaintext passed through these Buffers").toBe(Buffer.byteLength(PHRASE, "utf8"));
    expect(w.out.every(zeroed), "every Buffer that held the phrase is zeroed").toBe(true);
  });

  it("HZ-3 an edited header: final() refuses, yet update() had given the REAL phrase, unauthenticated; it is zeroed too", async () => {
    const file: any = await encryptHdWalletKeystore({ header: header(), mnemonic: PHRASE, password: PW, kdf: FAST });
    file.header = { ...file.header, label: "edited" };
    const w = watchCiphers();
    await expect(decryptHdWalletKeystore(file, PW)).rejects.toMatchObject({ code: "HD_WALLET_UNLOCK_FAILED" });
    expect(w.out.length).toBe(1);
    expect(w.out[0]!.length).toBe(Buffer.byteLength(PHRASE, "utf8"));
    expect(zeroed(w.out[0]!), "the unauthenticated plaintext is zeroed").toBe(true);
    // and with a wrong password (a different key): what the decipher gave back is zeroed as well
    const good = await encryptHdWalletKeystore({ header: header(), mnemonic: PHRASE, password: PW, kdf: FAST });
    const w2 = watchCiphers();
    await expect(decryptHdWalletKeystore(good, "another-password-9")).rejects.toMatchObject({ code: "HD_WALLET_UNLOCK_FAILED" });
    expect(w2.out.every(zeroed)).toBe(true);
  });

  it("HZ-4 the key as bytes is the key the hex output gave: wallets made before open unchanged", async () => {
    const salt = crypto.randomBytes(16);
    const params = { password: PW, salt, parallelism: 1, iterations: 2, memorySize: 19_456, hashLength: 32 };
    const hex = await argon2id({ ...params, outputType: "hex" });
    const bin = await argon2id({ ...params, outputType: "binary" });
    expect(Buffer.from(bin).toString("hex") === hex).toBe(true);
  });
});
