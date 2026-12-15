// Experiment 4 (scratch): facts for round 2 of the DAG parity work, on one isolated rusty-kaspad v2.1.0 simnet node.
// coinbase (mergeset rewards, fees, red reward), chained mempool transactions, max parents, crafted blocks whose
// transactions are invalid in the acceptance context, chain disqualification; dumps the whole DAG with transactions.
import { v1StorageMass } from "../../packages/tx-builder/src/index";
import { KEYS, pushData, p2pkScript } from "./helpers";
import { k, NET, addrOf, startNode, stopNode, save, type Node } from "./common";
import { hashMerkleRoot } from "../../packages/simulator/src/dag/header-hash";
import { transactionIdV0 } from "../../packages/simulator/src/crypto/tx-hashing";
import { rpcTxToSim } from "./check4";

const FEE = 3_000_000n;
const lc = (s: any) => String(s).toLowerCase();
const minerAddress = String(new k.PrivateKey(KEYS.miner.priv).toPublicKey().toAddress(NET).toString());
const spkOfAddr = (a: string) => String(k.payToAddressScript(new k.Address(a)).script).toLowerCase();

interface U { txid: string; index: number; amount: bigint; script: string; blockDaaScore: bigint; isCoinbase: boolean }

/** A signed v0 P2PK spend of `u` (miner key), as RPC JSON, with its id. */
function spend(u: U, outs: Array<{ addr: string; value: bigint }>, opts: { sequence?: bigint; corruptSig?: boolean } = {}): { json: any; id: string } {
  const sequence = opts.sequence ?? 0n;
  const outputs = outs.map((o) => ({ value: o.value, script: spkOfAddr(o.addr) }));
  const cell = (a: bigint, s: string) => ({ amountSompi: a, scriptBytes: s.length / 2, covenantId: false });
  const mass = v1StorageMass([cell(u.amount, u.script)], outputs.map((o) => cell(o.value, o.script)))!;
  const make = (sig: string) => {
    const tx = new k.Transaction({
      version: 0,
      inputs: [{ previousOutpoint: { transactionId: u.txid, index: u.index }, signatureScript: sig, sequence, sigOpCount: 1, utxo: { outpoint: { transactionId: u.txid, index: u.index }, amount: u.amount, scriptPublicKey: new k.ScriptPublicKey(0, u.script), blockDaaScore: u.blockDaaScore, isCoinbase: u.isCoinbase } }],
      outputs: outputs.map((o) => ({ value: o.value, scriptPublicKey: new k.ScriptPublicKey(0, o.script) })),
      lockTime: 0n, subnetworkId: "00".repeat(20), gas: 0n, payload: ""
    });
    tx.storageMass = mass;
    tx.finalize();
    return tx;
  };
  let s = String(k.createInputSignature(make(""), 0, new k.PrivateKey(KEYS.miner.priv), k.SighashType.All)).toLowerCase().slice(2);
  if (opts.corruptSig) s = (s[0] === "0" ? "1" : "0") + s.slice(1);
  const sig = pushData(s);
  const json = {
    version: 0,
    inputs: [{ previousOutpoint: { transactionId: u.txid, index: u.index }, signatureScript: sig, sequence, sigOpCount: 1 }],
    outputs: outputs.map((o) => ({ value: o.value, scriptPublicKey: "0000" + o.script })),
    lockTime: 0n, subnetworkId: "00".repeat(20), gas: 0n, payload: "", storageMass: BigInt(mass), mass: BigInt(mass)
  };
  return { json, id: transactionIdV0(rpcTxToSim(json)) };
}

async function main() {
  let N: Node | undefined;
  const out: any = {};
  const t0 = Date.now();
  try {
    N = await startNode("exp4");
    const rpc = N.rpc;
    const tpl = async (addr: string) => (await rpc.getBlockTemplate({ payAddress: addr, extraData: "" })).block;
    const sub = async (blk: any) => { const r = await rpc.submitBlock({ block: blk, allowNonDAABlocks: true }); const s = JSON.stringify(r); return s.toLowerCase().includes("success") ? "ok" : `REJECT ${s}`; };
    const mine = async (n: number, addr = minerAddress) => { const hs: string[] = []; for (let i = 0; i < n; i++) { const t = await tpl(addr); const r = await sub(t); if (r !== "ok") throw new Error(r); } return hs; };
    const info = () => rpc.getBlockDagInfo();
    const utxos = async (addr: string): Promise<U[]> => ((await rpc.getUtxosByAddresses({ addresses: [addr] })).entries ?? []).map((e: any) => { const x = e.entry ?? e; return { txid: lc(x.outpoint?.transactionId ?? e.outpoint?.transactionId), index: Number(x.outpoint?.index ?? e.outpoint?.index), amount: BigInt(x.amount ?? e.amount), script: lc(x.scriptPublicKey?.script ?? e.scriptPublicKey?.script), blockDaaScore: BigInt(x.blockDaaScore ?? e.blockDaaScore), isCoinbase: Boolean(x.isCoinbase ?? e.isCoinbase) }; });
    const bal = async (addr: string) => (await utxos(addr)).reduce((s, u) => s + u.amount, 0n).toString();
    const settle = () => new Promise((r) => setTimeout(r, 600));
    const getB = async (h: string) => (await rpc.getBlock({ hash: h, includeTransactions: true })).block;

    // 1. linear history, timed
    const tl = Date.now();
    await mine(1100);
    out.linear = { blocks: 1100, ms: Date.now() - tl };
    await settle();
    const daa0 = BigInt((await info()).virtualDaaScore);
    const mUtxos = (await utxos(minerAddress)).sort((a, b) => (a.blockDaaScore < b.blockDaaScore ? -1 : 1));
    out.minerUtxoCount = mUtxos.length;
    const mature = mUtxos.filter((u) => u.isCoinbase && u.blockDaaScore + 1000n <= daa0);
    const immature = mUtxos.filter((u) => u.isCoinbase && u.blockDaaScore + 1000n > daa0 + 50n);
    let mi = 0;
    const nextMature = () => mature[mi++]!;

    // 2. siblings sharing one fee-paying transaction, then the block merging them
    const F = addrOf("fee-recipient");
    const tfee = spend(nextMature(), [{ addr: F, value: 1_000_000_000n }]);
    tfee.json.outputs.push(); // (single output: the rest is the fee)
    out.siblings = { tfee: tfee.id, submit: await rpc.submitTransaction({ transaction: tfee.json, allowOrphan: false }).then(() => "ok", (e: any) => String(e?.message ?? e)) };
    const sibT = [await tpl(addrOf("S1")), await tpl(addrOf("S2")), await tpl(addrOf("S3"))];
    out.siblings.txCounts = sibT.map((t) => t.transactions.length);
    out.siblings.results = [];
    for (const t of sibT) out.siblings.results.push(await sub(t));
    await settle();
    const ib = await info();
    out.siblings.tips = ib.tipHashes.length;
    await mine(1, addrOf("MG"));
    await settle();
    out.siblings.mergeBlock = lc((await info()).sink);
    await mine(1, addrOf("MG2"));
    await settle();
    out.siblings.balances = { S1: await bal(addrOf("S1")), S2: await bal(addrOf("S2")), S3: await bal(addrOf("S3")), MG: await bal(addrOf("MG")), F: await bal(F) };

    // 3. a red block: held template, 140 linear blocks, then submitted, then two blocks merging it
    const held = await tpl(addrOf("RED"));
    await mine(140);
    out.red = { submit: await sub(held) };
    await mine(1, addrOf("RM"));
    await settle();
    out.red.mergeBlock = lc((await info()).sink);
    await mine(1, addrOf("RM2"));
    await settle();
    out.red.balances = { RED: await bal(addrOf("RED")), RM: await bal(addrOf("RM")) };

    // 4. chained mempool transactions
    const U1 = nextMature();
    const P = spend(U1, [{ addr: minerAddress, value: U1.amount - FEE }]);
    const pOut: U = { txid: P.id, index: 0, amount: U1.amount - FEE, script: spkOfAddr(minerAddress), blockDaaScore: 0n, isCoinbase: false };
    const C = spend(pOut, [{ addr: addrOf("C1"), value: pOut.amount - FEE }]);
    out.chained = {
      P: P.id, C: C.id,
      submitP: await rpc.submitTransaction({ transaction: P.json, allowOrphan: false }).then(() => "ok", (e: any) => String(e?.message ?? e)),
      submitC: await rpc.submitTransaction({ transaction: C.json, allowOrphan: false }).then(() => "ok", (e: any) => String(e?.message ?? e))
    };
    const ct1 = await tpl(minerAddress);
    out.chained.template1TxCount = ct1.transactions.length;
    await sub(ct1);
    await settle();
    const ct2 = await tpl(minerAddress);
    out.chained.template2TxCount = ct2.transactions.length;
    await sub(ct2);
    await mine(2);

    // 5. 40 parallel tips, then the template merging them
    const wide = [];
    for (let i = 0; i < 40; i++) wide.push(await tpl(addrOf(`W${i}`)));
    for (const t of wide) await sub(t);
    await settle();
    out.wide = { tips: (await info()).tipHashes.length };
    const wt = await tpl(minerAddress);
    out.wide.templateParents = wt.header.parentsByLevel[0].length;
    await sub(wt);
    await mine(2);

    // 6. crafted block X: a held template + transactions invalid in the merging context, merged by a later block
    await settle();
    const daa1 = BigInt((await info()).virtualDaaScore);
    const imm = (await utxos(minerAddress)).filter((u) => u.isCoinbase && u.blockDaaScore + 1000n > daa1 + 20n).sort((a, b) => (a.blockDaaScore < b.blockDaaScore ? 1 : -1));
    const T1 = spend(imm[0]!, [{ addr: addrOf("I1"), value: imm[0]!.amount - FEE }]); // immature coinbase
    const T2 = spend(nextMature(), [{ addr: addrOf("I2"), value: 1_000_000_000n }], { corruptSig: true }); // bad signature
    const T3 = spend(nextMature(), [{ addr: addrOf("I3"), value: 1_000_000_000n }]); // valid
    const T4 = spend(nextMature(), [{ addr: addrOf("I4"), value: 1_000_000_000n }], { sequence: 1_000_000n }); // sequence lock not met
    const t0x = await tpl(addrOf("X"));
    const rootOk = hashMerkleRoot(t0x.transactions.map(rpcTxToSim)) === lc(t0x.header.hashMerkleRoot);
    await mine(2);
    const X = { header: { ...t0x.header }, transactions: [...t0x.transactions] };
    X.transactions.push(T1.json, T2.json, T3.json, T4.json);
    X.header.hashMerkleRoot = hashMerkleRoot(X.transactions.map(rpcTxToSim));
    const sinkBeforeX = lc((await info()).sink);
    out.crafted = { ids: { T1: T1.id, T2: T2.id, T3: T3.id, T4: T4.id }, templateMerkleReproduced: rootOk, submit: await sub(X) };
    await settle();
    const ix = await info();
    out.crafted.sinkUnchanged = lc(ix.sink) === sinkBeforeX;
    const xHash = ix.tipHashes.map(lc).find((h: string) => h !== lc(ix.sink));
    out.crafted.xHash = xHash;
    await mine(1, addrOf("XM"));
    await settle();
    const xm = lc((await info()).sink);
    const xmB = await getB(xm);
    out.crafted.mergeBlock = { hash: xm, mergesX: (xmB.verboseData.mergeSetBluesHashes ?? []).concat(xmB.verboseData.mergeSetRedsHashes ?? []).map(lc).includes(xHash) };
    await mine(1, addrOf("XM2"));
    await settle();
    const vc = await rpc.getVirtualChainFromBlock({ startHash: sinkBeforeX, includeAcceptedTransactionIds: true });
    const accIds = (vc.acceptedTransactionIds ?? []).flatMap((a: any) => (a.acceptedTransactionIds ?? []).map(lc));
    out.crafted.accepted = { T1: accIds.includes(T1.id), T2: accIds.includes(T2.id), T3: accIds.includes(T3.id), T4: accIds.includes(T4.id) };
    out.crafted.balances = { I1: await bal(addrOf("I1")), I2: await bal(addrOf("I2")), I3: await bal(addrOf("I3")), I4: await bal(addrOf("I4")), X: await bal(addrOf("X")), XM: await bal(addrOf("XM")) };

    // 7. chain disqualification: the virtual's template + an immature-coinbase spend
    const daa2 = BigInt((await info()).virtualDaaScore);
    const imm2 = (await utxos(minerAddress)).filter((u) => u.isCoinbase && u.blockDaaScore + 1000n > daa2 + 20n).sort((a, b) => (a.blockDaaScore < b.blockDaaScore ? 1 : -1));
    const T5 = spend(imm2[0]!, [{ addr: addrOf("J"), value: imm2[0]!.amount - FEE }]);
    const t2 = await tpl(addrOf("D"));
    t2.transactions.push(T5.json);
    t2.header.hashMerkleRoot = hashMerkleRoot(t2.transactions.map(rpcTxToSim));
    const sinkBefore = lc((await info()).sink);
    out.disq = { T5: T5.id, submit: await sub(t2) };
    await settle();
    const id1 = await info();
    const dHash = id1.tipHashes.map(lc).find((h: string) => h !== sinkBefore);
    out.disq.sinkUnchanged = lc(id1.sink) === sinkBefore;
    out.disq.dHash = dHash;
    out.disq.tipsAfter = id1.tipHashes.length;
    out.disq.virtualParents = (id1.virtualParentHashes ?? []).map(lc);
    const z = await tpl(addrOf("Z"));
    out.disq.zParents = z.header.parentsByLevel[0].map(lc);
    await sub(z);
    await mine(3);
    await settle();
    out.disq.dIsChain = (await getB(dHash!)).verboseData.isChainBlock;
    const vc2 = await rpc.getVirtualChainFromBlock({ startHash: sinkBefore, includeAcceptedTransactionIds: true });
    out.disq.T5accepted = (vc2.acceptedTransactionIds ?? []).flatMap((a: any) => (a.acceptedTransactionIds ?? []).map(lc)).includes(T5.id);
    out.disq.balanceJ = await bal(addrOf("J"));

    // 8. the whole DAG with transactions
    const fin = await info();
    const seen = new Map<string, any>();
    const queue: string[] = fin.tipHashes.map(lc);
    while (queue.length) {
      const h = queue.pop()!;
      if (seen.has(h)) continue;
      const b = await getB(h);
      seen.set(h, b);
      for (const p of b.header.parentsByLevel[0] ?? []) if (!seen.has(lc(p))) queue.push(lc(p));
    }
    out.final = { sink: lc(fin.sink), virtualDaaScore: String(fin.virtualDaaScore), pastMedianTime: String(fin.pastMedianTime), tips: fin.tipHashes.map(lc), virtualParents: (fin.virtualParentHashes ?? []).map(lc), blocks: seen.size, bits: [...new Set([...seen.values()].map((b) => b.header.bits))] };
    out.minerAddress = minerAddress;
    out.addrs = Object.fromEntries(["S1", "S2", "S3", "MG", "MG2", "RED", "RM", "RM2", "C1", "X", "XM", "XM2", "D", "Z", "J", "I1", "I2", "I3", "I4", "fee-recipient"].map((l) => [l, addrOf(l)]));
    out.ms = Date.now() - t0;
    save("exp4-dag.json", { blocks: [...seen.values()] });
    save("exp4.json", out);
    console.log(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
  } finally {
    await stopNode(N);
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });


