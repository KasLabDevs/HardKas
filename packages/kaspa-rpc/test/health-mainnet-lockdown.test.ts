import { describe, it, expect, afterAll } from "vitest";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { checkKaspaRpcHealth, waitForKaspaRpcReady } from "../src/health";

// -----------------------------------------------------------------------------
// MAINNET TOTAL LOCKDOWN · lockdown oracle O7. `checkKaspaRpcHealth` had no network parameter: a caller that knew the URL was
// mainnet could not avoid the identity exchange (one connection, getServerInfo). With `expectedNetworkId` a mainnet
// network (any spelling) is refused before any connection, and `waitForKaspaRpcReady` returns that refusal at once
// instead of polling to `maxWaitMs` (waiting cannot change a refusal). The "node" is a loopback socket that counts
// connections; nothing else is contacted.
// -----------------------------------------------------------------------------

const servers: net.Server[] = [];
afterAll(async () => {
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
});

async function counter(): Promise<{ url: (scheme: string) => string; connections: () => number }> {
  let n = 0;
  const server = net.createServer((socket) => {
    n += 1;
    socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  return { url: (scheme) => `${scheme}://127.0.0.1:${port}`, connections: () => n };
}

describe("PHASE 1 MAINNET READS · health check enforces TLS on remote public endpoints and allows loopback / wss reads", () => {
  for (const scheme of ["ws", "http"]) {
    it(`${scheme}: non-loopback plaintext public endpoint with expectedNetworkId mainnet is refused (INSECURE_TRANSPORT_FORBIDDEN)`, async () => {
      for (const spelling of ["mainnet", "kaspa", "mainnet-1", "kaspa-mainnet", "MAINNET"]) {
        const r = await checkKaspaRpcHealth({ url: `${scheme}://mainnet.example.invalid:16110`, expectedNetworkId: spelling, timeoutMs: 1000 });
        expect(r.ready, JSON.stringify(r)).toBe(false);
        expect(`${r.error ?? ""} ${r.lastError ?? ""}`, JSON.stringify(r)).toMatch(/INSECURE_TRANSPORT_FORBIDDEN/);
      }
    });

    it(`${scheme}: loopback mainnet check connects in Phase 1 when expectedNetworkId is mainnet`, async () => {
      const c = await counter();
      const r = await checkKaspaRpcHealth({ url: c.url(scheme), expectedNetworkId: "mainnet", timeoutMs: 1000 });
      expect(r.ready).toBe(false);
      expect(c.connections()).toBeGreaterThan(0);
    });

    it(`${scheme}: waitForKaspaRpcReady returns immediately on INSECURE_TRANSPORT_FORBIDDEN without polling`, async () => {
      const started = Date.now();
      const r = await waitForKaspaRpcReady({ url: `${scheme}://mainnet.example.invalid:16110`, expectedNetworkId: "mainnet", intervalMs: 250, maxWaitMs: 30_000, timeoutMs: 1000 });
      expect(Date.now() - started, JSON.stringify(r)).toBeLessThan(5_000);
      expect(r.ready, JSON.stringify(r)).toBe(false);
      expect(`${r.error ?? ""} ${r.lastError ?? ""}`, JSON.stringify(r)).toMatch(/INSECURE_TRANSPORT_FORBIDDEN/);
    });
  }

  it("control: without a mainnet network the check does connect (the counter sees it)", async () => {
    const c = await counter();
    const r = await checkKaspaRpcHealth({ url: c.url("ws"), expectedNetworkId: "simnet", timeoutMs: 1000 });
    expect(r.ready).toBe(false);
    expect(c.connections()).toBeGreaterThan(0);
  });
});
