// REMED-CLOSE: a workspace of its own (HARDKAS_ROOT), never the repository root's .hardkas — imported first
import "./helpers/isolated-root.js";
import { describe, it, expect } from "vitest";
import { createDevServer } from "../src/server.js";
import { devServerEmitter, artifactFileNotices } from "../src/stream.js";

// FOLLOWUP-CHECK 2026-12-02 (4g). The dev-server advertised GET /api/stream (its index, its startup line, the ?token=
// rule) but mounted only the artifact stream, at /api/artifacts/stream: /api/stream answered 404. It is mounted now (the
// dev-server's own events). Both SSE streams also end when their client goes: they waited for a write error, which
// hono's write never raises, or for the request signal, which a cancelled response never aborts, so every client that
// left kept its subscriptions (and a keep-alive timer) for the life of the server.

const PORT = 7423;
const host = `localhost:${PORT}`;
const server = createDevServer({ port: PORT, host: "localhost" });
const auth = { host, Authorization: `Bearer ${(server as any).token}` };
const decoder = new TextDecoder();

/** Reads the stream until `pattern` shows up (or 5 s pass). */
async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, pattern: RegExp): Promise<string> {
  let text = "";
  const deadline = Date.now() + 5000;
  while (!pattern.test(text) && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}
const settle = () => new Promise((r) => setTimeout(r, 50));

describe("FOLLOWUP-CHECK 2026-12-02 (4g) · the advertised SSE streams answer and let go of a client that left", () => {
  it("SR-1: the index advertises both streams", async () => {
    const res = await server.app.request("/", { headers: auth });
    const body: any = await res.json();
    expect(body.endpoints).toMatchObject({ stream: "/api/stream", artifactStream: "/api/artifacts/stream" });
  });

  it("SR-2: GET /api/stream is the dev-server's event stream (it was 404); its subscription ends with the client", async () => {
    const before = devServerEmitter.listeners.length;
    const res = await server.app.request("/api/stream", { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = res.body!.getReader();
    expect(await readUntil(reader, /event: heartbeat/)).toMatch(/event: heartbeat/);
    expect(devServerEmitter.listeners.length).toBe(before + 1);
    devServerEmitter.emit("followup-4g", { ok: true });
    const next = await readUntil(reader, /event: followup-4g/);
    expect(next).toMatch(/event: followup-4g/);
    expect(next).toMatch(/"ok":true/);
    await reader.cancel();
    await settle();
    expect(devServerEmitter.listeners.length, "the subscription of a client that left").toBe(before);
  });

  it("SR-3: GET /api/artifacts/stream lets go of its subscriptions when the client leaves (they stayed forever)", async () => {
    const before = artifactFileNotices.listeners.length;
    const res = await server.app.request("/api/artifacts/stream", { headers: auth });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    expect(await readUntil(reader, /event: connected/)).toMatch(/event: connected/);
    await settle(); // it subscribes right after the connected event
    expect(artifactFileNotices.listeners.length).toBe(before + 1);
    await reader.cancel();
    await settle();
    expect(artifactFileNotices.listeners.length, "the subscription of a client that left").toBe(before);
  });

  it("SR-4: /api/stream still needs the token", async () => {
    const res = await server.app.request("/api/stream", { headers: { host } });
    expect(res.status).toBe(401);
    await res.body?.cancel().catch(() => {});
  });
});
