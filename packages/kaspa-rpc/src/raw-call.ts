// RPC-RAW-CALL-1: one wRPC JSON request by ANY method name, outside the official client.
//
// The official kaspa-wasm RpcClient only knows the methods of the release it was built with. A custom rusty-kaspa build
// (someone's branch or fork) can add methods that client has never heard of; this sends the name as it is, in the
// node's own wRPC JSON framing (`{ id, method, params }` in, `{ id, method, params }` or `{ id, error }` out).
//
// A18-2 (audit of 2026-12-12): it is exported, so it keeps two rules of its own, whoever calls it and whatever the
// method (a name the node may spell for a broadcast included):
//  - the node is asked which network it serves on the same connection, before the caller's request, and a node that
//    says mainnet — or does not say — is sent nothing else (RPC_RAW_CALL_MAINNET_REFUSED, RPC_RAW_CALL_NODE_UNIDENTIFIED):
//    HardKAS sends to mainnet through one route only, `sdk.tx.send(signed, { confirm: "terminal" })`;
//  - the endpoint is this computer's (loopback) or encrypted (wss://): refused before any connection otherwise
//    (INSECURE_TRANSPORT_FORBIDDEN).
// The caller still decides where it is used (`hardkas rpc call` allows it only on the managed localnet when it runs a
// custom node, never on the official one or a public network).

import { createRequire } from "node:module";
import { assertSecureEndpointTransport, isMainnetNetworkId } from "@hardkas/core";

// the `ws` package, as node-websocket-compat loads it (Node's built-in WebSocket aborts at process.exit on Windows)
const WebSocket: any = createRequire(import.meta.url)("ws").WebSocket;

/** A method name as rusty-kaspa spells them on the wire (camelCase): letters and digits, starting lowercase. */
export const RAW_RPC_METHOD_NAME = /^[a-z][A-Za-z0-9]{0,127}$/;

export interface RawWrpcCallResult {
  readonly method: string;
  /** What the node answered (the response's `params`). */
  readonly result: unknown;
}

/**
 * A raw call that failed: the node answered an error, closed the connection (it does not know the method), timed out,
 * said it serves mainnet or did not say which network it serves (in those two cases the request was not sent).
 */
export class RawWrpcCallError extends Error {
  constructor(
    message: string,
    readonly code:
      | "RPC_RAW_CALL_ERROR"
      | "RPC_RAW_CALL_UNKNOWN_METHOD"
      | "RPC_RAW_CALL_TIMEOUT"
      | "RPC_RAW_CALL_CONNECTION_FAILED"
      | "RPC_RAW_CALL_MAINNET_REFUSED"
      | "RPC_RAW_CALL_NODE_UNIDENTIFIED"
  ) {
    super(message);
    this.name = "RawWrpcCallError";
  }
}

// the ids of the two requests of one call: the node's identity first, then the caller's request
const IDENTITY_ID = 0;
const REQUEST_ID = 1;

export async function rawWrpcJsonCall(url: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<RawWrpcCallResult> {
  if (!RAW_RPC_METHOD_NAME.test(method)) {
    throw new RawWrpcCallError(`'${method}' is not an RPC method name (letters and digits, camelCase, e.g. getServerInfo)`, "RPC_RAW_CALL_ERROR");
  }
  // A18-2: this computer's node, or an encrypted connection; decided before anything is opened
  assertSecureEndpointTransport(url, { requireTls: true, context: "raw RPC call endpoint" });
  return new Promise<RawWrpcCallResult>((resolve, reject) => {
    let settled = false;
    let opened = false;
    // A18-2: whether the node said, on this connection, that it serves a network other than mainnet
    let identified = false;
    const ws = new WebSocket(url, { handshakeTimeout: timeoutMs });
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      fn();
    };
    const notSent = `${method} was not sent`;
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(
            new RawWrpcCallError(
              identified
                ? `${method}: no answer from ${url} within ${timeoutMs} ms`
                : `${method}: no answer from ${url} within ${timeoutMs} ms (it did not say which network it serves; ${notSent})`,
              "RPC_RAW_CALL_TIMEOUT"
            )
          )
        ),
      timeoutMs
    );
    ws.on("open", () => {
      opened = true;
      ws.send(JSON.stringify({ id: IDENTITY_ID, method: "getServerInfo", params: {} }));
    });
    ws.on("message", (data: unknown) => {
      let msg: any;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return; // not ours
      }
      if (!identified) {
        if (msg?.id !== IDENTITY_ID) return; // a notification
        const info = msg.error ? undefined : (msg.params ?? msg.result);
        const network = info && typeof info === "object" ? (info as { networkId?: unknown }).networkId : undefined;
        if (typeof network !== "string" || network.trim() === "") {
          finish(() => reject(new RawWrpcCallError(`the node at ${url} did not say which network it serves (getServerInfo); ${notSent}`, "RPC_RAW_CALL_NODE_UNIDENTIFIED")));
          return;
        }
        if (isMainnetNetworkId(network)) {
          finish(() =>
            reject(
              new RawWrpcCallError(
                `the node at ${url} says it serves ${network}: a raw call is never made to a mainnet node (HardKAS reads mainnet with its typed clients and sends there only through \`hardkas tx send\`); ${notSent}`,
                "RPC_RAW_CALL_MAINNET_REFUSED"
              )
            )
          );
          return;
        }
        identified = true;
        ws.send(JSON.stringify({ id: REQUEST_ID, method, params }));
        return;
      }
      if (msg?.id !== REQUEST_ID) return; // a notification
      if (msg.error) {
        const text = typeof msg.error === "string" ? msg.error : (msg.error.message ?? JSON.stringify(msg.error));
        finish(() => reject(new RawWrpcCallError(`${method}: the node answered an error: ${text}`, "RPC_RAW_CALL_ERROR")));
        return;
      }
      finish(() => resolve({ method, result: msg.params ?? msg.result ?? null }));
    });
    ws.on("close", () => {
      // rusty-kaspa drops the connection when it cannot read the request: most often a method it does not have
      finish(() =>
        reject(
          !opened
            ? new RawWrpcCallError(`could not connect to ${url}`, "RPC_RAW_CALL_CONNECTION_FAILED")
            : !identified
              ? new RawWrpcCallError(`the node at ${url} closed the connection when asked which network it serves (getServerInfo); ${notSent}`, "RPC_RAW_CALL_NODE_UNIDENTIFIED")
              : new RawWrpcCallError(`${method}: the node closed the connection without answering (it most likely has no such method, or could not read the params)`, "RPC_RAW_CALL_UNKNOWN_METHOD")
        )
      );
    });
    ws.on("error", (e: Error) => finish(() => reject(new RawWrpcCallError(`${method}: ${e.message || `could not connect to ${url}`}`, opened ? "RPC_RAW_CALL_ERROR" : "RPC_RAW_CALL_CONNECTION_FAILED"))));
  });
}
