/**
 * FOLLOWUP-CHECK 2026-12-02 (4g) · how an SSE stream knows its client is gone: hono marks the stream aborted when the
 * response is cancelled (`stream.onAbort`), and the request's own signal counts too. `closed` resolves once either
 * happens. The stream handlers waited on a write error (hono's write never throws) or on the request signal only (a
 * cancelled response never aborts it), so a client that left kept its subscriptions and a keep-alive timer forever.
 * Internal to the dev-server (not re-exported by its index).
 */
export function streamClosed(
  stream: { aborted: boolean; abort(): void; onAbort(listener: () => void): void },
  signal: AbortSignal
): { closed: Promise<void>; release(): void } {
  let wake: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const onSignal = () => stream.abort();
  stream.onAbort(() => wake());
  signal.addEventListener("abort", onSignal, { once: true });
  if (signal.aborted) stream.abort();
  if (stream.aborted) wake();
  return { closed, release: () => signal.removeEventListener("abort", onSignal) };
}

/** Waits `ms`, or less if the stream closes first (the timer is cleared either way). */
export async function sleepUnlessClosed(closed: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([closed, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  } finally {
    clearTimeout(timer);
  }
}
