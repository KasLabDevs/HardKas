import { describe, it, expect, beforeAll, afterAll } from "vitest";
import WebSocket from "ws";
import { loadManagedKaspaWasmSync } from "@hardkas/core";
import { v1StorageMass } from "@hardkas/tx-builder";
import { startIsolatedSimnet, stopIsolatedSimnet, type IsolatedSimnetSession } from "@hardkas/testing";
import { ApproxGhostdagEngine, DEFAULT_K, GhostdagStore, genesisGhostdagData, calcDaaScore, calcPastMedianTime, type GhostdagData } from "../src/index.js";
import { KEYS, pushData, p2pkScript, p2shScript } from "./helpers/consensus-vectors.js";
import { replayNodeDag, rpcTxToSim, type ReplayBlock } from "./helpers/node-replay.js";
import { TIMELOCK_VECTORS, timelockRedeem, timelockFields, simTimelockVerdicts, simReorgOutcome, type Verdict } from "./helpers/dag-parity.js";

/*
 * DAG parity of the simulator against two isolated rusty-kaspad v2.1.0 simnet nodes, live (simnet level: needs Docker;
 * it FAILS, never skips, when no node can be started). The hermetic twin, on a recorded DAG and recorded verdicts, is
 * dag-parity-node-fixture.test.ts.
 *  1. GHOSTDAG and DAA: a DAG with parallel blocks and red blocks is mined on node A (and fed to node B); every block is
 *     replayed through the simulator's engine and window rules with the node's hashes and timestamps and compared field
 *     by field, plus the virtual's DAA score, sink and past median time.
 *  2. Timelock boundaries: 15 vectors (tx lock time by DAA score and by time, sequence locks, script CLTV / CSV) at the
 *     node's boundary ±1, submitted to node A; the simulator node must give the same verdicts at its own boundaries.
 *  3. Reorg: node A mines branch A (tx1 + independent tx3), node B branch B (tx2, double spend of tx1), the branches are
 *     cross-fed and one block merges them; the simulator node's outcome must equal the node's.
 */

const NET = "simnet";
const SUBNET = "00".repeat(20);
const FEE = 3_000_000n;
const VAL = 1_000_000_000n;

interface Utxo { txid: string; index: number; amount: bigint; script: string; blockDaaScore: bigint; isCoinbase: boolean }
interface NodeBlock { hash: string; parents: string[]; blueScore: number; blueWork: bigint; daaScore: bigint; timestamp: number; selectedParent: string; blues: string[]; reds: string[]; isChainBlock: boolean }

let k: any;
const sessions: IsolatedSimnetSession[] = [];
let A: any;
let B: any;
/** Blocks node A mined alone during the timelock test; replayed into node B before the reorg test forks them. */
const aOnly: any[] = [];

const lc = (s: unknown) => String(s).toLowerCase();
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const minerAddress = () => String(new k.PrivateKey(KEYS.miner.priv).toPublicKey().toAddress(NET).toString());
const addrOfScript = (script: string) => String(k.addressFromScriptPublicKey(new k.ScriptPublicKey(0, script), NET).toString());
const labelAddress = (label: string) => String(new k.PrivateKey(Buffer.from(label.padEnd(32, "x").slice(0, 32)).toString("hex")).toPublicKey().toAddress(NET).toString());
let siblingSeq = 0;
/** A template paying the miner, or (sibling) a distinct address so templates fetched together differ in hash. */
const template = async (rpc: any, sibling = false) => (await rpc.getBlockTemplate({ payAddress: sibling ? labelAddress(`dag-parity-sibling-${siblingSeq++}`) : minerAddress(), extraData: "" })).block;
async function submit(rpc: any, block: any): Promise<void> {
  const r = await rpc.submitBlock({ block, allowNonDAABlocks: true });
  if (!JSON.stringify(r).toLowerCase().includes("success")) throw new Error(`submitBlock: ${JSON.stringify(r)}`);
}
/** Submits to node A and replays into node B, so both hold the same DAG until the reorg test forks them. */
async function both(block: any): Promise<void> {
  await submit(A, block);
  await submit(B, block);
}
async function mineLinear(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await both(await template(A));
}
async function utxos(rpc: any, addresses: string[]): Promise<Utxo[]> {
  return ((await rpc.getUtxosByAddresses({ addresses })).entries ?? []).map((e: any) => {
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
}
async function fetchBlock(rpc: any, hash: string): Promise<NodeBlock> {
  const b = (await rpc.getBlock({ hash, includeTransactions: false })).block;
  const h = b.header;
  const v = b.verboseData ?? {};
  return {
    hash: lc(h.hash ?? hash),
    parents: (h.parentsByLevel?.[0] ?? h.parents?.[0]?.parentHashes ?? []).map(lc),
    blueScore: Number(h.blueScore),
    blueWork: BigInt("0x" + String(h.blueWork)),
    daaScore: BigInt(h.daaScore),
    timestamp: Number(h.timestamp),
    selectedParent: lc(v.selectedParentHash ?? ""),
    blues: (v.mergeSetBluesHashes ?? []).map(lc),
    reds: (v.mergeSetRedsHashes ?? []).map(lc),
    isChainBlock: Boolean(v.isChainBlock)
  };
}
/** Every block of node A's DAG, parents first. */
async function fetchDag(rpc: any): Promise<{ genesis: string; blocks: NodeBlock[]; info: any }> {
  const info = await rpc.getBlockDagInfo();
  const seen = new Map<string, NodeBlock>();
  const queue: string[] = (info.tipHashes ?? []).map(lc);
  while (queue.length) {
    const h = queue.pop()!;
    if (seen.has(h)) continue;
    const b = await fetchBlock(rpc, h);
    seen.set(h, b);
    for (const p of b.parents) if (!seen.has(p)) queue.push(p);
  }
  const genesis = [...seen.values()].find((b) => b.parents.length === 0)!.hash;
  const order: NodeBlock[] = [];
  const done = new Set<string>();
  const pending = [...seen.values()].sort((a, b) => (a.daaScore < b.daaScore ? -1 : a.daaScore > b.daaScore ? 1 : a.hash < b.hash ? -1 : 1));
  while (order.length < pending.length) {
    let progressed = false;
    for (const b of pending) {
      if (done.has(b.hash) || !b.parents.every((p) => done.has(p))) continue;
      order.push(b);
      done.add(b.hash);
      progressed = true;
    }
    if (!progressed) throw new Error("the node's DAG has a missing parent");
  }
  return { genesis, blocks: order, info };
}

interface InDesc { utxo: Utxo; sequence: bigint; sigScript: (sign: () => string) => string }
interface Desc { lockTime: bigint; inputs: InDesc[]; outputs: Array<{ value: bigint; script: string }> }
function wasmTx(d: Desc, sigs: string[]): any {
  const tx = new k.Transaction({
    version: 0,
    inputs: d.inputs.map((i, n) => ({
      previousOutpoint: { transactionId: i.utxo.txid, index: i.utxo.index },
      signatureScript: sigs[n] ?? "",
      sequence: i.sequence,
      sigOpCount: 1,
      utxo: { outpoint: { transactionId: i.utxo.txid, index: i.utxo.index }, amount: i.utxo.amount, scriptPublicKey: new k.ScriptPublicKey(0, i.utxo.script), blockDaaScore: i.utxo.blockDaaScore, isCoinbase: i.utxo.isCoinbase }
    })),
    outputs: d.outputs.map((o) => ({ value: o.value, scriptPublicKey: new k.ScriptPublicKey(0, o.script) })),
    lockTime: d.lockTime,
    subnetworkId: SUBNET,
    gas: 0n,
    payload: ""
  });
  const cell = (amount: bigint, script: string) => ({ amountSompi: amount, scriptBytes: script.length / 2, covenantId: false });
  tx.storageMass = v1StorageMass(d.inputs.map((i) => cell(i.utxo.amount, i.utxo.script)), d.outputs.map((o) => cell(o.value, o.script)))!;
  tx.finalize();
  return tx;
}
/** Signed with the miner key (SIGHASH_ALL) wherever an input's script asks for a signature. */
function signed(d: Desc): any {
  const unsigned = wasmTx(d, []);
  const sigs = d.inputs.map((inp, n) => inp.sigScript(() => lc(k.createInputSignature(unsigned, n, new k.PrivateKey(KEYS.miner.priv), k.SighashType.All)).slice(2)));
  return wasmTx(d, sigs);
}
const minerSpend = (u: Utxo): InDesc => ({ utxo: u, sequence: 0n, sigScript: (sign) => pushData(sign()) });

describe("DAG parity: simulator vs rusty-kaspad v2.1.0 simnet, live (GHOSTDAG, DAA, timelocks, reorg)", () => {
  beforeAll(async () => {
    (globalThis as any).WebSocket = WebSocket;
    k = loadManagedKaspaWasmSync();
    for (const label of ["A", "B"]) {
      const session = await startIsolatedSimnet({ minerFixture: "alice", labels: { "dag-parity": label } });
      sessions.push(session);
      const rpc = new k.RpcClient({ url: session.rpcUrl, encoding: k.Encoding.SerdeJson, networkId: NET });
      await rpc.connect({ blockAsyncConnect: true });
      if (label === "A") A = rpc;
      else B = rpc;
    }
  }, 300_000);

  afterAll(async () => {
    for (const rpc of [A, B]) {
      try {
        await rpc?.disconnect();
      } catch {
        /* ignore */
      }
    }
    for (const s of sessions) await stopIsolatedSimnet(s);
  }, 180_000);

  it("both nodes are rusty-kaspad 2.1.0 on simnet", async () => {
    for (const rpc of [A, B]) {
      const info = await rpc.getServerInfo();
      expect(info.serverVersion).toBe("2.1.0");
      expect(info.networkId).toBe("simnet");
    }
  });

  it("GHOSTDAG (K = 124) and DAA scores of a DAG with parallel and red blocks equal the node's, block by block", async () => {
    // parallel siblings: all templates of a round fetched before any is submitted
    for (let r = 0; r < 20; r++) {
      const width = 1 + ((r * 7) % 20);
      const held = [];
      for (let i = 0; i < width; i++) held.push(await template(A, true));
      for (const t of held) await both(t);
    }
    // hidden blocks: templates held across a linear stretch longer than K, then submitted (their anticone exceeds K: red)
    for (const [count, stretch] of [[3, 140], [1, 10]] as const) {
      const held = [];
      for (let i = 0; i < count; i++) held.push(await template(A, true));
      await mineLinear(stretch);
      for (const t of held) await both(t);
      await mineLinear(2);
    }
    for (let r = 0; r < 5; r++) {
      const held = [];
      for (let i = 0; i < 12; i++) held.push(await template(A, true));
      for (const t of held) await both(t);
    }
    await mineLinear(3);
    await settle(1500);

    const dag = await fetchDag(A);
    const by = new Map(dag.blocks.map((b) => [b.hash, b]));
    expect(dag.blocks.filter((b) => b.parents.length > 1).length).toBeGreaterThan(50);
    expect(dag.blocks.some((b) => b.reds.length > 0)).toBe(true);

    const engine = new ApproxGhostdagEngine(DEFAULT_K, dag.genesis);
    const store = new GhostdagStore();
    store.insert(dag.genesis, genesisGhostdagData(dag.genesis), []);
    const daa = new Map<string, bigint>([[dag.genesis, by.get(dag.genesis)!.daaScore]]);
    const view = { genesisHash: dag.genesis, ghostdag: (h: string) => store.getData(h), daaScore: (h: string) => daa.get(h)!, timestampMs: (h: string) => by.get(h)!.timestamp };
    const mismatches: string[] = [];
    let virtualGd: GhostdagData | undefined;
    for (const b of dag.blocks) {
      if (b.hash === dag.genesis) continue;
      const gd = engine.ghostdag(b.parents, store);
      store.insert(b.hash, gd, b.parents);
      daa.set(b.hash, calcDaaScore(gd, view));
      const fields: Array<[string, unknown, unknown]> = [
        ["selectedParent", gd.selectedParent, b.selectedParent],
        ["blueScore", gd.blueScore, b.blueScore],
        ["blueWork", gd.blueWork, b.blueWork],
        ["blues", gd.mergesetBlues.join(), b.blues.join()],
        ["reds", [...gd.mergesetReds].sort().join(), [...b.reds].sort().join()],
        ["daaScore", daa.get(b.hash), b.daaScore]
      ];
      for (const [name, sim, node] of fields) if (sim !== node) mismatches.push(`${b.hash.slice(0, 12)} ${name}: sim ${String(sim).slice(0, 40)} node ${String(node).slice(0, 40)}`);
    }
    expect(mismatches).toEqual([]);
    virtualGd = engine.ghostdag(dag.info.tipHashes.map(lc), store);
    expect(virtualGd.selectedParent).toBe(lc(dag.info.sink));
    expect(calcDaaScore(virtualGd, view)).toBe(BigInt(dag.info.virtualDaaScore));
    expect(calcPastMedianTime(virtualGd, view)).toBe(Number(dag.info.pastMedianTime));
  }, 600_000);

  it("timelock boundaries: the simulator node's verdicts equal the node's on all 15 vectors", async () => {
    // the DAG test paid its siblings to other addresses: mine past coinbase maturity (1000 DAA scores) from here, which
    // also takes the DAA score past the script CLTV vectors' tx lock time of 1000
    const info0 = await A.getBlockDagInfo();
    await mineLinear(1050 + Math.max(0, 1000 - Number(info0.virtualDaaScore)));
    await settle();
    const D0 = BigInt((await A.getBlockDagInfo()).virtualDaaScore);
    const mature = (await utxos(A, [minerAddress()])).filter((u) => u.isCoinbase && u.blockDaaScore + 1000n <= D0).sort((a, b) => (a.amount > b.amount ? -1 : 1));
    const need = VAL * BigInt(TIMELOCK_VECTORS.length) + 2n * FEE;
    const ins: Utxo[] = [];
    let sum = 0n;
    for (const u of mature) {
      ins.push(u);
      sum += u.amount;
      if (sum >= need) break;
    }
    expect(sum).toBeGreaterThanOrEqual(need);
    const fund = signed({
      lockTime: 0n,
      inputs: ins.map(minerSpend),
      outputs: [...TIMELOCK_VECTORS.map((v) => ({ value: VAL, script: p2shScript(timelockRedeem(v.tag)) })), { value: sum - VAL * BigInt(TIMELOCK_VECTORS.length) - FEE, script: p2pkScript(KEYS.miner.xonly) }]
    });
    // the funding tx only enters node A's mempool: node B must not see it (it is node A's own history from here on)
    await A.submitTransaction({ transaction: fund, allowOrphan: false });
    for (let i = 0; i < 6; i++) {
      const t = await template(A);
      await submit(A, t);
      aOnly.push(t);
    }
    await settle();
    const fid = lc(fund.id);
    const fu = (await utxos(A, [...new Set(TIMELOCK_VECTORS.map((v) => addrOfScript(p2shScript(timelockRedeem(v.tag)))))])).filter((u) => u.txid === fid);
    const st = await A.getBlockDagInfo();
    const D = BigInt(st.virtualDaaScore);
    const P = BigInt(st.pastMedianTime);
    const node: Record<string, Verdict> = {};
    for (const [i, v] of TIMELOCK_VECTORS.entries()) {
      const u = fu.find((x) => x.index === i)!;
      const { lockTime, sequence } = timelockFields(v.kind, v.offset, D, P, u.blockDaaScore);
      const tx = signed({ lockTime, inputs: [{ utxo: u, sequence, sigScript: () => pushData(timelockRedeem(v.tag)) }], outputs: [{ value: VAL - FEE, script: p2pkScript(KEYS.miner.xonly) }] });
      node[v.tag] = await A.submitTransaction({ transaction: tx, allowOrphan: false }).then(
        (): Verdict => "ACCEPT",
        (): Verdict => "REJECT"
      );
    }
    // the node's own pattern: not-final until the boundary passes, sequence lock inclusive, CLTV/CSV operand ≤ tx field
    expect(Object.values(node).filter((v) => v === "ACCEPT")).toHaveLength(8);
    expect(await simTimelockVerdicts()).toEqual(node);
  }, 600_000);

  it("reorg: the double spend resolves by chain order and the merged branch's independent tx survives, as on the node", async () => {
    // bring node B to node A's DAG
    for (const t of aOnly) await submit(B, t);
    await settle();
    const fork = lc((await A.getBlockDagInfo()).sink);
    expect(lc((await B.getBlockDagInfo()).sink)).toBe(fork);

    const D = BigInt((await A.getBlockDagInfo()).virtualDaaScore);
    const mature = (await utxos(A, [minerAddress()])).filter((u) => u.isCoinbase && u.blockDaaScore + 1000n <= D);
    const [U1, U2] = mature;
    const X = labelAddress("dag-parity-X-tx1");
    const Y = labelAddress("dag-parity-Y-tx2");
    const Z = labelAddress("dag-parity-Z-tx3");
    const spk = (a: string) => lc(k.payToAddressScript(new k.Address(a)).script);
    const pay = (u: Utxo, to: string, amount: bigint) => signed({ lockTime: 0n, inputs: [minerSpend(u)], outputs: [{ value: amount, script: spk(to) }, { value: u.amount - amount - FEE, script: p2pkScript(KEYS.miner.xonly) }] });
    const tx1 = pay(U1!, X, U1!.amount / 2n);
    const tx3 = pay(U2!, Z, U2!.amount / 4n);
    const tx2 = pay(U1!, Y, U1!.amount / 3n);

    await A.submitTransaction({ transaction: tx1, allowOrphan: false });
    await A.submitTransaction({ transaction: tx3, allowOrphan: false });
    const branchA = [];
    for (let i = 0; i < 3; i++) {
      const t = await template(A);
      await submit(A, t);
      branchA.push(t);
    }
    const sinkA = lc((await A.getBlockDagInfo()).sink);
    await B.submitTransaction({ transaction: tx2, allowOrphan: false });
    const branchB = [];
    for (let i = 0; i < 8; i++) {
      const t = await template(B);
      await submit(B, t);
      branchB.push(t);
    }
    for (const t of branchB) await submit(A, t);
    for (const t of branchA) await submit(B, t);
    await settle();
    const merge = await template(A);
    await submit(A, merge);
    await submit(B, merge);
    await settle();

    const infoA = await A.getBlockDagInfo();
    expect(lc((await B.getBlockDagInfo()).sink)).toBe(lc(infoA.sink));
    const mergeBlock = await fetchBlock(A, lc(infoA.sink));
    const oldSinkA = await fetchBlock(A, sinkA);
    const vc = await A.getVirtualChainFromBlock({ startHash: fork, includeAcceptedTransactionIds: true });
    const ids = (vc.acceptedTransactionIds ?? []).flatMap((x: any) => (x.acceptedTransactionIds ?? []).map(lc));
    const balance = async (a: string) => (await utxos(A, [a])).reduce((s, u) => s + u.amount, 0n);
    const node = {
      acceptedFromFork: { tx1: ids.includes(lc(tx1.id)), tx2: ids.includes(lc(tx2.id)), tx3: ids.includes(lc(tx3.id)) },
      addedChainBlocks: (vc.addedChainBlockHashes ?? []).length,
      mergeBlock: { blues: mergeBlock.blues.length, reds: mergeBlock.reds.length },
      oldSinkAIsChainBlock: oldSinkA.isChainBlock,
      recipientsFunded: { tx1: (await balance(X)) > 0n, tx2: (await balance(Y)) > 0n, tx3: (await balance(Z)) > 0n },
      faucetFundsKept: true
    };
    // the node's outcome: tx2 (heavier branch) wins the double spend, tx3 (merged branch, independent) is accepted
    expect(node.acceptedFromFork).toEqual({ tx1: false, tx2: true, tx3: true });
    expect(await simReorgOutcome()).toEqual(node);
  }, 600_000);

  it("acceptance, coinbase and chain selection: node A's whole DAG replayed through the simulator's DagChain gives the node's chain, virtual, accepted transactions and balances", async () => {
    // node A's DAG now holds siblings, red blocks, fee transactions, timelock spends and the merged double-spend branches
    const dag = await fetchDag(A);
    const full = new Map<string, any>();
    for (const b of dag.blocks) full.set(b.hash, (await A.getBlock({ hash: b.hash, includeTransactions: true })).block);
    const replay: ReplayBlock[] = dag.blocks
      .filter((b) => b.hash !== dag.genesis)
      .map((b) => ({ hash: b.hash, parents: b.parents, timestampMs: b.timestamp, transactions: full.get(b.hash).transactions.map(rpcTxToSim) }));
    const sim = replayNodeDag(replay, dag.genesis);

    // the coinbase of every node block is the one the simulator expects (else the block would be disqualified)
    const chainMismatch = dag.blocks.filter((b) => b.hash !== dag.genesis && sim.dag.isChainBlock(b.hash) !== b.isChainBlock).map((b) => b.hash);
    expect(chainMismatch).toEqual([]);
    expect(dag.blocks.filter((b) => sim.dag.isDisqualifiedFromChain(b.hash))).toEqual([]);
    expect(sim.dag.getSink()).toBe(lc(dag.info.sink));
    expect(sim.dag.getVirtualDaaScore()).toBe(BigInt(dag.info.virtualDaaScore));
    expect(sim.dag.getVirtualParents()).toEqual((dag.info.virtualParentHashes ?? []).map(lc));

    // accepted transactions: the node's virtual chain from the genesis, accepting block by accepting block
    const vc = await A.getVirtualChainFromBlock({ startHash: dag.genesis, includeAcceptedTransactionIds: true });
    const nodeAccepted = new Map<string, string>();
    for (const x of vc.acceptedTransactionIds ?? []) for (const id of x.acceptedTransactionIds ?? []) nodeAccepted.set(lc(id), lc(x.acceptingBlockHash));
    const allIds = new Set<string>();
    for (const b of full.values()) for (const id of b.verboseData?.transactionIds ?? []) allIds.add(lc(id));
    const acceptanceMismatch = [...allIds].filter((id) => (sim.dag.findAcceptance(id)?.acceptingBlockHash ?? null) !== (nodeAccepted.get(id) ?? null) && id !== lc(full.get(dag.genesis).verboseData.transactionIds[0]));
    expect(acceptanceMismatch).toEqual([]);
    expect(nodeAccepted.size).toBeGreaterThan(dag.blocks.length / 2);

    // balances of every address the node's UTXO index knows from the DAG's outputs
    const addresses = new Set<string>();
    for (const b of full.values()) for (const t of b.transactions) for (const o of t.outputs ?? []) {
      const spk = rpcTxToSim({ ...t, outputs: [o], inputs: [] }).outputs[0]!.scriptPublicKey;
      if (spk.version === 0) addresses.add(addrOfScript(spk.scriptPublicKey));
    }
    const balanceMismatch: string[] = [];
    for (const a of addresses) {
      const node = (await utxos(A, [a])).reduce((s, u) => s + u.amount, 0n);
      const simBalance = sim.ledger.getBalance(a);
      if (node !== simBalance) balanceMismatch.push(`${a}: sim ${simBalance} node ${node}`);
    }
    expect(addresses.size).toBeGreaterThan(20);
    expect(balanceMismatch).toEqual([]);
  }, 600_000);
});
