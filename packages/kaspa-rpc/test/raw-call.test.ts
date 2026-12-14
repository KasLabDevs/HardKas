import { describe, it, expect, afterEach } from "vitest";
import net from "node:net";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import { rawWrpcJsonCall, RawWrpcCallError, RAW_RPC_METHOD_NAME } from "../src/index.js";

// RPC-RAW-CALL-1: one wRPC JSON request by any method name. The node here is a loopback stand-in that speaks the same
// framing (`{ id, method, params }` in; `{ id, method, params }` or `{ id, error }` out): no real node is started.

type OnRequest = (socket: ServerSocket, request: any) => void;

/**
 * How the stand-in answers the question a raw call asks first (A18-2: `getServerInfo`, id 0): a network name it says it
 * serves, or a way of not saying one.
 */
type Identity = string | { readonly answer: unknown } | "error" | "close" | "silent";

const servers: WebSocketServer[] = [];

/** `requests` holds the caller's requests only; the identity question each call asks first is in `identityRequests`. */
async function standIn(
  onRequest: OnRequest,
  identity: Identity = "simnet"
): Promise<{ url: string; requests: any[]; identityRequests: any[]; connections: () => number }> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const requests: any[] = [];
  const identityRequests: any[] = [];
  let connections = 0;
  server.on("connection", (socket) => {
    connections++;
    socket.on("message", (data) => {
      const request = JSON.parse(String(data));
      if (request.id === 0) {
        identityRequests.push(request);
        if (identity === "silent") return;
        if (identity === "close") return void socket.close();
        if (identity === "error") return void socket.send(JSON.stringify({ id: 0, error: { message: "not allowed" } }));
        const params = typeof identity === "string" ? { networkId: identity, isSynced: true } : identity.answer;
        return void socket.send(JSON.stringify({ id: 0, method: "getServerInfo", params }));
      }
      requests.push(request);
      onRequest(socket, request);
    });
  });
  return { url: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}`, requests, identityRequests, connections: () => connections };
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", () => resolve()));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

async function failure(call: Promise<unknown>): Promise<RawWrpcCallError> {
  const error = await call.then(
    () => undefined,
    (e) => e
  );
  expect(error).toBeInstanceOf(RawWrpcCallError);
  return error as RawWrpcCallError;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("RPC-RAW-CALL-1 · rawWrpcJsonCall", () => {
  it("sends the method name and the params as they are and returns the answer's params", async () => {
    const node = await standIn((socket, request) => {
      socket.send(JSON.stringify({ method: "someNotification", params: { ignored: true } })); // a notification first
      socket.send(JSON.stringify({ id: request.id, method: request.method, params: { answer: 42, echo: request.params } }));
    });
    const res = await rawWrpcJsonCall(node.url, "getFalconThing", { address: "kaspasim:x", deep: { n: 1 } });
    expect(node.requests).toEqual([{ id: 1, method: "getFalconThing", params: { address: "kaspasim:x", deep: { n: 1 } } }]);
    expect(res).toEqual({ method: "getFalconThing", result: { answer: 42, echo: { address: "kaspasim:x", deep: { n: 1 } } } });
    // A18-2: the node was asked which network it serves first, once, on the same connection
    expect(node.identityRequests).toEqual([{ id: 0, method: "getServerInfo", params: {} }]);
    expect(node.connections()).toBe(1);
  });

  it("sends `{}` when no params are given", async () => {
    const node = await standIn((socket, request) => socket.send(JSON.stringify({ id: request.id, method: request.method, params: {} })));
    await rawWrpcJsonCall(node.url, "getServerInfo");
    expect(node.requests[0].params).toEqual({});
  });

  it("an error answer is RPC_RAW_CALL_ERROR with the node's own text (object or string)", async () => {
    const asObject = await standIn((socket, request) => socket.send(JSON.stringify({ id: request.id, error: { message: "address has the wrong prefix" } })));
    const e1 = await failure(rawWrpcJsonCall(asObject.url, "getBalanceByAddress", { address: "x" }));
    expect(e1.code).toBe("RPC_RAW_CALL_ERROR");
    expect(e1.message).toContain("address has the wrong prefix");

    const asString = await standIn((socket, request) => socket.send(JSON.stringify({ id: request.id, error: "not today" })));
    const e2 = await failure(rawWrpcJsonCall(asString.url, "getBalanceByAddress"));
    expect(e2.code).toBe("RPC_RAW_CALL_ERROR");
    expect(e2.message).toContain("not today");
  });

  it("a node that closes the connection without answering is RPC_RAW_CALL_UNKNOWN_METHOD", async () => {
    const node = await standIn((socket) => socket.close());
    const e = await failure(rawWrpcJsonCall(node.url, "noSuchMethod"));
    expect(e.code).toBe("RPC_RAW_CALL_UNKNOWN_METHOD");
    expect(e.message).toContain("noSuchMethod");
    expect(node.requests).toEqual([{ id: 1, method: "noSuchMethod", params: {} }]);
  });

  it("a node that never answers is RPC_RAW_CALL_TIMEOUT after the given time", async () => {
    const node = await standIn(() => undefined);
    const started = Date.now();
    const e = await failure(rawWrpcJsonCall(node.url, "getServerInfo", {}, 250));
    expect(e.code).toBe("RPC_RAW_CALL_TIMEOUT");
    expect(e.message).toContain("250 ms");
    expect(e.message).not.toContain("was not sent");
    expect(node.requests).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(5000);

    // it does not even say which network it serves: the same code, and the request never left
    const mute = await standIn(() => undefined, "silent");
    const e2 = await failure(rawWrpcJsonCall(mute.url, "submitTransaction", { transaction: {} }, 250));
    expect(e2.code).toBe("RPC_RAW_CALL_TIMEOUT");
    expect(e2.message).toContain("submitTransaction was not sent");
    expect(mute.requests).toEqual([]);
  });

  // A18-2 (audit of 2026-12-12): the function is exported, so the rule is its own and not only `hardkas rpc call`'s
  it("a node that says mainnet is sent nothing but the question, whatever the method", async () => {
    for (const network of ["mainnet", "kaspa-mainnet", "Mainnet"]) {
      const node = await standIn((socket, request) => socket.send(JSON.stringify({ id: request.id, method: request.method, params: { accepted: true } })), network);
      for (const method of ["submitTransaction", "submitTransactionReplacement", "submitBlock", "getBalanceByAddress", "getFalconThing"]) {
        const e = await failure(rawWrpcJsonCall(node.url, method, { transaction: { version: 0 } }));
        expect(e.code, `${network} ${method}`).toBe("RPC_RAW_CALL_MAINNET_REFUSED");
        expect(e.message).toContain(`${method} was not sent`);
      }
      expect(node.requests, network).toEqual([]);
      expect(node.identityRequests).toHaveLength(5);
    }
  });

  it("a node that does not say which network it serves is sent nothing else (RPC_RAW_CALL_NODE_UNIDENTIFIED)", async () => {
    const silences: Identity[] = [{ answer: {} }, { answer: { networkId: "" } }, { answer: { networkId: 7 } }, { answer: null }, { answer: "mainnet" }, "error", "close"];
    for (const identity of silences) {
      const node = await standIn((socket, request) => socket.send(JSON.stringify({ id: request.id, method: request.method, params: {} })), identity);
      const e = await failure(rawWrpcJsonCall(node.url, "submitTransaction", { transaction: {} }));
      expect(e.code, JSON.stringify(identity)).toBe("RPC_RAW_CALL_NODE_UNIDENTIFIED");
      expect(e.message).toContain("submitTransaction was not sent");
      expect(node.requests, JSON.stringify(identity)).toEqual([]);
    }
  });

  it("an answer to another id is not the node's identity: nothing is sent on its word", async () => {
    // the stand-in answers the question with a notification-shaped message and with the request's future id
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    servers.push(server);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const seen: any[] = [];
    server.on("connection", (socket) =>
      socket.on("message", (data) => {
        seen.push(JSON.parse(String(data)));
        socket.send(JSON.stringify({ method: "getServerInfo", params: { networkId: "simnet" } }));
        socket.send(JSON.stringify({ id: 1, method: "getServerInfo", params: { networkId: "simnet" } }));
      })
    );
    const e = await failure(rawWrpcJsonCall(`ws://127.0.0.1:${(server.address() as net.AddressInfo).port}`, "submitTransaction", {}, 300));
    expect(e.code).toBe("RPC_RAW_CALL_TIMEOUT");
    expect(seen).toEqual([{ id: 0, method: "getServerInfo", params: {} }]);
  });

  it("an endpoint that is neither this computer's nor encrypted is refused before any connection", async () => {
    for (const url of ["ws://node.example.org:18210", "ws://10.0.0.7:18210", "ws://192.168.1.20:16210"]) {
      const error: any = await rawWrpcJsonCall(url, "getServerInfo", {}, 500).then(
        () => undefined,
        (e) => e
      );
      expect(error?.code, url).toBe("INSECURE_TRANSPORT_FORBIDDEN");
    }
  });

  it("nothing listening is RPC_RAW_CALL_CONNECTION_FAILED", async () => {
    const e = await failure(rawWrpcJsonCall(`ws://127.0.0.1:${await freePort()}`, "getServerInfo", {}, 3000));
    expect(e.code).toBe("RPC_RAW_CALL_CONNECTION_FAILED");
  });

  it("a name that is not a method name is refused before any connection", async () => {
    const node = await standIn(() => undefined);
    for (const bad of ["", "GetServerInfo", "get-server-info", "get server", "get.info", "1get", "a".repeat(129), 'x","params":{}']) {
      expect(RAW_RPC_METHOD_NAME.test(bad), bad).toBe(false);
      const e = await failure(rawWrpcJsonCall(node.url, bad));
      expect(e.code).toBe("RPC_RAW_CALL_ERROR");
    }
    expect(node.connections()).toBe(0);
    expect(RAW_RPC_METHOD_NAME.test("getServerInfo")).toBe(true);
    expect(RAW_RPC_METHOD_NAME.test("getUtxosByAddresses2")).toBe(true);
  });
});
