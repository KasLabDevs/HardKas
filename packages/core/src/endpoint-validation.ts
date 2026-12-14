import { HardkasError } from "./errors.js";
import { networkTypeOf } from "./mainnet-policy.js";

// ENDPOINT-VALIDATION-1: the shape a Kaspa node endpoint must have before anything connects to it.
//   - with a scheme: ws://, wss://, http:// or https:// (http(s) are mapped to ws(s) by the RPC clients), a host, and a
//     port in 1..65535 when one is given; a path and a query are allowed (public nodes serve wRPC under a path);
//   - without a scheme: exactly `host:port` or `[ipv6]:port` (no path, no query) — the bare form a local node is given;
//   - no whitespace anywhere.
// Anything else is refused with NETWORK_ENDPOINT_INVALID. It used to be rewritten to `ws://<text>` and connected to.

const NODE_SCHEMES = new Set(["ws:", "wss:", "http:", "https:"]);
export const INSECURE_TRANSPORT_FORBIDDEN = "INSECURE_TRANSPORT_FORBIDDEN" as const;

export type EndpointTransportSecurity = "tls" | "plaintext";

export interface InspectedNodeEndpoint {
  readonly scheme: "ws" | "wss" | "http" | "https";
  readonly wrpcScheme: "ws" | "wss";
  readonly wrpcUrl: string;
  readonly hostname: string;
  readonly port: string;
  readonly encrypted: boolean;
  readonly loopback: boolean;
  readonly normalizedKey: string;
}

function invalid(context: string, why: string): HardkasError {
  // The refused endpoint is never repeated — not in the message, not in metadata: a malformed URL cannot be parsed
  // reliably enough to redact, and it may carry a user, a password or a token (EVIDENCE-TRUST-1). The context names
  // where it came from (--url, networks[id].rpcUrl), and `why` names the defect without quoting the text.
  return new HardkasError(
    "NETWORK_ENDPOINT_INVALID",
    `${context} is not a valid node endpoint (${why}). Use ws://host:port, wss://host[:port][/path], ` +
      `http(s)://host[:port][/path] or host:port. Nothing was contacted.`,
    { metadata: { reason: why } }
  );
}

/** Whether `hostname` is strictly a loopback address (127.0.0.0/8, localhost, ::1). */
export function isLoopbackHostname(hostname: string): boolean {
  const clean = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (clean === "localhost" || clean === "::1" || clean === "0:0:0:0:0:0:0:1") return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(clean)) return false;
  return clean.split(".").every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function parseValidatedEndpoint(url: unknown, context = "node endpoint"): { parsed: URL; bare: boolean } {
  if (typeof url !== "string" || url === "") throw invalid(context, "it is empty");
  if (/\s/.test(url)) throw invalid(context, "it contains whitespace");
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url)?.[1];
  let parsed: URL;
  let bare = false;
  if (scheme !== undefined && /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(url)) {
    try {
      parsed = new URL(url);
    } catch {
      throw invalid(context, "it does not parse as a URL");
    }
    if (!NODE_SCHEMES.has(parsed.protocol)) throw invalid(context, `the scheme ${parsed.protocol.slice(0, -1)}:// is not a node scheme`);
  } else {
    bare = true;
    // no "<scheme>://": only the bare host:port form is accepted (which also catches "http//…" and "localhost")
    if (!/^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):(\d+)$/.test(url)) {
      throw invalid(context, url.includes("/") ? "a path needs a scheme (ws://, wss://, http:// or https://)" : "a bare endpoint must be host:port");
    }
    try {
      parsed = new URL(`ws://${url}`);
    } catch {
      throw invalid(context, "it does not parse as host:port");
    }
  }
  if (parsed.hostname === "") throw invalid(context, "it has no host");
  // the URL parser drops a scheme's default port and refuses ports above 65535; port 0 is refused here
  if (parsed.port !== "") {
    const n = Number(parsed.port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw invalid(context, `the port ${parsed.port} is outside 1..65535`);
  }
  return { parsed, bare };
}

/** Whether `url` is a well-formed node endpoint (see above); the reason when it is not. */
export function nodeEndpointProblem(url: unknown): string | undefined {
  try {
    parseValidatedEndpoint(url);
    return undefined;
  } catch (e: any) {
    return typeof e?.metadata?.reason === "string" ? e.metadata.reason : e?.message ?? String(e);
  }
}

/** Parses and normalizes a valid endpoint without echoing any userinfo or query tokens in errors. */
export function inspectNodeEndpoint(url: unknown, context = "node endpoint"): InspectedNodeEndpoint {
  const { parsed, bare } = parseValidatedEndpoint(url, context);
  const rawScheme = parsed.protocol.slice(0, -1).toLowerCase() as InspectedNodeEndpoint["scheme"];
  const encrypted = rawScheme === "wss" || rawScheme === "https";
  const wrpcScheme: "ws" | "wss" = encrypted ? "wss" : "ws";
  const rawStr = String(url);
  const wrpcUrl = bare
    ? `ws://${rawStr}`
    : rawStr.startsWith("http://")
      ? "ws://" + rawStr.slice("http://".length)
      : rawStr.startsWith("https://")
        ? "wss://" + rawStr.slice("https://".length)
        : rawStr;
  const hostLower = parsed.hostname.toLowerCase();
  const formattedHost = hostLower.includes(":") && !hostLower.startsWith("[") ? `[${hostLower}]` : hostLower;
  const port = parsed.port;
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  const normalizedKey = `${wrpcScheme}://${formattedHost}${port ? `:${port}` : ""}${normalizedPath}${parsed.search}`;
  return {
    scheme: rawScheme,
    wrpcScheme,
    wrpcUrl,
    hostname: parsed.hostname,
    port,
    encrypted,
    loopback: isLoopbackHostname(parsed.hostname),
    normalizedKey
  };
}

/**
 * MB-10(c) · normalizes an endpoint for config matching (`http://` ↔ `ws://`, `https://` ↔ `wss://`,
 * host case, default port, trailing slash). Returns `undefined` when invalid.
 */
export function normalizeNodeEndpointKey(url: unknown): string | undefined {
  try {
    return inspectNodeEndpoint(url).normalizedKey;
  } catch {
    return undefined;
  }
}

function isPublicTransportNetwork(networkId: unknown): boolean {
  const t = networkTypeOf(networkId);
  return t === "mainnet" || t === "testnet";
}

/**
 * MB-06 · requires TLS (`wss://` / `https://`) for non-loopback endpoints on public Kaspa networks (mainnet, testnet)
 * unless `allowInsecureTransport` is explicitly true. Loopback endpoints stay permitted over `ws://`.
 * Never echoes URL credentials in messages or metadata.
 */
export function assertSecureEndpointTransport(
  url: unknown,
  options: {
    readonly networkId?: unknown;
    readonly allowInsecureTransport?: boolean | undefined;
    readonly requireTls?: boolean | undefined;
    readonly context?: string | undefined;
  } = {}
): EndpointTransportSecurity {
  const ctx = options.context ?? "node endpoint";
  const info = inspectNodeEndpoint(url, ctx);
  const needsTls = options.requireTls === true || isPublicTransportNetwork(options.networkId);
  if (needsTls && !info.encrypted && !info.loopback && options.allowInsecureTransport !== true) {
    throw new HardkasError(
      INSECURE_TRANSPORT_FORBIDDEN,
      `${INSECURE_TRANSPORT_FORBIDDEN}: ${ctx} uses plaintext ${info.scheme}:// to remote host '${info.hostname}'` +
        `${options.networkId ? ` on public network '${String(options.networkId)}'` : ""}. Use wss:// (or https://) for remote public endpoints, ` +
        `or pass explicit --insecure-transport / allowInsecureTransport: true. Nothing was contacted.`,
      {
        metadata: {
          scheme: info.scheme,
          hostname: info.hostname,
          ...(typeof options.networkId === "string" ? { networkId: options.networkId } : {})
        }
      }
    );
  }
  return info.encrypted ? "tls" : "plaintext";
}

/** NETWORK_ENDPOINT_INVALID unless `url` is a well-formed node endpoint; returns it unchanged. */
export function assertValidNodeEndpoint(url: unknown, context = "node endpoint"): string {
  parseValidatedEndpoint(url, context);
  return url as string;
}
