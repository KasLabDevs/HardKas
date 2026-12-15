/**
 * SECRET-SURFACE-2 (D4) · the escape sequences a terminal interprets, removed from a text BEFORE it is searched for
 * secrets: CSI (`ESC [ … final`, colours included), OSC (`ESC ] … BEL | ST`), the other two-character escapes, the C1
 * CSI (U+009B), and the textual forms `\u001b[…` / `\x1b[…` a JSON or log line carries once a coloured string was
 * serialised. The CLI colours what it prints, and a redaction anchored on word boundaries never saw a value that began
 * right after an escape sequence's final byte ("…[37mhttp://user:pw@…"). Removing the escapes first makes the
 * presentation irrelevant to the redaction, hostile interleaving included ("s3c\x1b[0mret" is "s3cret").
 */
const ANSI_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\x9b[0-?]*[ -/]*[@-~]|\\(?:u001b|x1b)\[[0-?]*[ -/]*[@-~]/gi;

/** `text` without its escape sequences (see ANSI_SEQUENCE); a text without any is returned as it is. */
export function stripAnsi(text: string): string {
  return typeof text === "string" && text.length > 0 ? text.replace(ANSI_SEQUENCE, "") : text;
}

/**
 * The one way every free-text redaction runs (D4): the text is stripped of its escape sequences, then redacted. A text
 * that holds nothing to redact is returned exactly as it came (its colours kept); a text that held a secret is returned
 * redacted AND without its escapes, so that no later sink can rebuild the value from coloured pieces.
 */
function redactPlainText(text: string, redact: (plain: string) => string): string {
  const plain = stripAnsi(text);
  const redacted = redact(plain);
  return redacted === plain ? text : redacted;
}

/**
 * WALLET-HD-0 · the shape of a BIP32-style extended PRIVATE key as Kaspa (`kprv` mainnet, `ktrv` testnet) and the
 * Bitcoin family (`xprv`, `yprv`, `zprv`, `tprv`, …) serialise it: a short lowercase prefix ending in `prv` (or Kaspa's
 * `ktrv`) followed by about 107 base58 characters (111 in all). The public forms (`kpub`, `ktub`, `xpub`) do not match.
 * Shape only — a safety net for free text and a detector for the audit; it never decides identity. Two prefixes do not
 * exhaust the formats (kaspa-wasm serialises with any prefix the caller gives), hence the `[a-z]{1,3}prv` family.
 */
export const EXTENDED_PRIVATE_KEY_PATTERN = /\b(?:[a-z]{1,3}prv|ktrv)[1-9A-HJ-NP-Za-km-z]{95,120}\b/g;

/** A name compared without case and without "_" or "-": `access_token` = `accessToken` = `ACCESS-TOKEN`. */
const normalizeSecretName = (name: string) => name.toLowerCase().replace(/[_-]/g, "");

/**
 * Redacts sensitive information from strings and objects recursively.
 * Masks Kaspa private keys (64 hex chars), extended private keys (kprv/ktrv/xprv…), mnemonics and the credentials of URLs.
 *
 * EVIDENCE-TRUST-1 (D8): a safety net for FREE TEXT only (error messages, warnings, stack traces). A 64-hex value has
 * the shape of a private key but also of every content hash and txId, so structured and identity output (titles, fields,
 * JSON) never goes through this function; it never decides identity, equality, verification or replay either.
 * SECRET-SURFACE-2 (D4): the text is searched without its escape sequences (redactPlainText).
 */
export function maskSecrets(data: any): any {
  if (data === null || data === undefined) return data;

  if (typeof data === "string") {
    return redactPlainText(data, (plain) => {
      // Credentials carried by URLs (userinfo, secret-named query parameters)
      let redacted = redactUrlCredentialsInText(plain);

      // Mask private keys (64 hex chars)
      redacted = redacted.replace(/\b[0-9a-fA-F]{64}\b/g, (match) => {
        return `${match.slice(0, 6)}...${match.slice(-4)} [REDACTED]`;
      });

      // Mask extended private keys (kprv, ktrv, xprv, …): only the prefix survives (WALLET-HD-0)
      redacted = redacted.replace(new RegExp(EXTENDED_PRIVATE_KEY_PATTERN.source, "g"), (match) => {
        return `${match.slice(0, 4)}... [REDACTED]`;
      });

      // Mask mnemonics (rough approximation for BIP39 - long series of words)
      // This is a safety net, not a perfect detector.
      redacted = redacted.replace(
        /\b([a-z]{3,10}\s+){11,23}[a-z]{3,10}\b/g,
        "[MNEMONIC REDACTED]"
      );

      return redacted;
    });
  }

  if (Array.isArray(data)) {
    return data.map((item) => maskSecrets(item));
  }

  if (typeof data === "object") {
    const redactedObj: any = {};
    for (const key in data) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        // Redact common sensitive keys immediately (extended private keys included — WALLET-HD-0).
        // FOLLOWUP-CHECK 2026-12-02 (4d): the name is folded as everywhere else (no case, no "_" or "-"): `private_key`,
        // `api-key` or `ACCESS_TOKEN` passed through as `privatekey`-less names. A bare "token" is not a secret name here
        // (token ids, token amounts); the credential forms are.
        const lower = normalizeSecretName(key);
        if (
          lower.includes("secret") ||
          lower.includes("privatekey") ||
          lower.includes("privkey") ||
          lower.includes("mnemonic") ||
          lower.includes("password") ||
          lower.includes("xprv") ||
          lower.includes("kprv") ||
          lower.includes("ktrv") ||
          lower.includes("apikey") ||
          lower.includes("accesstoken") ||
          lower.includes("authtoken") ||
          // WALLET-HD-1: a BIP39 passphrase and any recovery/seed/mnemonic phrase field (kaspa-wasm's Mnemonic.toJSON is
          // `{ phrase, entropy }`), and the BIP39 entropy, which IS the recovery phrase in another encoding — when the
          // value is text (a flag such as `passphraseRequired: true` is not secret material)
          (typeof data[key] === "string" && (lower.includes("phrase") || lower === "entropy" || lower.includes("bip39entropy")))
        ) {
          redactedObj[key] = "[REDACTED]";
        } else {
          redactedObj[key] = maskSecrets(data[key]);
        }
      }
    }
    return redactedObj;
  }

  return data;
}

/**
 * EVIDENCE-DIFF-REDACTION-1: the field names that hold secret material in HardKAS structures, by exact name (any
 * case), never by the shape of a value. Structured evidence uses this list to decide what it may record; the shape-based
 * `maskSecrets` above stays a safety net for free text (messages, logs, stack traces) and never decides equality.
 */
const SECRET_FIELD_NAMES: ReadonlySet<string> = new Set([
  "privatekey",
  "privatekeyhex",
  "privatekeywif",
  "privkey",
  // extended private keys, Kaspa and BIP32 spellings (WALLET-HD-0)
  "xprv",
  "kprv",
  "ktrv",
  "extendedprivatekey",
  "masterxprv",
  "accountxprv",
  // WALLET-HD-1: the Kaspa spellings of the same fields, and the BIP39 material of an HD wallet
  "masterkprv",
  "masterktrv",
  "accountkprv",
  "accountktrv",
  "recoveryphrase",
  "mnemonicphrase",
  "phrase",
  "entropy",
  "bip39entropy",
  "seedhex",
  "bip39seed",
  "mnemonic",
  "seed",
  "seedphrase",
  "password",
  "passphrase",
  "keystorepassword",
  "secret",
  "secretkey",
  "apikey",
  "token",
  "accesstoken",
  "authtoken"
]);

/**
 * Whether a field of that name holds secret material (see SECRET_FIELD_NAMES). FOLLOWUP-CHECK 2026-12-02 (4d): compared
 * folded (no case, no "_" or "-"), as redactSecretFields and the URL parameters compare: `private_key` and `seed-hex` are
 * the same secret fields as `privateKey` and `seedHex` (the evidence diff and replay comparisons asked by raw name).
 */
export function isSecretFieldName(name: string): boolean {
  return SECRET_FIELD_NAMES.has(normalizeSecretName(name));
}

/**
 * EVIDENCE-TRUST-1 (D6): the query-parameter names that carry a credential in a URL, compared without case and without
 * "_" / "-". The structured secret field names count too. Decided by NAME only, never by the shape of a value: a
 * credential embedded in an opaque path segment (`/v3/<key>`) cannot be recognised without knowing the provider, and is
 * kept as it is.
 */
const SECRET_URL_PARAM_NAMES: ReadonlySet<string> = new Set([
  "token",
  "accesstoken",
  "authtoken",
  "apikey",
  "key",
  "auth",
  "sig",
  "signature",
  "password",
  "passphrase",
  "secret",
  "secretkey",
  ...SECRET_FIELD_NAMES
]);

/** Whether a URL query parameter of that name carries a credential (see SECRET_URL_PARAM_NAMES). */
export function isSecretUrlParamName(name: string): boolean {
  return SECRET_URL_PARAM_NAMES.has(normalizeSecretName(name));
}

/** What replaces the value of a secret query parameter: URL-safe, so the redacted URL stays a valid URL. */
export const URL_SECRET_MARKER = "REDACTED";

/** `k=v&k2=v2` with the value of every secret-named parameter replaced by the marker; anything else byte for byte. */
function redactParams(params: string): string {
  return params
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) return part;
      const rawName = part.slice(0, eq);
      let name = rawName;
      try {
        name = decodeURIComponent(rawName.replace(/\+/g, " "));
      } catch {
        // an undecodable name is compared as written
      }
      return isSecretUrlParamName(name) ? `${rawName}=${URL_SECRET_MARKER}` : part;
    })
    .join("&");
}

/**
 * EVIDENCE-TRUST-1 (D5): a URL without its credentials — the userinfo (`user:password@`) removed and the value of every
 * secret-named query parameter (D6) replaced by the marker; the scheme, host, port, path, public query parameters and
 * their order are kept exactly. A URL with nothing to redact is returned unchanged (byte for byte); a value that is not a
 * URL is returned as it is. A credential inside an opaque path segment is not recognisable and is kept.
 */
export function redactUrlCredentials(url: string): string {
  if (typeof url !== "string" || url === "") return url;
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const fragment = hashAt >= 0 ? url.slice(hashAt + 1) : undefined;
  const queryAt = beforeHash.indexOf("?");
  let head = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const query = queryAt >= 0 ? beforeHash.slice(queryAt + 1) : undefined;

  // userinfo: everything up to the LAST "@" of the authority (a raw "@" inside a password stays inside what is removed)
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(head);
  const authorityStart = scheme ? scheme[0].length : 0;
  const rest = head.slice(authorityStart);
  const slash = rest.indexOf("/");
  const authority = slash >= 0 ? rest.slice(0, slash) : rest;
  const at = authority.lastIndexOf("@");
  if (at >= 0 && (scheme || /^[^\s/@]+:[^\s/@]*@[^\s/@]+$/.test(authority))) {
    head = head.slice(0, authorityStart) + rest.slice(at + 1);
  }

  return (
    head +
    (query === undefined ? "" : `?${redactParams(query)}`) +
    (fragment === undefined ? "" : `#${fragment.includes("=") ? redactParams(fragment) : fragment}`)
  );
}

/**
 * EVIDENCE-TRUST-1: the credentials of every URL inside free text (a message, a log line) redacted as
 * `redactUrlCredentials` does — scheme URLs, and bare request paths with a query (`GET /api/stream?token=…`).
 * Punctuation that ends a sentence after a URL is kept outside it.
 */
export function redactUrlCredentialsInText(text: string): string {
  if (typeof text !== "string" || text === "") return text;
  // SECRET-SURFACE-2 (D4): searched without its escape sequences; returned as it came when nothing is redacted
  return redactPlainText(text, (plain) => {
    const withUrls = plain.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi, (match) => {
      const trail = /[.,;:!?)\]}]+$/.exec(match)?.[0] ?? "";
      const core = trail ? match.slice(0, -trail.length) : match;
      return redactUrlCredentials(core) + trail;
    });
    return withUrls.replace(
      /([?&])([^=&#\s"'<>`?]+)=([^&#\s"'<>`]*)/g,
      (whole, sep: string, rawName: string, rawValue: string) => {
        let name = rawName;
        try {
          name = decodeURIComponent(rawName.replace(/\+/g, " "));
        } catch {
          // compared as written
        }
        if (!isSecretUrlParamName(name)) return whole;
        const trail = /[.,;:!?)\]}]+$/.exec(rawValue)?.[0] ?? ""; // a sentence's punctuation stays outside the value
        return `${sep}${rawName}=${URL_SECRET_MARKER}${trail}`;
      }
    );
  });
}

/**
 * EVIDENCE-TRUST-1 (D9): a copy of a structure without its secret material, for the inspection, listing and
 * configuration commands. A field whose name (compared without case, "_" or "-") is a secret field name and whose value
 * is material (a non-empty string, or a list/object of them) is dropped (`"drop"`) or replaced by "[REDACTED]"
 * (`"mask"`); a number or boolean under such a name (a test `seed: 42`) is not secret material and stays. Every string
 * elsewhere has its URL credentials redacted. Commands whose explicit contract is to reveal or export a secret do not use
 * it.
 */
export function redactSecretFields<T>(value: T, mode: "mask" | "drop" = "mask"): T {
  const isMaterial = (v: unknown) => (typeof v === "string" ? v !== "" : v !== null && typeof v === "object");
  const visit = (v: any): any => {
    if (typeof v === "string") return redactUrlCredentialsInText(v);
    if (Array.isArray(v)) return v.map(visit);
    if (v === null || typeof v !== "object") return v;
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(v)) {
      if (SECRET_FIELD_NAMES.has(normalizeSecretName(key)) && isMaterial(item)) {
        if (mode === "mask") out[key] = "[REDACTED]";
        continue;
      }
      out[key] = visit(item);
    }
    return out;
  };
  return visit(value);
}

/**
 * Legacy single-value redaction for backward compatibility.
 */
export function redactSecret(value: string): string {
  if (!value) return "";
  if (value.length <= 10) return "***";
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}
