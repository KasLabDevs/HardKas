import {
  HardkasError,
  MAINNET_CONNECTION_DISABLED,
  assertMainnetConnectionsDisabled,
  assertMainnetTransactionsDisabled,
  assertSecureEndpointTransport,
  assertValidNodeEndpoint,
  computeKaspaTransactionId,
  isMainnetNetworkId,
  redactUrlCredentialsInText,
  type PortableTxForId
} from "@hardkas/core/portable";
import { parseLosslessJson, stringifyLosslessJson, toPskbScriptPublicKeyHex } from "../pskt/pskb.js";
import type { PsktUtxoSource } from "../pskt/input-verification.js";

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
}

export type WebSocketConstructorLike = new (url: string) => WebSocketLike;

export interface MobileKaspaRpcClientOptions {
  readonly expectedNetworkId?: string | undefined;
  readonly WebSocketImpl?: WebSocketConstructorLike | undefined;
  readonly requestTimeoutMs?: number | undefined;
  /** MB-06: explicitly allow plaintext ws:// / http:// on remote public network hosts (default: wss:// TLS required). */
  readonly allowInsecureTransport?: boolean | undefined;
  /** MB-15: maximum incoming RPC message size in bytes (default: 100 MiB). */
  readonly maxResponseBytes?: number | undefined;
}

const DEFAULT_MOBILE_MAX_RESPONSE_BYTES = 100 * 1024 * 1024;
const DIRECT_BROADCAST_METHOD = /^submitTransaction(?:Replacement)?(?:Request)?$/i;
const DIRECT_BLOCK_METHOD = /^submitBlock(?:Request)?$/i;

/**
 * A socket this client is done with (closed by `close()`, or refused at the handshake) must not act on the client
 * afterwards. Its close event can arrive later (the close handshake takes a round trip): with its handlers still in place
 * it failed every request then pending, the next connection's included, and cleared that connection's state. Seen on
 * Linux and macOS CI (2026-12-14): `close()` then `connect()` failed with RPC_CONNECTION_CLOSED. Errors are still
 * swallowed (a Node `ws` socket throws on an 'error' with no listener).
 */
function detachSocketHandlers(sock: WebSocketLike): void {
  sock.onopen = null;
  sock.onmessage = null;
  sock.onclose = null;
  sock.onerror = () => {};
}

function encodedByteLength(data: unknown): number {
  if (typeof data === "string") return new TextEncoder().encode(data).byteLength;
  if (data instanceof Uint8Array) return data.byteLength;
  if (data instanceof ArrayBuffer) return data.byteLength;
  return new TextEncoder().encode(String(data ?? "")).byteLength;
}

export interface MobileUtxoEntry {
  readonly address: string;
  readonly outpoint: {
    readonly transactionId: string;
    readonly index: number;
  };
  readonly amountSompi: string;
  readonly utxoEntry: {
    readonly amount: string;
    readonly blockDaaScore: string;
    readonly covenantId: string | null;
    readonly isCoinbase: boolean;
    readonly scriptPublicKey: string | { readonly version?: number; readonly script?: string };
  };
}

interface PendingRpcCall {
  readonly resolve: (value: any) => void;
  readonly reject: (reason?: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function toWsUrl(endpoint: string): string {
  const valid = assertValidNodeEndpoint(endpoint, "mobile RPC endpoint");
  if (/^https:\/\//i.test(valid)) return `wss://${valid.slice("https://".length)}`;
  if (/^http:\/\//i.test(valid)) return `ws://${valid.slice("http://".length)}`;
  if (/^wss?:\/\//i.test(valid)) return valid;
  return `ws://${valid}`;
}

function normalizeNetworkName(networkId: unknown): string {
  const raw = String(networkId ?? "").trim().toLowerCase();
  if (raw === "testnet") return "testnet-10";
  return raw;
}

function decodeWsMessageData(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
  return String(data ?? "");
}

function normalizeRpcUtxoSpk(raw: unknown): string | { readonly version?: number; readonly script?: string } {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as { version?: unknown; script?: unknown; scriptPublicKey?: unknown };
    return {
      version: Number(obj.version ?? 0),
      script: String(obj.script ?? obj.scriptPublicKey ?? "").toLowerCase()
    };
  }
  return "";
}

function formatTransactionForWrpc(tx: Record<string, any>): Record<string, any> {
  return {
    version: Number(tx.version ?? 0),
    inputs: (tx.inputs ?? []).map((inp: any) => ({
      previousOutpoint: {
        transactionId: String(inp.previousOutpoint?.transactionId ?? inp.transactionId ?? "").toLowerCase(),
        index: Number(inp.previousOutpoint?.index ?? inp.index ?? 0)
      },
      signatureScript: String(inp.signatureScript ?? ""),
      sequence: typeof inp.sequence === "bigint" ? inp.sequence : BigInt(String(inp.sequence ?? 0)),
      sigOpCount: Number(inp.sigOpCount ?? 1),
      computeBudget: Number(inp.computeBudget ?? 0),
      verboseData: null
    })),
    outputs: (tx.outputs ?? []).map((out: any) => {
      const value = BigInt(String(out.value ?? out.amount ?? out.amountSompi ?? 0));
      const spk =
        typeof out.scriptPublicKey === "string"
          ? out.scriptPublicKey
          : toPskbScriptPublicKeyHex(out.scriptPublicKey, out.address);
      return {
        value,
        scriptPublicKey: spk,
        covenant: out.covenant ?? null,
        verboseData: null
      };
    }),
    lockTime: typeof tx.lockTime === "bigint" ? tx.lockTime : BigInt(String(tx.lockTime ?? 0)),
    subnetworkId: String(tx.subnetworkId ?? "00".repeat(20)).toLowerCase(),
    gas: typeof tx.gas === "bigint" ? tx.gas : BigInt(String(tx.gas ?? 0)),
    payload: String(tx.payload ?? ""),
    mass: typeof tx.mass === "bigint" ? tx.mass : BigInt(String(tx.mass ?? 0)),
    storageMass: typeof tx.storageMass === "bigint" ? tx.storageMass : BigInt(String(tx.storageMass ?? 0)),
    verboseData: null
  };
}

/** A script public key as the txid hashes it: `{ version, script }`, or the RPC form (2 bytes of version, then the script). */
function txIdScriptOf(raw: unknown): { readonly version: number; readonly script: string } {
  if (raw && typeof raw === "object") {
    const obj = raw as { version?: unknown; script?: unknown; scriptPublicKey?: unknown };
    return { version: Number(obj.version ?? 0), script: String(obj.script ?? obj.scriptPublicKey ?? "").toLowerCase() };
  }
  const hex = String(raw ?? "").toLowerCase();
  return { version: parseInt(hex.slice(0, 4) || "0", 16), script: hex.slice(4) };
}

/** The transaction a caller submits, in the shape `computeKaspaTransactionId` reads. */
function txIdShapeOf(tx: Record<string, any>): PortableTxForId {
  const inputs: any[] = Array.isArray(tx.inputs) ? tx.inputs : [];
  const outputs: any[] = Array.isArray(tx.outputs) ? tx.outputs : [];
  return {
    version: Number(tx.version ?? 0),
    inputs: inputs.map((inp) => ({
      transactionId: String(inp.previousOutpoint?.transactionId ?? inp.transactionId ?? "").toLowerCase(),
      index: Number(inp.previousOutpoint?.index ?? inp.index ?? 0),
      sequence: BigInt(String(inp.sequence ?? 0)),
      sigOpCount: Number(inp.sigOpCount ?? 1)
    })),
    outputs: outputs.map((out) => ({
      value: BigInt(String(out.value ?? out.amount ?? out.amountSompi ?? 0)),
      scriptPublicKey: txIdScriptOf(out.scriptPublicKey),
      ...(out.covenant ? { covenant: out.covenant } : {})
    })),
    lockTime: BigInt(String(tx.lockTime ?? 0)),
    subnetworkId: String(tx.subnetworkId ?? "00".repeat(20)).toLowerCase(),
    gas: BigInt(String(tx.gas ?? 0)),
    payload: String(tx.payload ?? ""),
    signatureScripts: inputs.map((inp) => String(inp.signatureScript ?? ""))
  };
}

const messageOfError = (e: unknown): string =>
  redactUrlCredentialsInText(e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e));

/**
 * Pure W3C `WebSocket` JSON-wRPC client compatible with React Native, Expo, Capacitor, WebViews, PWA,
 * and Node 22+ (`rusty-kaspad --rpclisten-json`). Enforces `MAINNET_CONNECTION_DISABLED` (at connect only while
 * MAINNET_CONNECTIONS_ENABLED is off, on in this build; always once a broadcast found a mainnet node the client was not
 * opened for), `NODE-NETWORK-IDENTITY-1` (a node that does not say its network is refused: NODE_NETWORK_UNKNOWN), and,
 * before a broadcast, `NODE_NOT_SYNCED` and `MAINNET_BROADCAST_DISABLED`; see `submitTransaction` for what a broadcast
 * returns.
 */
export class MobileKaspaRpcClient implements PsktUtxoSource {
  readonly endpoint: string;
  readonly expectedNetworkId?: string | undefined;
  private readonly WebSocketCtor?: WebSocketConstructorLike | undefined;
  private readonly requestTimeoutMs: number;
  private readonly allowInsecureTransport: boolean;
  private readonly maxResponseBytes: number;
  private socket: WebSocketLike | undefined;
  private verified = false;
  private mainnetObserved: string | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpcCall>();
  private serverInfo: any;

  constructor(endpoint: string, options: MobileKaspaRpcClientOptions = {}) {
    this.endpoint = toWsUrl(endpoint);
    // MB-08: non-string expectedNetworkId (such as an object `{ type: "mainnet" }`) is refused instead of coerced
    if (options.expectedNetworkId !== undefined && typeof options.expectedNetworkId !== "string") {
      throw new HardkasError(
        "NODE_NETWORK_UNKNOWN",
        "expectedNetworkId must be a string network id when given. Nothing was connected."
      );
    }
    this.expectedNetworkId = options.expectedNetworkId?.trim();
    this.WebSocketCtor = options.WebSocketImpl;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.allowInsecureTransport = options.allowInsecureTransport === true;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MOBILE_MAX_RESPONSE_BYTES;
  }

  isConnected(): boolean {
    return this.verified && this.socket !== undefined && this.socket.readyState === 1;
  }

  async connect(): Promise<void> {
    if (this.mainnetObserved !== undefined) {
      throw new HardkasError(
        MAINNET_CONNECTION_DISABLED,
        `Connection blocked: node previously reported mainnet (${this.mainnetObserved}).`
      );
    }
    if (this.expectedNetworkId) {
      assertMainnetConnectionsDisabled([this.expectedNetworkId], "MobileKaspaRpcClient.connect");
      assertSecureEndpointTransport(this.endpoint, {
        networkId: this.expectedNetworkId,
        allowInsecureTransport: this.allowInsecureTransport,
        context: "mobile RPC endpoint"
      });
    }
    if (this.isConnected()) return;

    const WsImpl = this.WebSocketCtor ?? (globalThis as { WebSocket?: WebSocketConstructorLike }).WebSocket;
    if (!WsImpl) {
      throw new HardkasError(
        "MOBILE_WEBSOCKET_UNAVAILABLE",
        "No global WebSocket implementation found; pass WebSocketImpl to MobileKaspaRpcClient"
      );
    }

    const ws = await new Promise<WebSocketLike>((resolve, reject) => {
      const sock = new WsImpl(this.endpoint);
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          sock.close();
        } catch {
          // ignore
        }
        reject(
          new HardkasError(
            "RPC_CONNECT_TIMEOUT",
            redactUrlCredentialsInText(`Timed out connecting to ${this.endpoint}`)
          )
        );
      }, this.requestTimeoutMs);

      sock.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(sock);
      };

      sock.onerror = (ev) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const detail = (ev as { message?: string })?.message ?? "WebSocket connection failed";
        reject(
          new HardkasError(
            "RPC_CONNECTION_FAILED",
            redactUrlCredentialsInText(`${detail} (${this.endpoint})`)
          )
        );
      };
    });

    // MB-08: do NOT expose this.socket or verified=true until getServerInfo + network + TLS checks pass
    ws.onmessage = (ev) => {
      const size = encodedByteLength(ev.data);
      if (size > this.maxResponseBytes) {
        this.failAllPendingWithError(
          new HardkasError(
            "RPC_RESPONSE_TOO_LARGE",
            `Mobile RPC response size ${size} bytes exceeded maximum ${this.maxResponseBytes} bytes`
          )
        );
        void this.close();
        return;
      }
      this.handleMessage(decodeWsMessageData(ev.data));
    };
    ws.onclose = () => {
      this.failAllPending("WebSocket connection closed");
      this.socket = undefined;
      this.verified = false;
    };
    ws.onerror = () => {
      this.failAllPending("WebSocket transport error");
    };

    try {
      const info = await this.sendRaw(ws, "getServerInfo", {});
      const reportedNet = normalizeNetworkName(info?.networkId);
      try {
        assertMainnetConnectionsDisabled(
          [reportedNet, this.expectedNetworkId],
          "MobileKaspaRpcClient.connect"
        );
      } catch (e) {
        if (isMainnetNetworkId(reportedNet)) this.mainnetObserved = reportedNet;
        throw e;
      }
      // FORENSIC 2026-11-27 · TX-10 (NODE-NETWORK-IDENTITY-1): a node that does not say its network is not used
      if (!reportedNet) {
        throw new HardkasError(
          "NODE_NETWORK_UNKNOWN",
          redactUrlCredentialsInText(`The node at ${this.endpoint} does not say which network it is on; it is not used`)
        );
      }
      // MB-06: once the node reveals a public network id, require wss:// on non-loopback endpoints
      assertSecureEndpointTransport(this.endpoint, {
        networkId: reportedNet,
        allowInsecureTransport: this.allowInsecureTransport,
        context: "mobile RPC endpoint"
      });
      if (this.expectedNetworkId) {
        const expectedNorm = normalizeNetworkName(this.expectedNetworkId);
        if (reportedNet && expectedNorm && reportedNet !== expectedNorm) {
          throw new HardkasError(
            "NODE_NETWORK_MISMATCH",
            `Expected node on network '${expectedNorm}', but node reported '${reportedNet}'`
          );
        }
      }
      this.serverInfo = info;
      this.socket = ws;
      this.verified = true;
    } catch (e) {
      detachSocketHandlers(ws);
      try {
        ws.close(1000, "Handshake refused");
      } catch {
        // ignore close errors
      }
      await this.close();
      throw e;
    }
  }

  async close(): Promise<void> {
    this.failAllPending("Mobile RPC client closed");
    const sock = this.socket;
    this.socket = undefined;
    this.verified = false;
    this.serverInfo = undefined;
    if (sock) {
      detachSocketHandlers(sock);
      try {
        if (sock.readyState === 0 || sock.readyState === 1) {
          sock.close(1000, "Client closing");
        }
      } catch {
        // ignore close errors
      }
    }
  }

  private failAllPendingWithError(err: HardkasError): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private failAllPending(reason: string): void {
    const clean = redactUrlCredentialsInText(reason);
    this.failAllPendingWithError(new HardkasError("RPC_CONNECTION_CLOSED", clean));
  }

  private handleMessage(raw: string): void {
    let parsed: any;
    try {
      parsed = parseLosslessJson(raw);
    } catch {
      return;
    }
    const id = typeof parsed?.id === "bigint" ? Number(parsed.id) : parsed?.id;
    if (typeof id !== "number") return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);

    if (parsed.error) {
      const msg = redactUrlCredentialsInText(String(parsed.error.message ?? parsed.error));
      entry.reject(
        new HardkasError("RPC_REMOTE_ERROR", msg, {
          metadata: { code: parsed.error.code }
        })
      );
      return;
    }
    entry.resolve(parsed.result !== undefined ? parsed.result : parsed.params);
  }

  private sendRaw<T = any>(sock: WebSocketLike, method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!sock || sock.readyState !== 1) {
      throw new HardkasError("RPC_NOT_CONNECTED", "MobileKaspaRpcClient is not connected");
    }
    const id = this.nextId++;
    const payload = stringifyLosslessJson({ id, method, params });

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HardkasError("RPC_TIMEOUT", `RPC call '${method}' timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        sock.send(payload);
      } catch (e: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new HardkasError("RPC_SEND_FAILED", redactUrlCredentialsInText(e?.message ?? String(e))));
      }
    });
  }

  async call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    // MB-08: never allow bypassing submitTransaction's identity, sync and expected-txid checks via generic call()
    if (DIRECT_BROADCAST_METHOD.test(method.trim())) {
      throw new HardkasError(
        "RPC_DIRECT_BROADCAST_FORBIDDEN",
        `Direct call('${method}') is forbidden: use submitTransaction() so network identity, sync and txid checks apply. Nothing was sent.`
      );
    }
    if (this.mainnetObserved !== undefined) {
      throw new HardkasError(
        MAINNET_CONNECTION_DISABLED,
        `Connection blocked: node previously reported mainnet (${this.mainnetObserved}).`
      );
    }
    // A18-4 (audit of 2026-12-12): no block is handed to a mainnet node (the network this client was opened for, or the
    // one its node named when the connection was verified). HardKAS mines on local networks only.
    if (DIRECT_BLOCK_METHOD.test(method.trim())) {
      const mainnet = [this.expectedNetworkId, this.serverInfo?.networkId].find((n) => isMainnetNetworkId(normalizeNetworkName(n)));
      if (mainnet !== undefined) {
        throw new HardkasError(
          "MAINNET_BROADCAST_DISABLED",
          `Refusing call('${method}') on mainnet: MobileKaspaRpcClient hands no block to a mainnet node. No option lifts this. Nothing was sent.`,
          { metadata: { method, network: String(mainnet) } }
        );
      }
    }
    const sock = this.socket;
    if (!this.verified || !sock || sock.readyState !== 1) {
      throw new HardkasError("RPC_NOT_CONNECTED", "MobileKaspaRpcClient is not connected and verified");
    }
    return this.sendRaw<T>(sock, method, params);
  }

  async getServerInfo(): Promise<any> {
    return this.call("getServerInfo", {});
  }

  async getBlockDagInfo(): Promise<any> {
    return this.call("getBlockDagInfo", {});
  }

  async getFeeEstimate(): Promise<any> {
    return this.call("getFeeEstimate", {});
  }

  async getBalanceByAddress(address: string): Promise<{ balanceSompi: string }> {
    const res = await this.call<any>("getBalanceByAddress", { address });
    return {
      balanceSompi: String(res?.balance ?? 0)
    };
  }

  async getUtxosByAddresses(addresses: readonly string[]): Promise<MobileUtxoEntry[]> {
    const res = await this.call<any>("getUtxosByAddresses", { addresses: [...addresses] });
    const entries = Array.isArray(res?.entries) ? res.entries : [];
    return entries.map((e: any) => {
      const amount = String(e?.utxoEntry?.amount ?? 0);
      return {
        address: String(e?.address ?? ""),
        outpoint: {
          transactionId: String(e?.outpoint?.transactionId ?? "").toLowerCase(),
          index: Number(e?.outpoint?.index ?? 0)
        },
        amountSompi: amount,
        utxoEntry: {
          amount,
          blockDaaScore: String(e?.utxoEntry?.blockDaaScore ?? 0),
          covenantId: e?.utxoEntry?.covenantId ?? null,
          isCoinbase: Boolean(e?.utxoEntry?.isCoinbase ?? false),
          scriptPublicKey: normalizeRpcUtxoSpk(e?.utxoEntry?.scriptPublicKey)
        }
      };
    });
  }

  async getUtxosByAddress(address: string): Promise<MobileUtxoEntry[]> {
    return this.getUtxosByAddresses([address]);
  }

  /**
   * Broadcasts a signed transaction. FORENSIC 2026-11-27 · TX-10: the main send path's rules (RPC-SUBMIT-SAFETY-1,
   * EXPECTED-TXID-1, NODE-NETWORK-IDENTITY-1).
   * - Before anything is sent: the transaction's id is computed (v0 here; a v1 id needs a registered kaspa-wasm, or
   *   `expectedTransactionId`), and the node must say it is on the expected network (the one given, else the one it
   *   said at connect) and that it is synced (NODE_NETWORK_UNKNOWN, NODE_NETWORK_MISMATCH, NODE_NOT_SYNCED). A failure
   *   there, or a request that never left, sent nothing: SUBMIT_NOT_SENT.
   * - After the request left: the answer must name that transaction. An answer that names none or another one, no
   *   answer (a timeout), a connection lost, or "already in the mempool" is TX_SUBMISSION_OUTCOME_UNKNOWN: observe the
   *   txId before any new attempt, since planning and sending again could pay twice. The node's own refusal is
   *   TX_REJECTED.
   * - A v0 payment commits storage mass 0, as the main path's payments do (accepted by rusty-kaspad v2.1.0:
   *   docs/status/tx-version-compatibility.md).
   * - Mainnet: never (MAINNET-ONE-DOOR-1). A mainnet transaction goes out only through `sdk.tx.send` in its terminal
   *   mode (`hardkas tx send`), which checks the plan first and asks the person at the computer's console for that exact
   *   transaction. There is no option that lifts it: `mainnetConfirmed` is not read. MAINNET_BROADCAST_DISABLED, nothing
   *   sent; a client opened for mainnet keeps reading.
   */
  async submitTransaction(
    transaction: Record<string, any>,
    options: { readonly allowOrphan?: boolean; readonly expectedTransactionId?: string } = {}
  ): Promise<{ readonly transactionId: string }> {
    let expected: string;
    try {
      expected = String(options.expectedTransactionId ?? computeKaspaTransactionId(txIdShapeOf(transaction))).toLowerCase();
    } catch (e) {
      throw new HardkasError(
        "SUBMIT_NOT_SENT",
        `Refusing to broadcast: the transaction's id could not be computed (${messageOfError(e)}); pass expectedTransactionId. Nothing was sent.`
      );
    }
    if (!/^[0-9a-f]{64}$/.test(expected)) {
      throw new HardkasError(
        "SUBMIT_NOT_SENT",
        `Refusing to broadcast: expectedTransactionId '${expected.slice(0, 80)}' is not a 64-hex transaction id. Nothing was sent.`
      );
    }

    let info: any;
    try {
      info = await this.getServerInfo();
    } catch (e) {
      throw new HardkasError(
        "SUBMIT_NOT_SENT",
        `Refusing to broadcast ${expected}: the node's state could not be read before sending (${messageOfError(e)}). Nothing was sent.`,
        { metadata: { transactionId: expected } }
      );
    }
    const reportedNet = normalizeNetworkName(info?.networkId);
    const submitNets = [this.expectedNetworkId, this.serverInfo?.networkId, reportedNet];
    try {
      assertMainnetTransactionsDisabled(
        "broadcast",
        submitNets,
        "MobileKaspaRpcClient.submitTransaction"
      );
    } catch (e) {
      // A refused mainnet broadcast (MAINNET_BROADCAST_DISABLED while the switch is off, as in this release, or the read-only
      // rule of `hardkas run` / `hardkas task`, MAINNET_RUN_READ_ONLY) is handled as the refusal below is: a client opened
      // for mainnet keeps reading (mainnet reads are on); one opened for another network does not use that node again.
      // Until 2026-12-13 only MAINNET_RUN_READ_ONLY kept the connection, so with the switch off one refused submit closed a
      // mainnet read client for good (found by the measurement of the read-only release, REVIEW.md 23.3).
      const openedFor = normalizeNetworkName(this.expectedNetworkId ?? this.serverInfo?.networkId);
      const keepsReading = isMainnetNetworkId(openedFor);
      if (isMainnetNetworkId(reportedNet) && !keepsReading) {
        this.mainnetObserved = reportedNet;
        await this.close();
      }
      throw e;
    }
    // MAINNET-ONE-DOOR-1: this client never sends to mainnet, whatever its options say (an option the program sets is not
    // a person's confirmation; the one mainnet route is sdk.tx.send's door).
    if (submitNets.some((n) => isMainnetNetworkId(n))) {
      // A node that turns out to be mainnet under a client opened for another network is not used again (as before);
      // a client opened for mainnet keeps its connection: reading mainnet is allowed.
      const openedFor = normalizeNetworkName(this.expectedNetworkId ?? this.serverInfo?.networkId);
      if (isMainnetNetworkId(reportedNet) && !isMainnetNetworkId(openedFor)) {
        this.mainnetObserved = reportedNet;
        await this.close();
      }
      throw new HardkasError(
        "MAINNET_BROADCAST_DISABLED",
        `Refusing to broadcast ${expected} on mainnet: MobileKaspaRpcClient does not send to mainnet. A mainnet transaction goes out ` +
          "only through `hardkas tx send <signed.json>` (sdk.tx.send in its terminal mode), which checks its plan and asks the person " +
          "at the computer's console for that exact transaction. No option lifts this. Nothing was sent.",
        { metadata: { transactionId: expected, networks: submitNets.filter(Boolean) } }
      );
    }
    if (!reportedNet) {
      throw new HardkasError(
        "NODE_NETWORK_UNKNOWN",
        `Refusing to broadcast ${expected}: the node does not say which network it is on. Nothing was sent.`,
        { metadata: { transactionId: expected } }
      );
    }
    const expectedNet = normalizeNetworkName(this.expectedNetworkId ?? this.serverInfo?.networkId);
    if (expectedNet && reportedNet !== expectedNet) {
      throw new HardkasError(
        "NODE_NETWORK_MISMATCH",
        `Refusing to broadcast ${expected}: expected a node on '${expectedNet}', but the node says '${reportedNet}'. Nothing was sent.`,
        { metadata: { transactionId: expected, expected: expectedNet, reported: reportedNet } }
      );
    }
    if (info?.isSynced !== true) {
      throw new HardkasError(
        "NODE_NOT_SYNCED",
        info?.isSynced === false
          ? `Refusing to broadcast ${expected}: the node reports isSynced=false. Nothing was sent.`
          : `Refusing to broadcast ${expected}: the node does not say whether it is synced. Nothing was sent.`,
        { metadata: { transactionId: expected } }
      );
    }

    let res: any;
    try {
      const sock = this.socket;
      if (!this.verified || !sock || sock.readyState !== 1) {
        throw new HardkasError("RPC_NOT_CONNECTED", "MobileKaspaRpcClient is not connected");
      }
      res = await this.sendRaw<any>(sock, "submitTransaction", {
        transaction: formatTransactionForWrpc(transaction),
        allowOrphan: Boolean(options.allowOrphan)
      });
    } catch (e: any) {
      const code = typeof e?.code === "string" ? e.code : undefined;
      const message = messageOfError(e);
      if (code === "RPC_NOT_CONNECTED" || code === "RPC_SEND_FAILED") {
        throw new HardkasError("SUBMIT_NOT_SENT", `Transaction ${expected} was not sent: ${message}. Nothing was sent.`, {
          metadata: { transactionId: expected }
        });
      }
      if (code === "RPC_REMOTE_ERROR" && !/already|duplicate/i.test(message)) {
        throw new HardkasError("TX_REJECTED", `The node refused transaction ${expected}: ${message}`, {
          metadata: { transactionId: expected, ...(e?.metadata?.code !== undefined ? { nodeCode: String(e.metadata.code) } : {}) }
        });
      }
      throw new HardkasError(
        "TX_SUBMISSION_OUTCOME_UNKNOWN",
        `Transaction ${expected} may or may not have reached the node (${message}). Observe it before any new attempt: ` +
          `planning and sending again could pay twice.`,
        { metadata: { transactionId: expected } }
      );
    }
    const answered = String(res?.transactionId ?? res?.id ?? "").toLowerCase();
    if (answered !== expected) {
      throw new HardkasError(
        "TX_SUBMISSION_OUTCOME_UNKNOWN",
        answered === ""
          ? `The node answered without naming a transaction: whether it accepted ${expected} is unknown. Observe it before any new attempt.`
          : `The node's answer names transaction ${answered}, not ${expected}: whether it accepted ${expected} is unknown. Observe it before any new attempt.`,
        { metadata: { transactionId: expected, ...(answered !== "" ? { answeredTransactionId: answered } : {}) } }
      );
    }
    return { transactionId: expected };
  }
}

export async function connectMobileRpc(
  endpoint: string,
  options: MobileKaspaRpcClientOptions = {}
): Promise<MobileKaspaRpcClient> {
  const client = new MobileKaspaRpcClient(endpoint, options);
  await client.connect();
  return client;
}
