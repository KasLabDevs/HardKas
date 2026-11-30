import { test, expect, beforeAll, afterAll } from "vitest";
import { Hardkas } from "../src/index.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hardkas-observe-"));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("address() localnet -> mempool empty / utxo snapshot valid", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const address = (await hk.accounts.resolve("alice")).address;
  const snapshot = await hk.observe.address({ address, target: "simulated" });
  
  expect(snapshot.address).toBe(address);
  expect(snapshot.mempool.incoming.length).toBe(0);
  expect(snapshot.utxos.length).toBeGreaterThan(0); // Alice has genesis UTXOs in simulator
  expect(snapshot.execution.mode).toBe("simulator");
}, 20000);

test("send payment -> watchAddress emits change", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const toAccount = await hk.accounts.resolve("bob");
  const address = toAccount.address;

  // We don't await this immediately, we start it
  const watchIter = hk.observe.watchAddress({
    address,
    target: "simulated",
    pollIntervalMs: 200,
    artifactPolicy: "changes"
  });

  const plan = await hk.tx.plan({
    from: "alice",
    to: "bob",
    amount: 10,
    network: "simulated"
  });
  const signed = await hk.tx.sign(plan, "alice");
  
  // Wait for the first state: bob's balance before the payment (the simulator funds its dev accounts at genesis)
  const firstState = await watchIter.next();
  const before = firstState.value!.totals.acceptedUtxoSompi;
  expect(typeof before).toBe("bigint");

  // Send
  await hk.tx.send(signed);

  // Wait for the second state (changed): exactly 10 KAS more
  const secondState = await watchIter.next();
  expect(secondState.value?.totals.acceptedUtxoSompi).toBe(before + 1000000000n);

  watchIter.return?.();
}, 20000);

test("same state next poll -> no duplicate artifact", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const toAccount = await hk.accounts.resolve("carol");
  const address = toAccount.address;

  let yields = 0;
  
  const ac = new AbortController();
  
  const watchLoop = async () => {
    for await (const state of hk.observe.watchAddress({
      address,
      target: "simulated",
      pollIntervalMs: 50,
      artifactPolicy: "changes",
      signal: ac.signal
    })) {
      yields++;
    }
  };

  const p = watchLoop();
  
  await new Promise(resolve => setTimeout(resolve, 300));
  ac.abort();
  try { await p; } catch (e) {}

  // Since policy is "changes", it should only yield the first initial state, and then block until change (which never happens) or abort
  expect(yields).toBe(1);
}, 20000);

test("abort signal -> iterator closes cleanly", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const address = (await hk.accounts.resolve("alice")).address;
  const ac = new AbortController();
  
  const iter = hk.observe.watchAddress({ address, target: "simulated", signal: ac.signal });
  
  const p1 = iter.next();
  ac.abort();
  const res = await p1;
  // A read already in flight when the signal fires may still deliver its state; the next step ends the iterator, either
  // as done or with the standard AbortError. It never hangs and never yields another state.
  if (!res.done) {
    const end = await iter.next().then(
      (r) => ({ done: r.done === true, name: undefined as string | undefined }),
      (e: any) => ({ done: false, name: String(e?.name) })
    );
    expect(end.done || end.name === "AbortError", JSON.stringify(end)).toBe(true);
  }
});

test("timeout -> typed OBSERVATION_TIMEOUT", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const address = (await hk.accounts.resolve("alice")).address;

  await expect(hk.observe.waitForAddress({
    address,
    target: "simulated",
    timeoutMs: 100,
    predicate: (s) => s.totals.mempoolIncomingSompi > 0n // Will never happen
  })).rejects.toThrowError(/Timeout/);
});

test("synthetic address + localnet target -> Execution Contract mismatch", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const address = "kaspa:synthetic_123456789";

  try {
     await hk.observe.address({ address, target: "simnet" });
     expect.fail("Should have thrown");
  } catch (e: any) {
     expect(e.code).toBe("OBSERVATION_TARGET_MISMATCH");
  }
});

test("unknown target -> explicit error", async () => {
  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  try {
     await hk.observe.address({ address: "kaspa:qrsxyz", target: "foobar" });
     expect.fail("Should have thrown");
  } catch (e: any) {
     expect(e.code).toBe("OBSERVATION_UNKNOWN_TARGET");
  }
});

test("ObservedUtxo and ObservedTransaction align with @hardkas/artifacts schema (txId, amount)", async () => {
  const { ObservedUtxoSchema, ObservedTransactionSchema, AddressObservationSchema } = await import("@hardkas/artifacts");
  const { RpcObserverBackend } = await import("../src/observe/backends.js");

  const hk = await Hardkas.create({
    network: "simulated",
    autoBootstrap: true,
    cwd: tmpDir
  });

  const alice = (await hk.accounts.resolve("alice")).address;
  const simSnapshot = await hk.observe.address({ address: alice, target: "simulated", produceArtifact: true });
  expect(simSnapshot.utxos.length).toBeGreaterThan(0);
  const firstSimUtxo = simSnapshot.utxos[0]!;
  expect(typeof firstSimUtxo.txId).toBe("string");
  expect(typeof firstSimUtxo.amount).toBe("string");
  expect(firstSimUtxo.txId.length).toBeGreaterThan(0);
  expect(BigInt(firstSimUtxo.amount)).toBeGreaterThan(0n);
  expect(ObservedUtxoSchema.safeParse(firstSimUtxo).success).toBe(true);

  const fs = await import("node:fs");
  const path = await import("node:path");
  const miscDir = path.join(tmpDir, ".hardkas", "artifacts", "misc");
  const files = fs.existsSync(miscDir) ? fs.readdirSync(miscDir).filter((f) => f.endsWith(".json")) : [];
  const obsArtifacts = files
    .map((f) => JSON.parse(fs.readFileSync(path.join(miscDir, f), "utf8")))
    .filter((a) => a?.type === "address_observation" && a?.totals?.acceptedUtxoSompi === simSnapshot.totals.acceptedUtxoSompi.toString());
  expect(obsArtifacts.length).toBeGreaterThan(0);
  const loaded = obsArtifacts[obsArtifacts.length - 1]!;
  expect(ObservedUtxoSchema.parse(loaded.utxos[0])).toEqual({
    txId: firstSimUtxo.txId,
    index: firstSimUtxo.index,
    amount: firstSimUtxo.amount
  });
  expect(AddressObservationSchema.parse(loaded).utxos[0]).toEqual({
    txId: firstSimUtxo.txId,
    index: firstSimUtxo.index,
    amount: firstSimUtxo.amount
  });

  const mockRpcSdk = {
    rpc: {
      call: async (method: string) => {
        if (method === "getMempoolEntriesByAddressesRequest") {
          return {
            entries: [
              {
                transaction: {
                  verboseData: { transactionId: "tx-in-1" },
                  inputs: [],
                  outputs: [{ value: "2500", verboseData: { scriptPublicKeyAddress: alice } }]
                }
              },
              {
                transaction: {
                  verboseData: { transactionId: "tx-out-1" },
                  inputs: [{ index: 0 }],
                  outputs: [{ value: "1000", verboseData: { scriptPublicKeyAddress: "kaspa:other" } }]
                }
              }
            ]
          };
        }
        if (method === "getUtxosByAddressesRequest") {
          return {
            entries: [
              {
                outpoint: { transactionId: "utxo-tx-1", index: 2 },
                utxoEntry: { amount: "50000", scriptPublicKey: { scriptPublicKey: "20abcd" }, blockDaaScore: "10" }
              }
            ]
          };
        }
        throw new Error(`Unexpected RPC call: ${method}`);
      },
      getBlockDagInfo: async () => ({ virtualDaaScore: 42n })
    }
  };
  const rpcBackend = new RpcObserverBackend(mockRpcSdk as any, { mode: "localnet", network: "simnet", domain: "rpc" } as any);
  const rpcSnap = await rpcBackend.observeAddress(alice);
  expect(rpcSnap.utxos[0]!.txId).toBe("utxo-tx-1");
  expect(rpcSnap.utxos[0]!.index).toBe(2);
  expect(rpcSnap.utxos[0]!.amount).toBe("50000");
  expect(ObservedUtxoSchema.safeParse(rpcSnap.utxos[0]).success).toBe(true);
  expect(rpcSnap.mempool.incoming[0]!.txId).toBe("tx-in-1");
  expect(rpcSnap.mempool.incoming[0]!.amount).toBe("2500");
  expect(ObservedTransactionSchema.safeParse(rpcSnap.mempool.incoming[0]).success).toBe(true);
  expect(rpcSnap.mempool.outgoing[0]!.txId).toBe("tx-out-1");
  expect(rpcSnap.mempool.outgoing[0]!.amount).toBe("0");
  expect(ObservedTransactionSchema.safeParse(rpcSnap.mempool.outgoing[0]).success).toBe(true);
});
