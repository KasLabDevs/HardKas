import { describe, it, expect } from "vitest";
import { maskSecrets, isSecretFieldName, redactSecretFields } from "../src/security.js";

// FOLLOWUP-CHECK 2026-12-02 (4d). maskSecrets compared field names lowercased only, so `private_key`, `api-key` or
// `ACCESS_TOKEN` were not secret names; isSecretFieldName (used by the evidence diff and the replay comparison) compared
// by exact lowercase name, so `private_key` / `seed-hex` were not either, while redactSecretFields and the URL
// parameters already folded "_" and "-". Both fold now. The values below are not secret-shaped (no 64-hex, no kprv, no
// word series): only the NAME can redact them.

const V = "plain-value-only-the-name-can-hide";

describe("FOLLOWUP-CHECK 2026-12-02 (4d) · secret field names compared folded", () => {
  it("maskSecrets redacts snake_case, kebab-case and upper-case spellings of the secret names", () => {
    const out = maskSecrets({
      private_key: V,
      priv_key: V,
      "api-key": V,
      api_key: V,
      ACCESS_TOKEN: V,
      auth_token: V,
      Keystore_Password: V,
      nested: { secret_key: V, seed_phrase: V }
    });
    expect(out).toEqual({
      private_key: "[REDACTED]",
      priv_key: "[REDACTED]",
      "api-key": "[REDACTED]",
      api_key: "[REDACTED]",
      ACCESS_TOKEN: "[REDACTED]",
      auth_token: "[REDACTED]",
      Keystore_Password: "[REDACTED]",
      nested: { secret_key: "[REDACTED]", seed_phrase: "[REDACTED]" }
    });
  });

  it("maskSecrets keeps the names that only contain 'token' (token ids, amounts) and ordinary fields", () => {
    const fields = { tokenId: V, token_amount: "5", tokens: [V], address: V, txId: V, passphraseRequired: true };
    expect(maskSecrets(fields)).toEqual(fields);
  });

  it("isSecretFieldName folds case, '_' and '-', as redactSecretFields does", () => {
    for (const name of ["private_key", "PRIVATE-KEY", "privateKey", "seed_hex", "seed-hex", "access_token", "Api-Key", "auth_token", "keystore_password", "token"]) {
      expect(isSecretFieldName(name), name).toBe(true);
      expect(redactSecretFields({ [name]: "0".repeat(64) })[name], name).toBe("[REDACTED]");
    }
    for (const name of ["tokenId", "token_id", "address", "tx_id", "kpub", "wallet-id"]) {
      expect(isSecretFieldName(name), name).toBe(false);
    }
  });
});
