/*
 * An isolated rusty-kaspad v2.1.0 simnet node with flags the shared simnet harness (@hardkas/testing
 * startIsolatedSimnet) does not pass: `--unsaferpc` (submitTransaction's allowOrphan reaches the orphan pool only then),
 * `--override-params-file` (small consensus parameters: kaspad 2.1.0 accepts it on every network but mainnet) and a
 * Borsh RPC listener (the node's fee estimate can carry non-finite floats, which its JSON encoding cannot).
 * Same hygiene as the harness: the pinned reference image (or HARDKAS_KASPAD_IMAGE, accepted only when that node
 * reports the reference version: these suites state parity with v2.1.0), the RPC port published on
 * 127.0.0.1 only, the harness role and run-id labels (the simnet level's global teardown sweeps them), removal with its
 * anonymous volume. Never touches any other container.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { KASPAD_REFERENCE_IMAGE, KASPAD_REFERENCE_VERSION } from "@hardkas/core";
import type { KaspaRpcTransaction } from "../../src/index.js";
import { minerAddress, type MempoolTarget, type ScenarioUtxo } from "./mempool-scenario.js";

export interface KaspadNode {
  readonly name: string;
  readonly rpc: any;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

export async function startKaspadNode(
  k: any,
  opts: { label: string; unsafeRpc?: boolean; overrideParams?: unknown; borsh?: boolean }
): Promise<KaspadNode> {
  const port = await freePort();
  const runId = process.env.HARDKAS_TEST_RUN_ID?.trim() || `pid-${process.pid}`;
  const name = `hardkas-simparity-${opts.label}-${process.pid}-${port}`;
  const image = process.env.HARDKAS_KASPAD_IMAGE ?? KASPAD_REFERENCE_IMAGE;
  const args = ["run", "-d", "--rm", "--name", name, "--label", "hardkas.role=simnet-harness", "--label", `hardkas.run=${runId}`];
  args.push("-p", `127.0.0.1:${port}:${port}`);
  let paramsDir: string | undefined;
  if (opts.overrideParams !== undefined) {
    paramsDir = fs.mkdtempSync(path.join(os.tmpdir(), "hardkas-simparity-params-"));
    fs.writeFileSync(path.join(paramsDir, "params.json"), JSON.stringify(opts.overrideParams));
    // kaspad runs as the image's own user (kaspa, uid 50051), not as this process's user: on Linux a 0700 mkdtemp
    // directory made it exit at start with "Failed to read override params file ... Permission denied". The file holds
    // only test consensus parameters.
    fs.chmodSync(paramsDir, 0o755);
    fs.chmodSync(path.join(paramsDir, "params.json"), 0o644);
    args.push("-v", `${paramsDir}:/params:ro`);
  }
  args.push(image, "kaspad", "--simnet", opts.borsh ? `--rpclisten-borsh=0.0.0.0:${port}` : `--rpclisten-json=0.0.0.0:${port}`);
  args.push("--enable-unsynced-mining", "--reset-db", "--utxoindex");
  if (opts.unsafeRpc) args.push("--unsaferpc");
  if (paramsDir) args.push("--override-params-file=/params/params.json");
  execFileSync("docker", args, { stdio: "ignore" });

  let rpc: any;
  const stop = async () => {
    try {
      await rpc?.disconnect();
    } catch {
      // already closed
    }
    try {
      execFileSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore" });
    } catch {
      // already gone
    }
    if (paramsDir) fs.rmSync(paramsDir, { recursive: true, force: true });
  };
  const deadline = Date.now() + 90_000;
  let versionMismatch: Error | undefined;
  for (;;) {
    try {
      rpc = new k.RpcClient({ url: `ws://127.0.0.1:${port}`, encoding: opts.borsh ? k.Encoding.Borsh : k.Encoding.SerdeJson, networkId: "simnet" });
      // one attempt is bounded: with the node gone (it exits at start on a bad flag or params file) the connect never
      // settled, and the suite hung until its own timeout with no reason given
      let serverVersion: string | undefined;
      const attempt = (async () => {
        await rpc.connect({ blockAsyncConnect: true, timeoutDuration: 2000, retryInterval: 0 });
        serverVersion = String((await rpc.getServerInfo())?.serverVersion ?? "");
      })();
      attempt.catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([attempt, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("RPC connect attempt timed out after 10 s")), 10_000)))]);
      } finally {
        clearTimeout(timer);
      }
      // These suites compare the simulator with rusty-kaspad v2.1.0. HARDKAS_KASPAD_IMAGE can name another node: a node
      // of another version would be compared under that name, so it is refused here (not retried).
      if (`v${serverVersion}` !== KASPAD_REFERENCE_VERSION) {
        versionMismatch = new Error(
          `kaspad ${name} (image ${image}) reports version "${serverVersion}": these suites compare with rusty-kaspad ${KASPAD_REFERENCE_VERSION}. ` +
            "Unset HARDKAS_KASPAD_IMAGE to run them on the pinned reference image."
        );
        throw versionMismatch;
      }
      return { name, rpc, stop };
    } catch (e) {
      if (versionMismatch !== undefined && e === versionMismatch) {
        await stop();
        throw e;
      }
      try {
        await rpc?.disconnect();
      } catch {
        // not connected
      }
      let running = false;
      try {
        running = execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === "true";
      } catch {
        // removed (--rm): it exited
      }
      if (!running) {
        await stop();
        throw new Error(`kaspad ${name} exited at start (its flags or its params file): ${String(e)}`);
      }
      if (Date.now() > deadline) {
        let logs = "";
        try {
          logs = execFileSync("docker", ["logs", "--tail", "40", name], { encoding: "utf8" });
        } catch {
          // no logs
        }
        await stop();
        throw new Error(`kaspad ${name} did not come up: ${String(e)}\n${logs}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

const lc = (s: unknown) => String(s).toLowerCase();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * kaspa-wasm's transaction for the node's RPC: the storage mass committed in `mass`; a version-1 input carries its
 * compute budget and a zero sig-op count (kaspa-wasm recomputes the id on finalize()).
 */
export function wasmTransaction(k: any, tx: KaspaRpcTransaction): any {
  const v1 = Number(tx.version) >= 1;
  const t = new k.Transaction({
    version: tx.version,
    inputs: tx.inputs.map((i) => ({
      previousOutpoint: { transactionId: i.previousOutpoint.transactionId, index: i.previousOutpoint.index },
      signatureScript: i.signatureScript,
      sequence: BigInt(i.sequence ?? 0),
      sigOpCount: v1 ? 0 : Number(i.sigOpCount ?? 1)
    })),
    outputs: tx.outputs.map((o) => ({ value: BigInt(o.amount), scriptPublicKey: new k.ScriptPublicKey(Number(o.scriptPublicKey.version ?? 0), o.scriptPublicKey.scriptPublicKey) })),
    lockTime: BigInt(tx.lockTime ?? 0),
    subnetworkId: tx.subnetworkId,
    gas: BigInt(tx.gas ?? 0),
    payload: tx.payload ?? ""
  });
  if (v1) {
    t.version = 1;
    const inputs = t.inputs;
    tx.inputs.forEach((i, n) => {
      inputs[n].computeBudget = Number(i.computeBudget ?? 0);
      inputs[n].sigOpCount = 0;
    });
  }
  t.storageMass = BigInt(tx.mass ?? 0);
  t.finalize();
  return t;
}

/** The node's rejection text, without the RPC transport's prefix. */
const nodeError = (e: any) => new Error(String(e?.message ?? e).replace(/^RPC Server \(remote error\) -> /, ""));

/** An isolated node (Borsh RPC) as a scenario target (helpers/mempool-scenario.ts). */
export async function kaspadMempoolTarget(k: any, opts: { label: string; unsafeRpc?: boolean; overrideParams?: unknown }): Promise<MempoolTarget> {
  const n: KaspadNode = await startKaspadNode(k, { ...opts, borsh: true });
  const inputsOf = (t: any) => (t.inputs ?? []).map((i: any) => `${lc(i.previousOutpoint.transactionId)}:${i.previousOutpoint.index}`);
  return {
    name: "rusty-kaspad",
    async submit(tx, allowOrphan) {
      try {
        return String((await n.rpc.submitTransaction({ transaction: wasmTransaction(k, tx), allowOrphan })).transactionId);
      } catch (e) {
        throw nodeError(e);
      }
    },
    async replace(tx) {
      try {
        const r = await n.rpc.submitTransactionReplacement({ transaction: wasmTransaction(k, tx) });
        return { id: String(r.transactionId), replaced: lc(r.replacedTransaction?.id ?? "") };
      } catch (e) {
        throw nodeError(e);
      }
    },
    async entries() {
      const r = await n.rpc.getMempoolEntries({ includeOrphanPool: true, filterTransactionPool: false });
      return (r.mempoolEntries ?? []).map((e: any) => ({ id: lc(e.transaction?.verboseData?.transactionId ?? ""), fee: String(e.fee), isOrphan: Boolean(e.is_orphan) }));
    },
    // the node caches fee estimates for up to a second (rpc/service service.rs)
    async fee() {
      await wait(1100);
      return (await n.rpc.getFeeEstimate({})).estimate;
    },
    async feeX() {
      await wait(1100);
      return await n.rpc.getFeeEstimateExperimental({ verbose: true });
    },
    async template() {
      const t = await n.rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" });
      return (t.block.transactions ?? []).slice(1).map(inputsOf);
    },
    async mine(count) {
      for (let i = 0; i < count; i++) {
        const t = await n.rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" });
        const r = await n.rpc.submitBlock({ block: t.block, allowNonDAABlocks: false });
        if (!JSON.stringify(r).toLowerCase().includes("success")) throw new Error(`submitBlock: ${JSON.stringify(r)}`);
      }
      await wait(300);
    },
    async utxos(): Promise<ScenarioUtxo[]> {
      return ((await n.rpc.getUtxosByAddresses({ addresses: [minerAddress()] })).entries ?? []).map((e: any) => {
        const x = e.entry ?? e;
        return {
          txid: lc(x.outpoint?.transactionId ?? e.outpoint?.transactionId),
          index: Number(x.outpoint?.index ?? e.outpoint?.index),
          amount: BigInt(x.amount ?? e.amount),
          script: lc(x.scriptPublicKey?.script ?? e.scriptPublicKey?.script),
          blockDaaScore: BigInt(x.blockDaaScore ?? e.blockDaaScore),
          isCoinbase: Boolean(x.isCoinbase ?? e.isCoinbase)
        };
      });
    },
    async daa() {
      return BigInt((await n.rpc.getBlockDagInfo()).virtualDaaScore);
    },
    close: () => n.stop()
  };
}
