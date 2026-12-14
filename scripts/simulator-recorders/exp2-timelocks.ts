// Experiment 2b: timelock boundaries (tx lockTime by DAA and by time, sequence lock, script CLTV, script CSV) on the node,
// compared with validateTransactionScripts at the node's real DAA / past median time, and with the simulator NODE's own
// DAA / time model after the same number of mined blocks.
import { v1StorageMass } from "../../packages/tx-builder/src/index";
import { validateTransactionScripts } from "../../packages/simulator/src/ledger/script-engine";
import { KaspaSimulatorNode } from "../../packages/simulator/src/simulator-node";
import { KEYS, pushData, pushU64Le, p2pkScript, p2shScript } from "./helpers";
import { k, NET, startNode, stopNode, save, fetchDag, type Node } from "./common";

const SUBNET = "00".repeat(20);
const FEE = 3_000_000n;
const VAL = 1_000_000_000n;

interface Utxo { txid: string; index: number; amount: bigint; script: string; blockDaaScore: bigint; isCoinbase: boolean }
interface In { utxo: Utxo; sequence: bigint; sig: (s: (key: any) => string) => string }
interface Desc { lockTime: bigint; inputs: In[]; outputs: { value: bigint; script: string }[] }

const minerAddress = () => String(new k.PrivateKey(KEYS.miner.priv).toPublicKey().toAddress(NET).toString());
const addrOfScript = (script: string) => String(k.addressFromScriptPublicKey(new k.ScriptPublicKey(0, script), NET).toString());

function wasmTx(d: Desc, sigs: string[]): any {
  const tx = new k.Transaction({
    version: 0,
    inputs: d.inputs.map((i, n) => ({
      previousOutpoint: { transactionId: i.utxo.txid, index: i.utxo.index }, signatureScript: sigs[n] ?? "", sequence: i.sequence, sigOpCount: 1,
      utxo: { outpoint: { transactionId: i.utxo.txid, index: i.utxo.index }, amount: i.utxo.amount, scriptPublicKey: new k.ScriptPublicKey(0, i.utxo.script), blockDaaScore: i.utxo.blockDaaScore, isCoinbase: i.utxo.isCoinbase }
    })),
    outputs: d.outputs.map((o) => ({ value: o.value, scriptPublicKey: new k.ScriptPublicKey(0, o.script) })),
    lockTime: d.lockTime, subnetworkId: SUBNET, gas: 0n, payload: ""
  });
  const cell = (amount: bigint, script: string) => ({ amountSompi: amount, scriptBytes: script.length / 2, covenantId: false });
  tx.storageMass = v1StorageMass(d.inputs.map((i) => cell(i.utxo.amount, i.utxo.script)), d.outputs.map((o) => cell(o.value, o.script)))!;
  tx.finalize();
  return tx;
}
function signed(d: Desc): { tx: any; sigs: string[] } {
  const u = wasmTx(d, []);
  const sigs = d.inputs.map((inp, n) => inp.sig((key) => String(k.createInputSignature(u, n, new k.PrivateKey(key.priv), k.SighashType.All)).toLowerCase().slice(2)));
  return { tx: wasmTx(d, sigs), sigs };
}
const simTx = (d: Desc, sigs: string[]) => ({
  version: 0,
  inputs: d.inputs.map((i, n) => ({ previousOutpoint: { transactionId: i.utxo.txid, index: i.utxo.index }, signatureScript: sigs[n] ?? "", sequence: i.sequence, sigOpCount: 1 })),
  outputs: d.outputs.map((o) => ({ amount: o.value, scriptPublicKey: { version: 0, scriptPublicKey: o.script } })),
  lockTime: d.lockTime, subnetworkId: SUBNET, gas: 0n, payload: ""
});
const simUtxo = (u: Utxo, daa?: bigint) => ({ transactionId: u.txid, index: u.index, address: "x", amountSompi: u.amount, scriptPublicKey: u.script, scriptPublicKeyVersion: 0, blockDaaScore: daa ?? u.blockDaaScore, isCoinbase: u.isCoinbase });

async function main() {
  let node: Node | undefined;
  try {
    node = await startNode("exp2");
    const { rpc } = node;
    const vs = async () => { const i = await rpc.getBlockDagInfo(); return { daa: BigInt(i.virtualDaaScore), pmt: BigInt(i.pastMedianTime) }; };
    let mined = 0;
    const mine = async (n: number) => { for (let i = 0; i < n; i++) { const t = await rpc.getBlockTemplate({ payAddress: minerAddress(), extraData: "" }); await rpc.submitBlock({ block: t.block, allowNonDAABlocks: false }); mined++; } };
    const utxos = async (addresses: string[]): Promise<Utxo[]> => ((await rpc.getUtxosByAddresses({ addresses })).entries ?? []).map((e: any) => { const x = e.entry ?? e; return { txid: String(x.outpoint?.transactionId ?? e.outpoint?.transactionId).toLowerCase(), index: Number(x.outpoint?.index ?? e.outpoint?.index), amount: BigInt(x.amount ?? e.amount), script: String(x.scriptPublicKey?.script ?? e.scriptPublicKey?.script).toLowerCase(), blockDaaScore: BigInt(x.blockDaaScore ?? e.blockDaaScore), isCoinbase: Boolean(x.isCoinbase ?? e.isCoinbase) }; });

    await mine(1100);
    await new Promise((r) => setTimeout(r, 500));
    let { daa } = await vs();
    const mature = (await utxos([minerAddress()])).filter((u) => u.isCoinbase && u.blockDaaScore + 1000n <= daa).sort((a, b) => (a.amount > b.amount ? -1 : 1));
    // plan the vectors' redeem scripts now; CLTV/CSV operands depend on D, so script-CLTV uses a relative design (see below)
    const TRUE = "51";
    const outs: { tag: string; redeem: string }[] = [];
    for (const t of ["LD-1", "LD0", "LD+1", "LT-1", "LT0", "LT+1", "SQ-1", "SQ0", "SQ+1"]) outs.push({ tag: t, redeem: TRUE });
    // script CLTV: tx lockTime fixed at 1000 (final), operand 999/1000/1001 ; script CSV: input sequence 3, operand 2/3/4
    for (const L of [999n, 1000n, 1001n]) outs.push({ tag: `SCLTV${L}`, redeem: `${pushU64Le(L)}b051` });
    for (const c of [2n, 3n, 4n]) outs.push({ tag: `SCSV${c}`, redeem: `${pushU64Le(c)}b151` });
    const need = VAL * BigInt(outs.length) + 2n * FEE;
    const ins: Utxo[] = []; let sum = 0n;
    for (const u of mature) { ins.push(u); sum += u.amount; if (sum >= need) break; }
    const fundD: Desc = { lockTime: 0n, inputs: ins.map((u) => ({ utxo: u, sequence: 0n, sig: (s) => pushData(s(KEYS.miner)) })), outputs: [...outs.map((o) => ({ value: VAL, script: p2shScript(o.redeem) })), { value: sum - VAL * BigInt(outs.length) - FEE, script: p2pkScript(KEYS.miner.xonly) }] };
    const fund = signed(fundD);
    await rpc.submitTransaction({ transaction: fund.tx, allowOrphan: false });
    const minedBeforeFundBlock = mined;
    await mine(1);
    await mine(5);
    await new Promise((r) => setTimeout(r, 500));
    const fid = String(fund.tx.id).toLowerCase();
    const fu = (await utxos([...new Set(outs.map((o) => addrOfScript(p2shScript(o.redeem))))])).filter((u) => u.txid === fid);
    const U: Record<string, Utxo> = {};
    outs.forEach((o, i) => { U[o.tag] = fu.find((x) => x.index === i)!; });
    const st = await vs();
    const D = st.daa, P = st.pmt;
    const Uf = U["SQ0"]!.blockDaaScore;

    // the simulator NODE after the same number of mined blocks (its own DAA and time model)
    // the simulator NODE mines the same number of blocks with the node's block timestamps as its clock
    const nodeDag = await fetchDag(rpc);
    const nodeTs = nodeDag.blocks.filter((b) => b.hash !== nodeDag.genesis).map((b) => Number(b.timestamp));
    let tsIdx = 0;
    const sim = new KaspaSimulatorNode({ automine: false, clock: () => nodeTs[Math.min(tsIdx, nodeTs.length - 1)]! } as any);
    const simMine = (n: number) => { const out = []; for (let i = 0; i < n; i++) { out.push(sim.mine(1)[0]!); tsIdx++; } return out; };
    simMine(minedBeforeFundBlock);
    const [simFundBlock] = simMine(1);
    simMine(5);
    const simDaa = sim.dag.getVirtualDaaScore();
    const simPmt = sim.dag.getPastMedianTimeMs();
    // the UTXO DAA score of a funding output: the DAA score of what accepted the funding block (as on the node)
    const simUf = simFundBlock!.header.daaScore + 1n;
    sim.close();

    const rows: any[] = [];
    const run = async (tag: string, d: Desc) => {
      const { tx, sigs } = signed(d);
      let nodeOk = false, msg = "accepted";
      try { await rpc.submitTransaction({ transaction: tx, allowOrphan: false }); nodeOk = true; } catch (e: any) { msg = String(e?.message ?? e).slice(0, 160); }
      const a = validateTransactionScripts(simTx(d, sigs) as any, d.inputs.map((i) => simUtxo(i.utxo)) as any, D, { pastMedianTimeMs: P });
      const b = validateTransactionScripts(simTx(d, sigs) as any, d.inputs.map((i) => simUtxo(i.utxo, simUf)) as any, simDaa, { pastMedianTimeMs: simPmt });
      rows.push({ tag, lockTime: String(d.lockTime), seq: String(d.inputs[0]!.sequence), node: nodeOk ? "ACCEPT" : "REJECT", simAtNodeState: a.valid ? "ACCEPT" : "REJECT", simNodeOwnModel: b.valid ? "ACCEPT" : "REJECT", nodeMsg: msg, simMsg: a.valid ? "" : String(a.error).slice(0, 120) });
    };
    const p2sh = (tag: string, redeem: string, seq: bigint): In => ({ utxo: U[tag]!, sequence: seq, sig: () => pushData(redeem) });
    const v = (tag: string, redeem: string, lockTime: bigint, seq: bigint): Desc => ({ lockTime, inputs: [p2sh(tag, redeem, seq)], outputs: [{ value: VAL - FEE, script: p2pkScript(KEYS.miner.xonly) }] });

    await run("LD-1", v("LD-1", TRUE, D - 1n, 0n));
    await run("LD0", v("LD0", TRUE, D, 0n));
    await run("LD+1", v("LD+1", TRUE, D + 1n, 0n));
    await run("LT-1", v("LT-1", TRUE, P - 1n, 0n));
    await run("LT0", v("LT0", TRUE, P, 0n));
    await run("LT+1", v("LT+1", TRUE, P + 1n, 0n));
    const age = D - Uf;
    await run("SQ-1", v("SQ-1", TRUE, 0n, age - 1n));
    await run("SQ0", v("SQ0", TRUE, 0n, age));
    await run("SQ+1", v("SQ+1", TRUE, 0n, age + 1n));
    for (const L of [999n, 1000n, 1001n]) await run(`SCLTV${L}`, v(`SCLTV${L}`, `${pushU64Le(L)}b051`, 1000n, 0n));
    for (const c of [2n, 3n, 4n]) await run(`SCSV${c}`, v(`SCSV${c}`, `${pushU64Le(c)}b151`, 0n, 3n));

    const n = rows.length;
    const res = {
      nodeState: { virtualDaa: String(D), pastMedianTimeMs: String(P), fundingUtxoBlockDaa: String(Uf), blocksMinedOnNode: mined, wallClockAtEnd: Date.now() },
      simNodeState: { virtualDaa: String(simDaa), pastMedianTimeMs: String(simPmt), fundingBlockDaa: String(simUf), blocksMined: minedBeforeFundBlock + 6 },
      simAtNodeStateMatches: `${rows.filter((r) => r.node === r.simAtNodeState).length}/${n}`,
      simNodeOwnModelMatches: `${rows.filter((r) => r.node === r.simNodeOwnModel).length}/${n}`,
      rows
    };
    save("exp2-timelocks.json", res);
    console.log(JSON.stringify(res, null, 1));
  } finally {
    await stopNode(node);
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });

