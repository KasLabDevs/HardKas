import { SDK_WEBSOCKET_MAX_PAYLOAD_BYTES } from "./upstream/node-websocket-compat.js";

export class RpcError extends Error {
  constructor(
    message: string,
    public readonly code?: number | string,
    public readonly data?: unknown,
    public readonly isRetriable: boolean = true
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export class RpcTimeoutError extends RpcError {
  constructor(message: string = "RPC request timed out") {
    // L1-CORE-1 B2 · N-14: a code of its own, so no caller reports a transport failure as UNKNOWN_ERROR
    super(message, "RPC_TIMEOUT", undefined, true);
    this.name = "RpcTimeoutError";
  }
}

export class RpcUnavailableError extends RpcError {
  constructor(message: string = "RPC service unavailable", code?: number | string) {
    super(message, code, undefined, true);
    this.name = "RpcUnavailableError";
  }
}

export class RpcCircuitOpenError extends RpcError {
  constructor(message: string = "RPC circuit is open (too many failures)") {
    super(message, undefined, undefined, false);
    this.name = "RpcCircuitOpenError";
  }
}

export class RpcRateLimitError extends RpcError {
  constructor(
    message: string = "RPC rate limit exceeded",
    public readonly retryAfterMs?: number
  ) {
    super(message, 429, undefined, true);
    this.name = "RpcRateLimitError";
  }
}

/**
 * Errors that should NOT be retried (Deterministic/Validation)
 */
export class RpcValidationError extends RpcError {
  constructor(message: string, code?: number | string, data?: unknown) {
    super(message, code, data, false);
    this.name = "RpcValidationError";
  }
}

export class RpcIndexError extends RpcError {
  constructor(
    public readonly context: {
      method: string;
      index: string;
      cause?: unknown;
    },
    message: string = `RPC method ${context.method} requires ${context.index} which is not enabled on the node`
  ) {
    super(message, -32000, undefined, false);
    this.name = "RpcIndexError";
  }
}

export class RpcConnectionError extends RpcError {
  constructor(message: string = "RPC connection failed", code?: number | string) {
    // L1-CORE-1 B2 · N-14: refused, lost or timed out while connecting — RPC_CONNECTION_FAILED unless the caller names
    // its own code (it was undefined, and the CLI reported UNKNOWN_ERROR)
    super(message, code ?? "RPC_CONNECTION_FAILED", undefined, true);
    this.name = "RpcConnectionError";
  }
}

/**
 * RPC-RESPONSE-TOO-LARGE-1 (diagnosed 21-oct-2026, LFU): the node's answer to one request was larger than the largest
 * message HardKAS reads (SDK_WEBSOCKET_MAX_PAYLOAD_BYTES, 100 MiB), so the socket refused it at its header and dropped
 * the connection (WebSocket close 1009) without reading it. kaspa-wasm reports that as "WebSocket disconnected", which
 * reached the CLI as a codeless, retriable error (UNKNOWN_ERROR). In practice it is getUtxosByAddresses for an address
 * holding more than about 277,000 UTXOs (~378 bytes each in the node's JSON). The node is fine, and the same request
 * gets the same answer: never retried. A broadcast that ends this way has an unknown outcome (classifySubmitFailure).
 */
export class RpcResponseTooLargeError extends RpcError {
  readonly method: string;
  readonly maxPayloadBytes: number;
  /** What to do instead (the CLI prints it after the message). */
  readonly suggestion: string;
  constructor(opts: { method: string; endpoint: string; maxPayloadBytes?: number }) {
    const max = opts.maxPayloadBytes ?? SDK_WEBSOCKET_MAX_PAYLOAD_BYTES;
    const size = max % (1024 * 1024) === 0 ? `${max / (1024 * 1024)} MiB` : `${max} bytes`;
    const remedy = "Use another address (one with fewer UTXOs), or wait for paginated UTXO reads (rusty-kaspa's getUtxosByAddressesV2, in no release yet).";
    super(
      `RPC_RESPONSE_TOO_LARGE: the answer of the node at ${opts.endpoint} to ${opts.method} is larger than ${size}, the most HardKAS reads ` +
        `in one RPC message (for one address's UTXOs: about 277,000 of them), so it was refused unread. The node is fine and nothing ` +
        `changed on it; asking again gets the same answer, so HardKAS does not retry. ${remedy}`,
      "RPC_RESPONSE_TOO_LARGE",
      { method: opts.method, endpoint: opts.endpoint, maxPayloadBytes: max },
      false
    );
    this.name = "RpcResponseTooLargeError";
    this.method = opts.method;
    this.maxPayloadBytes = max;
    this.suggestion = remedy;
  }
}

/** RPC-RESPONSE-TOO-LARGE-1: an RpcResponseTooLargeError, or any error carrying its code (one that crossed a wrapper). */
export function isRpcResponseTooLargeError(error: unknown): boolean {
  return error instanceof RpcResponseTooLargeError || (error as { code?: unknown } | null | undefined)?.code === "RPC_RESPONSE_TOO_LARGE";
}

/**
 * NODE-NETWORK-IDENTITY-1: the node behind an endpoint is not the network the caller expects (MISMATCH), or did not
 * say which network it serves (UNKNOWN). Raised before any of the caller's requests reach that node; never retried
 * (another attempt asks the same node). `endpoint` carries no URL credentials.
 * MAINNET-PERIMETER-1: MAINNET_BROADCAST_DISABLED is the same kind of refusal, raised right before a broadcast when the
 * node names mainnet and the caller does not use it as mainnet, and, while MAINNET_BROADCAST_ENABLED is off, whenever
 * the node (or the network it is used as) is of the mainnet type — the product policy (@hardkas/core mainnet-policy).
 * MAINNET POLICY: MAINNET_CONNECTION_DISABLED too, while MAINNET_CONNECTIONS_ENABLED is off (it is on in this build) —
 * raised before a client is even created when the caller uses the node as a mainnet network, and right after the node's
 * one identity answer when the node says it serves mainnet (whatever the caller expected, or when it expected nothing).
 * Never retried, never failed over as "not sent".
 */
export type NodeNetworkIdentityCode = "NODE_NETWORK_MISMATCH" | "NODE_NETWORK_UNKNOWN" | "MAINNET_BROADCAST_DISABLED" | "MAINNET_CONNECTION_DISABLED";

export interface NodeNetworkIdentity {
  readonly expected: string;
  readonly observed?: string | undefined;
  readonly endpoint: string;
}

export class NodeNetworkIdentityError extends RpcError {
  constructor(
    code: NodeNetworkIdentityCode,
    message: string,
    public readonly identity: NodeNetworkIdentity
  ) {
    super(message, code, identity, false);
    this.name = "NodeNetworkIdentityError";
  }
}

/**
 * INT9-A (I-3b): the node serves the expected network but does not say it is synced (it says it is not, or says
 * nothing). An operation that needs the current chain state (plan, send, wait) asked for a synced node, so nothing
 * was asked of this one. Kept apart from the network identity: a well-identified node is not a synced node. Never
 * retried; `endpoint` carries no URL credentials.
 */
export class NodeSyncError extends RpcError {
  constructor(
    message: string,
    public readonly sync: { readonly endpoint: string; readonly expected: string; readonly isSynced?: boolean | undefined }
  ) {
    super(message, "NODE_NOT_SYNCED", sync, false);
    this.name = "NodeSyncError";
  }
}

export function isNodeSyncError(error: unknown): error is NodeSyncError {
  return error instanceof NodeSyncError || (error as { code?: unknown } | null)?.code === "NODE_NOT_SYNCED";
}

export function isNodeNetworkIdentityError(error: unknown): error is NodeNetworkIdentityError {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    error instanceof NodeNetworkIdentityError ||
    code === "NODE_NETWORK_MISMATCH" ||
    code === "NODE_NETWORK_UNKNOWN" ||
    (error instanceof RpcError && (code === "MAINNET_BROADCAST_DISABLED" || code === "MAINNET_CONNECTION_DISABLED"))
  );
}

/**
 * TX-SEND-BLOCKED-OUTCOME-1: a request that certainly never left this process — refused before it reached the
 * transport: its conversion or pre-send checks failed, no connection could be opened, the method does not exist, or an
 * interceptor in front of the transport refused it. Interceptors signal that with the code `RPC_REQUEST_NOT_SENT`.
 * Raised for submitTransaction only, where "not sent" and "sent, answer lost" mean different things. Never retried.
 */
export class RpcRequestNotSentError extends RpcError {
  constructor(message: string, cause?: unknown) {
    super(message, "RPC_REQUEST_NOT_SENT", cause === undefined ? undefined : { cause: cause instanceof Error ? cause.message : String(cause) }, false);
    this.name = "RpcRequestNotSentError";
  }
}

/**
 * Whether a submitTransaction failure certainly never left this process: an RpcRequestNotSentError, an error carrying
 * the interceptor code RPC_REQUEST_NOT_SENT, or a typed error the session MARKED as raised before the transport (it
 * keeps its own type and code — e.g. RpcValidationError RPC_STORAGE_MASS_CONFLICT, RpcConnectionError).
 */
export function isRpcRequestNotSentError(error: unknown): boolean {
  const e = error as { code?: unknown; requestNotSent?: unknown } | null;
  return error instanceof RpcRequestNotSentError || e?.code === "RPC_REQUEST_NOT_SENT" || e?.requestNotSent === true;
}

/** Marks a failure raised before the request reached the transport (see isRpcRequestNotSentError); returns it. */
export function markRequestNotSent<T>(error: T): T | RpcRequestNotSentError {
  if (error === null || typeof error !== "object") return new RpcRequestNotSentError(`submitTransaction was not sent: ${String(error)}`, error);
  Object.defineProperty(error, "requestNotSent", { value: true, enumerable: false, configurable: true });
  return error;
}

/**
 * RPC-SUBMIT-SAFETY-1: a broadcast (submitTransaction / submitTransactionReplacement) that may have reached the node and
 * whose answer cannot be relied on — a timeout, a connection lost after the request left, an answer that names no
 * transaction or another one. The node MAY have the transaction: this is never a rejection and never "not sent". It is
 * never retried and never sent to another node; `txId` (when known) is what to observe before paying again.
 */
export class RpcSubmitOutcomeUnknownError extends RpcError {
  readonly txId: string | undefined;
  readonly cause: unknown;
  constructor(opts: { txId?: string | undefined; cause?: unknown; reason?: string }) {
    const why = opts.reason ?? (opts.cause instanceof Error ? opts.cause.message : opts.cause === undefined ? "no usable answer" : String(opts.cause));
    super(
      `submitTransaction outcome unknown (${why}): the node may have received transaction ${opts.txId ?? "(id unknown)"}. ` +
        "HardKAS did not re-submit it and tried no other node; observe that transaction before paying again.",
      "RPC_SUBMIT_OUTCOME_UNKNOWN",
      { ...(opts.txId ? { txId: opts.txId } : {}), cause: why },
      false
    );
    this.name = "RpcSubmitOutcomeUnknownError";
    this.txId = opts.txId;
    this.cause = opts.cause;
  }
}

/** The transaction id a caller handed in, when it carries one (64 hex); otherwise undefined. */
export function knownTxIdOf(transaction: unknown): string | undefined {
  const t = transaction as { id?: unknown; transactionId?: unknown; txId?: unknown } | null | undefined;
  const id = t?.id ?? t?.transactionId ?? t?.txId;
  return typeof id === "string" && /^[0-9a-f]{64}$/i.test(id) ? id.toLowerCase() : undefined;
}

/**
 * RPC-SUBMIT-SAFETY-1: the node's answer to a broadcast proves acceptance only when it names a transaction — and, when
 * the submitted transaction's id is known, that same one. Otherwise the outcome is unknown (never a success).
 */
export function acceptedTxIdOf(answer: unknown, expectedTxId: string | undefined): string {
  const a = answer as Record<string, unknown> | string | null | undefined;
  const named = typeof a === "string" ? a : a?.transactionId ?? a?.transactionID ?? a?.transaction_id ?? a?.txId;
  if (typeof named !== "string" || named.trim() === "") {
    throw new RpcSubmitOutcomeUnknownError({ txId: expectedTxId, reason: "the node's answer names no transaction" });
  }
  if (expectedTxId !== undefined && named.toLowerCase() !== expectedTxId) {
    throw new RpcSubmitOutcomeUnknownError({ txId: expectedTxId, reason: `the node answered transaction ${named}, not the one submitted` });
  }
  return named;
}

/**
 * RPC-SUBMIT-SAFETY-1: what a FAILED broadcast attempt establishes. Refused before the transport (typed not-sent), the
 * node's identity refused, or the node's own answer (a rejection, "already in the mempool"…): kept as it is. Anything
 * else — a timeout, a connection lost, an unclassified failure — happened after the request may have left: unknown.
 */
export function classifySubmitFailure(e: unknown, txId: string | undefined): unknown {
  if (isRpcRequestNotSentError(e) || isNodeNetworkIdentityError(e) || e instanceof RpcSubmitOutcomeUnknownError) return e;
  // RPC-RESPONSE-TOO-LARGE-1: an answer refused unread says nothing about what the node did with the request
  if (
    e instanceof RpcTimeoutError ||
    e instanceof RpcConnectionError ||
    e instanceof RpcUnavailableError ||
    e instanceof RpcResponseTooLargeError ||
    !(e instanceof RpcError)
  ) {
    return new RpcSubmitOutcomeUnknownError({ txId, cause: e });
  }
  return e; // the node answered (normalizeRpcError): its own text decides (accepted / rejected / already held)
}

export class RpcProtocolError extends RpcError {
  constructor(message: string = "Invalid RPC protocol response", code?: number | string) {
    super(message, code, undefined, false);
    this.name = "RpcProtocolError";
  }
}

import { isPrunedCursorError as coreIsPrunedCursorError } from "@hardkas/core";

export class RpcNotFoundError extends RpcError {
  constructor(message: string = "Resource not found", code?: number | string) {
    super(message, code, undefined, false);
    this.name = "RpcNotFoundError";
  }
}

/**
 * Shared classifier for negative "not found" RPC responses (such as getMempoolEntry on a pruned/mined tx).
 * Transport/timeout/connection errors return false and must propagate rather than turning into absence (MB-11).
 */
export function isNotFoundRpcError(error: unknown): boolean {
  if (error instanceof RpcNotFoundError) return true;
  const code = String((error as any)?.code ?? "").toUpperCase();
  const msg = String((error instanceof Error ? error.message : (error as any)?.message) ?? error ?? "").toLowerCase();
  return code.includes("NOT_FOUND") || msg.includes("not found") || msg.includes("no_data") || msg.includes("entry not found") || msg.includes("does not exist") || msg.includes("no such");
}

/**
 * MB-07 · shared classifier for kaspad 2.1.0 pruned/missing virtual-chain cursor errors.
 */
export function isPrunedCursorError(error: unknown): boolean {
  return error instanceof RpcNotFoundError || coreIsPrunedCursorError(error);
}

export function normalizeRpcError(
  error: unknown,
  context: {
    method: string;
    params?: unknown;
  }
): RpcError {
  if (error instanceof RpcError && error.name !== "RpcError") {
    return error;
  }
  const msg = ((error instanceof Error) ? error.message : String(error)).toLowerCase();
  const code = (error as any)?.code;
  
  if (msg.includes("method not enabled") || msg.includes("must be enabled")) {
    if (msg.includes("txindex") || msg.includes("transaction index")) {
      return new RpcIndexError({ method: context.method, index: "txindex", cause: error });
    }
    if (msg.includes("utxoindex") || msg.includes("utxo index")) {
      return new RpcIndexError({ method: context.method, index: "utxoindex", cause: error });
    }
    if (msg.includes("index is not enabled")) {
       return new RpcIndexError({ method: context.method, index: "index", cause: error });
    }
  }

  if (code === -32000) {
     if (msg.includes("txindex") || msg.includes("transaction index") || msg.includes("utxoindex") || msg.includes("utxo index") || msg.includes("index is not enabled")) {
        return new RpcIndexError({ method: context.method, index: msg.includes("utxo") ? "utxoindex" : "txindex", cause: error });
     }
  }

  if (msg.includes("not found") || code === -32601 || msg.includes("no such") || msg.includes("does not exist") || msg.includes("entry not found")) {
    return new RpcNotFoundError(((error instanceof Error) ? error.message : String(error)), code);
  }

  if (msg.includes("econnrefused") || msg.includes("timeout") || msg.includes("network") || msg.includes("connection closed")) {
    return new RpcConnectionError(((error instanceof Error) ? error.message : String(error)), code);
  }

  if (msg.includes("parse error") || msg.includes("invalid request") || msg.includes("protocol")) {
    return new RpcProtocolError(((error instanceof Error) ? error.message : String(error)), code);
  }

  return new RpcError(((error instanceof Error) ? error.message : String(error)), code, undefined, true);
}
