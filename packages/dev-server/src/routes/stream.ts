import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { coreEvents } from "@hardkas/core";
import { artifactFileNotices } from "../stream.js";
import { streamClosed, sleepUnlessClosed } from "../sse-close.js";

export const streamRoutes = new Hono();

streamRoutes.get("/artifacts/stream", async (c) => {
  const typeFilter = c.req.query("type");
  const lineageFilter = c.req.query("lineage");
  const replayFilter = c.req.query("replay");

  return streamSSE(c, async (stream) => {
    // FOLLOWUP-CHECK 2026-12-02 (4g): the stream ends when its client is gone (see sse-close.ts). It waited for a ping
    // write to throw, which hono's write never does: a client that left kept both subscriptions forever.
    const { closed, release } = streamClosed(stream, c.req.raw.signal);

    // Send an initial connected event
    await stream.writeSSE({
      event: "connected",
      data: JSON.stringify({
        message: "Observational stream connected. Artifacts filesystem is canonical."
      })
    });

    // The same stream envelope for the two sources: a formal `artifact.written` event emitted in this process (its
    // payload is {artifactId, path}) and the watcher's notice of an artifact file on disk (the parsed artifact).
    const forward = async (payload: any) => {
      if (stream.aborted || !payload) return;

      if (typeFilter && payload.schema !== typeFilter && payload.kind !== typeFilter)
        return;
      if (lineageFilter === "true" && !payload.lineage) return;

      const parentArtifactIds =
        payload.parents ||
        (payload.lineage?.parentArtifactId ? [payload.lineage.parentArtifactId] : []);
      const stableEnvelope = {
        type: payload.schema || payload.kind || "artifact",
        artifactId: payload.artifactId || payload.txId || payload.id,
        parentArtifactIds,
        timestamp: payload.createdAt || new Date().toISOString(),
        status: "created",
        meta: {
          network: "local",
          warnings: [
            "Missed stream events must be recovered by fetching from /api/artifacts"
          ]
        },
        data: payload
      };

      await stream.writeSSE({
        event: "artifact",
        data: JSON.stringify(stableEnvelope)
      });
    };

    const listener = async (eventEnv: any) => {
      if (eventEnv.kind === "artifact.written") await forward(eventEnv.payload);
    };

    // Both return an unsubscribe function
    const unsubscribe = coreEvents.on(listener);
    // EVENT-LEDGER-2 (EVENT-EMISSION-1): the watcher no longer puts a fake envelope on the core bus; its notices come here
    const unsubscribeNotices = artifactFileNotices.subscribe((notice) => {
      void forward(notice.artifact);
    });

    // Keep alive until the client is gone
    try {
      while (!stream.aborted) {
        await sleepUnlessClosed(closed, 15000);
        if (stream.aborted) break;
        await stream.writeSSE({ event: "ping", data: "ping" });
      }
    } finally {
      unsubscribe();
      unsubscribeNotices();
      release();
    }
  });
});
