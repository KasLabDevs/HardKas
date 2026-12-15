// Experiment 3: a real reorg between two isolated rusty-kaspad v2.1.0 simnet nodes (blocks replayed by submitBlock, no
// P2P), then the same scenario in the simulator (explicitParents + reorganizeToTip).
import { v1StorageMass } from "../../packages/tx-builder/src/index";
import { KaspaSimulatorNode } from "../../packages/simulator/src/simulator-node";
import { encodeKaspaAddress } from "../../packages/simulator/src/index";
import { KEYS, pushData, p2pkScript } from "./helpers";
import { k, NET, addrOf, startNode, stopNode, save, type Node } from "./common";

const FEE = 3_000_000n;
const minerAddress = () => String(new k.PrivateKey(KEYS.miner.priv).toPublicKey().toAddress(NET).toString());
const spkOfAddr = (a: string) => String(k.payToAddressScript(new k.Address(a)).script).toLowerCase();

function payTx(u: any, toAddr: string, amount: bigint): any {
  const make = (sig: string) => {
    const outScript = spkOfAddr(toAddr);
    const change = u.amount - amount - FEE;
    const outputs = [{ value: amount, script: outScript }, { value: change, script: p2pkScript(KEYS.miner.xonly) }];
    const tx = new k.Transaction({
      version: 0,
      inputs: [{ previousOutpoint: { transactionId: u.txid, index: u.index }, signatureScript: sig, sequence: 0n, sigOpCount: 1, utxo: { outpoint: { transactionId: u.txid, index: u.index }, amount: u.amount, scriptPublicKey: new k.ScriptPublicKey(0, u.script), blockDaaScore: u.blockDaaScore, isCoinbase: u.isCoinbase } }],
      outputs: outputs.map((o) => ({ value: o.value, scriptPublicKey: new k.ScriptPublicKey(0, o.script) })),
      lockTime: 0n, subnetworkId: "00".repeat(20), gas: 0n, payload: ""
    });
    const cell = (a: bigint, s: string) => ({ amountSompi: a, scriptBytes: s.length / 2, covenantId: false });
    tx.storageMass = v1StorageMass([cell(u.amount, u.script)], outputs.map((o) => cell(o.value, o.script)))!;
    tx.finalize();
    return tx;
  };
  const unsigned = make("");
  const s = String(k.createInputSignature(unsigned, 0, new k.PrivateKey(KEYS.miner.priv), k.SighashType.All)).toLowerCase().slice(2);
  return make(pushData(s));
}

async function main() {
  let A: Node | undefined, B: Node | undefined;
  const out: any = { node: {}, sim: {} };
  try {
    A = await startNode("exp3-A"); B = await startNode("exp3-B");
    const a = A.rpc, b = B.rpc;
    const tpl = async (rpc: any) => (await rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" })).block;
    const sub = async (rpc: any, blk: any) => { const r = await rpc.submitBlock({ block: blk, allowNonDAABlocks: true }); const s = JSON.stringify(r); if (!s.toLowerCase().includes("success")) throw new Error(`submit: ${s}`); };
    const mine = async (rpc: any, n: number, rec: any[]) => { for (let i = 0; i < n; i++) { const t = await tpl(rpc); await sub(rpc, t); rec.push(t); } };
    const info = async (rpc: any) => rpc.getBlockDagInfo();
    const utxos = async (rpc: any, addr: string) => ((await rpc.getUtxosByAddresses({ addresses: [addr] })).entries ?? []).map((e: any) => { const x = e.entry ?? e; return { txid: String(x.outpoint?.transactionId ?? e.outpoint?.transactionId).toLowerCase(), index: Number(x.outpoint?.index ?? e.outpoint?.index), amount: BigInt(x.amount ?? e.amount), script: String(x.scriptPublicKey?.script ?? e.scriptPublicKey?.script).toLowerCase(), blockDaaScore: BigInt(x.blockDaaScore ?? e.blockDaaScore), isCoinbase: Boolean(x.isCoinbase ?? e.isCoinbase) }; });
    const bal = async (rpc: any, addr: string) => (await utxos(rpc, addr)).reduce((s: bigint, u: any) => s + u.amount, 0n).toString();
    const settle = () => new Promise((r) => setTimeout(r, 800));

    // common history on A, replayed into B
    const common: any[] = [];
    await mine(a, 1100, common);
    for (const t of common) await sub(b, t);
    await settle();
    const [ia, ib] = [await info(a), await info(b)];
    out.node.commonPrefix = { blocks: common.length, sinkA: ia.sink, sinkB: ib.sink, sameSink: ia.sink === ib.sink };
    const forkSink = String(ia.sink);

    const X = addrOf("X-tx1"), Y = addrOf("Y-tx2"), Z = addrOf("Z-tx3");
    const daa = BigInt(ia.virtualDaaScore);
    const mature = (await utxos(a, minerAddress())).filter((u: any) => u.isCoinbase && u.blockDaaScore + 1000n <= daa).sort((p: any, q: any) => (p.blockDaaScore < q.blockDaaScore ? -1 : 1));
    const [U1, U2] = [mature[0], mature[1]];
    const tx1 = payTx(U1, X, U1.amount / 2n); // A branch, spends U1
    const tx3 = payTx(U2, Z, U2.amount / 4n); // A branch, independent
    const tx2 = payTx(U1, Y, U1.amount / 3n); // B branch, double-spends U1
    out.node.txids = { tx1: String(tx1.id), tx2: String(tx2.id), tx3: String(tx3.id) };

    // A branch: tx1 + tx3, 3 blocks
    await a.submitTransaction({ transaction: tx1, allowOrphan: false });
    await a.submitTransaction({ transaction: tx3, allowOrphan: false });
    const TA: any[] = [];
    await mine(a, 3, TA);
    // B branch: tx2, 8 blocks (heavier)
    await b.submitTransaction({ transaction: tx2, allowOrphan: false });
    const TB: any[] = [];
    await mine(b, 8, TB);
    await settle();
    out.node.beforeCrossFeed = {
      A: { sink: (await info(a)).sink, X: await bal(a, X), Y: await bal(a, Y), Z: await bal(a, Z) },
      B: { sink: (await info(b)).sink, X: await bal(b, X), Y: await bal(b, Y), Z: await bal(b, Z) }
    };
    const sinkA_before = out.node.beforeCrossFeed.A.sink;
    // cross-feed
    for (const t of TB) await sub(a, t);
    for (const t of TA) await sub(b, t);
    await settle();
    out.node.afterCrossFeed = {
      A: { sink: (await info(a)).sink, tips: (await info(a)).tipHashes, X: await bal(a, X), Y: await bal(a, Y), Z: await bal(a, Z) },
      B: { sink: (await info(b)).sink, tips: (await info(b)).tipHashes, X: await bal(b, X), Y: await bal(b, Y), Z: await bal(b, Z) }
    };
    // one more block on A merges the two branches; replay into B
    const TM: any[] = [];
    await mine(a, 1, TM);
    await sub(b, TM[0]);
    await settle();
    const ia2 = await info(a), ib2 = await info(b);
    const mergeBlk = (await a.getBlock({ hash: ia2.sink, includeTransactions: false })).block;
    const oldSinkBlk = (await a.getBlock({ hash: sinkA_before, includeTransactions: false })).block;
    let accepted: any = undefined;
    try {
      const vc = await a.getVirtualChainFromBlock({ startHash: forkSink, includeAcceptedTransactionIds: true });
      const ids = (vc.acceptedTransactionIds ?? []).flatMap((x: any) => (x.acceptedTransactionIds ?? []).map((s: any) => String(s).toLowerCase()));
      accepted = { removedChainBlocks: (vc.removedChainBlockHashes ?? []).length, addedChainBlocks: (vc.addedChainBlockHashes ?? []).length, tx1: ids.includes(String(tx1.id).toLowerCase()), tx2: ids.includes(String(tx2.id).toLowerCase()), tx3: ids.includes(String(tx3.id).toLowerCase()) };
    } catch (e: any) { accepted = `getVirtualChainFromBlock failed: ${String(e?.message ?? e).slice(0, 120)}`; }
    out.node.afterMerge = {
      sameSink: ia2.sink === ib2.sink,
      A: { X: await bal(a, X), Y: await bal(a, Y), Z: await bal(a, Z) },
      B: { X: await bal(b, X), Y: await bal(b, Y), Z: await bal(b, Z) },
      oldSinkA_isChainBlock: oldSinkBlk.verboseData?.isChainBlock,
      mergeBlock: { blues: (mergeBlk.verboseData?.mergeSetBluesHashes ?? []).length, reds: (mergeBlk.verboseData?.mergeSetRedsHashes ?? []).length, selectedParentIsBTip: String(mergeBlk.verboseData?.selectedParentHash) === String(TB.length ? ib.sink : "") || undefined },
      acceptanceFromFork: accepted
    };

    // â”€â”€ simulator, same scenario â”€â”€
    const sim = new KaspaSimulatorNode({ automine: false, bootstrapDevAccounts: true } as any);
    const acc = sim.accounts as any;
    const sx = acc.dave.address, sy = acc.carol.address, sz = acc.erin.address;
    const sbal = (addr: string) => sim.ledger.getUtxosByAddress(addr, sim.dag.getVirtualDaaScore()).reduce((s: bigint, u: any) => s + u.amountSompi, 0n).toString();
    const base = [sbal(sx), sbal(sy), sbal(sz)];
    sim.mine(5);
    // faucet funds added outside the DAG after the base snapshot must survive every reorg
    const F = encodeKaspaAddress("kaspasim", 0, new Uint8Array(32).fill(9));
    sim.fund(F, 7n * 100_000_000n);
    const fork = sim.dag.getSink();
    // A branch
    const simTx1 = (await sim.transfer({ from: acc.alice, to: acc.dave, amountSompi: 100n * 100_000_000n })).transactionId;
    const simTx3 = (await sim.transfer({ from: acc.bob, to: acc.erin, amountSompi: 50n * 100_000_000n })).transactionId;
    let tipA = fork;
    for (let i = 0; i < 3; i++) tipA = sim.mine(1, undefined, undefined, [tipA])[0]!.header.hash;
    const simA = { X: sbal(sx), Y: sbal(sy), Z: sbal(sz) };
    // B branch: rewind the ledger to the fork, then the double-spend
    sim.reorganizeToTip(fork);
    const simTx2 = (await sim.transfer({ from: acc.alice, to: acc.carol, amountSompi: 100n * 100_000_000n })).transactionId;
    let tipB = fork;
    for (let i = 0; i < 8; i++) tipB = sim.mine(1, undefined, undefined, [tipB])[0]!.header.hash;
    const merge = sim.mine(1, undefined, undefined, [tipB, tipA])[0]!;
    const ledgerAfterMine = { X: sbal(sx), Y: sbal(sy), Z: sbal(sz), faucet: sbal(F) };
    sim.reorganizeToTip(merge.header.hash);
    const afterReorg = { X: sbal(sx), Y: sbal(sy), Z: sbal(sz), faucet: sbal(F) };
    const vc = await sim.rpc.getVirtualChainFromBlock({ startHash: fork, includeAcceptedTransactionIds: true });
    const ids = vc.acceptedTransactionIds.flatMap((a: any) => a.acceptedTransactionIds);
    out.sim = {
      baseBalances: base.map((b) => b),
      branchA: simA,
      mergeBlock: { selectedParentIsTipB: merge.header.selectedParent === tipB, mergesetBlues: merge.header ? (sim.dag as any).gdStore.getData(merge.header.hash).mergesetBlues.length : undefined, mergesetReds: (sim.dag as any).gdStore.getData(merge.header.hash).mergesetReds.length },
      ledgerRightAfterMiningMerge: ledgerAfterMine,
      afterReorganizeToTip: afterReorg,
      acceptanceFromFork: { addedChainBlocks: vc.addedChainBlockHashes.length, tx1: ids.includes(simTx1), tx2: ids.includes(simTx2), tx3: ids.includes(simTx3) },
      sink: sim.dag.getSink() === merge.header.hash
    };
    sim.close();
    save("exp3-reorg.json", out);
    console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
  } finally {
    await Promise.all([stopNode(A), stopNode(B)]);
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });


