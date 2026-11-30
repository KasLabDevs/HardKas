import {
  HardkasError,
  assertMainnetConnectionsDisabled,
  assertMainnetTransactionsDisabled,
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
 * and Node 22+ (`rusty-kaspad --rpclisten-json`). Enforces `MAINNET_CONNECTION_DISABLED`,
 * `NODE-NETWORK-IDENTITY-1` (a node that does not say its network is refused: NODE_NETWORK_UNKNOWN), and, before a
 * broadcast, `NODE_NOT_SYNCED` and `MAINNET_BROADCAST_DISABLED`; see `submitTransaction` for what a broadcast returns.
 */
export class MobileKaspaRpcClient implements PsktUtxoSource {
  readonly endpoint: string;
  readonly expectedNetworkId?: string | undefined;
  private readonly WebSocketCtor?: WebSocketConstructorLike | undefined;
  private readonly requestTimeoutMs: number;
  private socket: WebSocketLike | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpcCall>();
  private serverInfo: any;

  constructor(endpoint: string, options: MobileKaspaRpcClientOptions = {}) {
    this.endpoint = toWsUrl(endpoint);
    this.expectedNetworkId = options.expectedNetworkId?.trim();
    this.WebSocketCtor = options.WebSocketImpl;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  isConnected(): boolean {
    return this.socket !== undefined && this.socket.readyState === 1;
  }

  async connect(): Promise<void> {
    if (this.expectedNetworkId) {
      assertMainnetConnectionsDisabled([this.expectedNetworkId], "MobileKaspaRpcClient.connect");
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

    this.socket = ws;
    ws.onmessage = (ev) => {
      this.handleMessage(decodeWsMessageData(ev.data));
    };
    ws.onclose = () => {
      this.failAllPending("WebSocket connection closed");
      this.socket = undefined;
    };
    ws.onerror = () => {
      this.failAllPending("WebSocket transport error");
    };

    try {
      const info = await this.getServerInfo();
      const reportedNet = normalizeNetworkName(info?.networkId);
      assertMainnetConnectionsDisabled(
        [reportedNet, this.expectedNetworkId],
        "MobileKaspaRpcClient.connect"
      );
      // FORENSIC 2026-11-27 · TX-10 (NODE-NETWORK-IDENTITY-1): a node that does not say its network is not used
      if (!reportedNet) {
        throw new HardkasError(
          "NODE_NETWORK_UNKNOWN",
          redactUrlCredentialsInText(`The node at ${this.endpoint} does not say which network it is on; it is not used`)
        );
      }
      if (isMainnetNetworkId(reportedNet)) {
        throw new HardkasError(
          "MAINNET_CONNECTION_DISABLED",
          "Connected node reports mainnet, which is blocked in HardKAS 1.0.1"
        );
      }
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
    } catch (e) {
      await this.close();
      throw e;
    }
  }

  async close(): Promise<void> {
    this.failAllPending("Mobile RPC client closed");
    const sock = this.socket;
    this.socket = undefined;
    this.serverInfo = undefined;
    if (sock) {
      try {
        if (sock.readyState === 0 || sock.readyState === 1) {
          sock.close(1000, "Client closing");
        }
      } catch {
        // ignore close errors
      }
    }
  }

  private failAllPending(reason: string): void {
    const clean = redactUrlCredentialsInText(reason);
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new HardkasError("RPC_CONNECTION_CLOSED", clean));
      this.pending.delete(id);
    }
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

  async call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const sock = this.socket;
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
    assertMainnetTransactionsDisabled(
      "broadcast",
      [this.expectedNetworkId, this.serverInfo?.networkId, reportedNet],
      "MobileKaspaRpcClient.submitTransaction"
    );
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
      res = await this.call<any>("submitTransaction", {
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
