// Shared helpers of the DAG-parity recorders (exp1 to exp4): an isolated rusty-kaspad simnet node, its DAG, keys.
import WebSocket from "ws";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { startIsolatedSimnet, stopIsolatedSimnet, type IsolatedSimnetSession } from "@hardkas/testing";
import { OUT } from "./paths";

(globalThis as any).WebSocket = WebSocket;
export const k: any = loadManagedKaspaWasmSync();
export const NET = "simnet";
export { OUT };

export function keyHex(label: string): string {
  return createHash("sha256").update(`dag-parity:${label}`).digest("hex");
}
export function addrOf(label: string): string {
  return String(new k.PrivateKey(keyHex(label)).toPublicKey().toAddress(NET).toString());
}

export interface Node {
  session: IsolatedSimnetSession;
  rpc: any;
}

export async function startNode(label: string): Promise<Node> {
  const session = await startIsolatedSimnet({ minerFixture: "alice", labels: { "dag-parity": label } });
  const rpc = new k.RpcClient({ url: session.rpcUrl, encoding: k.Encoding.SerdeJson, networkId: NET });
  await rpc.connect({ blockAsyncConnect: true });
  return { session, rpc };
}

export async function stopNode(n: Node | undefined): Promise<void> {
  if (!n) return;
  try {
    await n.rpc.disconnect();
  } catch {
    /* ignore */
  }
  await stopIsolatedSimnet(n.session);
}

export async function template(rpc: any, label: string): Promise<any> {
  const t = await rpc.getBlockTemplate({ payAddress: addrOf(label), extraData: "" });
  return t.block;
}

export async function submit(rpc: any, block: any, allowNonDAABlocks = false): Promise<string> {
  const r = await rpc.submitBlock({ block, allowNonDAABlocks });
  const rep = r?.report;
  const ok = rep === "success" || rep?.type === "success" || rep?.Success !== undefined || JSON.stringify(r).toLowerCase().includes("success");
  if (!ok) return `REJECT ${JSON.stringify(r)}`;
  return "ok";
}

export async function mineLinear(rpc: any, n: number, label = "linear"): Promise<void> {
  for (let i = 0; i < n; i++) {
    const res = await submit(rpc, await template(rpc, `${label}`));
    if (res !== "ok") throw new Error(res);
  }
}

export interface RealBlock {
  hash: string;
  parents: string[];
  blueScore: string;
  blueWork: string;
  daaScore: string;
  timestamp: string;
  bits: number;
  selectedParent: string;
  mergeSetBlues: string[];
  mergeSetReds: string[];
  isChainBlock: boolean;
}

const lc = (s: any) => String(s).toLowerCase();

export async function fetchBlock(rpc: any, hash: string): Promise<RealBlock> {
  const r = await rpc.getBlock({ hash, includeTransactions: false });
  const b = r.block;
  const h = b.header;
  const v = b.verboseData ?? {};
  const lvl0 = (h.parentsByLevel?.[0] ?? h.parents?.[0]?.parentHashes ?? []).map(lc);
  return {
    hash: lc(h.hash ?? v.hash ?? hash),
    parents: lvl0,
    blueScore: String(h.blueScore),
    blueWork: String(h.blueWork),
    daaScore: String(h.daaScore),
    timestamp: String(h.timestamp),
    bits: Number(h.bits),
    selectedParent: lc(v.selectedParentHash ?? ""),
    mergeSetBlues: (v.mergeSetBluesHashes ?? []).map(lc),
    mergeSetReds: (v.mergeSetRedsHashes ?? []).map(lc),
    isChainBlock: Boolean(v.isChainBlock)
  };
}

/** Every block of the DAG (BFS from the tips down to genesis), in topological order (parents first). */
export async function fetchDag(rpc: any): Promise<{ blocks: RealBlock[]; genesis: string; info: any }> {
  const info = await rpc.getBlockDagInfo();
  const seen = new Map<string, RealBlock>();
  const queue: string[] = (info.tipHashes ?? []).map(lc);
  while (queue.length) {
    const h = queue.pop()!;
    if (seen.has(h)) continue;
    const b = await fetchBlock(rpc, h);
    seen.set(h, b);
    for (const p of b.parents) if (!seen.has(p)) queue.push(p);
  }
  const genesis = [...seen.values()].find((b) => b.parents.length === 0)!.hash;
  // Kahn topological order, ties by daaScore then hash for determinism
  const order: RealBlock[] = [];
  const done = new Set<string>();
  const pending = [...seen.values()].sort((a, b) => Number(BigInt(a.daaScore) - BigInt(b.daaScore)) || (a.hash < b.hash ? -1 : 1));
  while (order.length < pending.length) {
    let progressed = false;
    for (const b of pending) {
      if (done.has(b.hash)) continue;
      if (b.parents.every((p) => done.has(p))) {
        order.push(b);
        done.add(b.hash);
        progressed = true;
      }
    }
    if (!progressed) throw new Error("cycle / missing parent");
  }
  return { blocks: order, genesis, info };
}

export function save(name: string, data: unknown): string {
  const p = path.join(OUT, name);
  fs.writeFileSync(p, JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  return p;
}
