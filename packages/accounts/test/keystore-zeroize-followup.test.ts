/*
 * FOLLOWUP-CHECK 2026-12-02 (4a) · KeystoreManager (the account keystore, 2.1.0 / 2.0.0) does what hd-keystore does:
 *  - the Argon2id key comes back as bytes (it was a hex string nobody could wipe), zeroed after use, on failure too;
 *  - encrypt: the payload reaches the cipher as one Buffer of ours, zeroed once encrypted;
 *  - decrypt: every Buffer that held the plaintext is zeroed once read — update()'s output too, which is unauthenticated
 *    until final() checks the tag: with edited metadata and the right password it IS the real key, and final() throws.
 *  - a keystore sealed with the hex-derived key (as the previous implementation wrote 2.1.0) opens unchanged.
 * Only strings remain (JS strings cannot be wiped). The key below is a test value; comparisons are booleans.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import crypto from "node:crypto";
import { argon2id } from "hash-wasm";
import { KeystoreManager } from "../src/keystore.js";

const PW = "kz-followup-password";
const payload = { address: "kaspasim:qqkzfollowupaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", privateKey: "22".repeat(32), network: "simnet" };
const plaintextBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
const FAST = { iterations: 2, memory: 19_456, parallelism: 1 };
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

describe("FOLLOWUP-CHECK 2026-12-02 (4a) · KeystoreManager zeroes the key and the plaintext", () => {
  it("KZ-1 encrypt: the payload reaches the cipher as one Buffer, zeroed once encrypted; it still opens", async () => {
    const w = watchCiphers();
    const ks = await KeystoreManager.createEncryptedKeystore(payload, PW, { label: "kz1", network: "simnet", ...FAST });
    expect(w.fed.length).toBe(1);
    expect(w.fed[0]!.length, "the whole payload, as bytes").toBe(plaintextBytes);
    expect(zeroed(w.fed[0]!), "zeroed after encryption").toBe(true);
    vi.restoreAllMocks();
    const r = await KeystoreManager.decryptEncryptedKeystore(ks, PW);
    expect(r.success).toBe(true);
    expect(r.payload?.privateKey === payload.privateKey).toBe(true);
  });

  it("KZ-2 decrypt: the decipher's output is zeroed once the payload is read", async () => {
    const ks = await KeystoreManager.createEncryptedKeystore(payload, PW, { label: "kz2", network: "simnet", ...FAST });
    const w = watchCiphers();
    const r = await KeystoreManager.decryptEncryptedKeystore(ks, PW);
    expect(r.success).toBe(true);
    expect(r.payload?.privateKey === payload.privateKey).toBe(true);
    expect(w.out.reduce((n, b) => n + b.length, 0), "the plaintext passed through these Buffers").toBe(plaintextBytes);
    expect(w.out.every(zeroed), "every Buffer that held the plaintext is zeroed").toBe(true);
  });

  it("KZ-3 edited metadata: final() refuses, yet update() had given the REAL plaintext, unauthenticated; it is zeroed too", async () => {
    const ks: any = await KeystoreManager.createEncryptedKeystore(payload, PW, { label: "kz3", network: "simnet", ...FAST });
    ks.metadata = { ...ks.metadata, network: "testnet-10" };
    const w = watchCiphers();
    const r = await KeystoreManager.decryptEncryptedKeystore(ks, PW);
    expect(r).toMatchObject({ success: false, code: "KEYSTORE_UNLOCK_FAILED" });
    expect(w.out.length).toBe(1);
    expect(w.out[0]!.length).toBe(plaintextBytes);
    expect(zeroed(w.out[0]!), "the unauthenticated plaintext is zeroed").toBe(true);
    // and with a wrong password (another key): what the decipher gave back is zeroed as well
    const good = await KeystoreManager.createEncryptedKeystore(payload, PW, { label: "kz3b", network: "simnet", ...FAST });
    const w2 = watchCiphers();
    expect((await KeystoreManager.decryptEncryptedKeystore(good, "another-password-9")).success).toBe(false);
    expect(w2.out.every(zeroed)).toBe(true);
  });

  it("KZ-4 a 2.1.0 keystore sealed with the hex-derived key (the previous writer) opens unchanged", async () => {
    const salt = crypto.randomBytes(16);
    const nonce = crypto.randomBytes(12);
    const kdf = { algorithm: "argon2id", memory: FAST.memory, iterations: FAST.iterations, parallelism: FAST.parallelism, salt: salt.toString("base64") };
    const metadata = { label: "kz4", network: "simnet", address: payload.address };
    const key = Buffer.from(
      await argon2id({ password: PW, salt, parallelism: kdf.parallelism, iterations: kdf.iterations, memorySize: kdf.memory, hashLength: 32, outputType: "hex" }),
      "hex"
    );
    // the 2.1.0 authenticated data, as keystore.ts builds it (keystoreAad)
    const aad = Buffer.from(
      JSON.stringify(["hardkas.keystore.aad.v1", "hardkas.encryptedKeystore.v2", "2.1.0", kdf.algorithm, kdf.memory, kdf.iterations, kdf.parallelism, kdf.salt, metadata.network, metadata.address]),
      "utf8"
    );
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    const enc = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    const ks: any = {
      version: "2.1.0",
      type: "hardkas.encryptedKeystore.v2",
      kdf,
      cipher: { algorithm: "aes-256-gcm", nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64"), aad: "hardkas.keystore.aad.v1" },
      encryptedPayload: enc.toString("base64"),
      createdAt: new Date().toISOString(),
      metadata
    };
    const r = await KeystoreManager.decryptEncryptedKeystore(ks, PW);
    expect(r).toMatchObject({ success: true, metadataAuthenticated: true });
    expect(r.payload?.privateKey === payload.privateKey).toBe(true);
  });
});
