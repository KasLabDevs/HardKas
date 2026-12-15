// Compacts exp4's recorded node DAG (out/exp4-dag.json + out/exp4.json) into the hermetic fixture
// packages/simulator/test/fixtures/rusty-kaspad-v2.1.0-simnet-acceptance.json, and checks that every coinbase rebuilt
// from the compact form has the node's transaction id.
import fs from "node:fs";
import path from "node:path";
import { OUT, FIXTURES } from "./paths";
import { rpcTxToSim } from "./check4";
import { coinbaseParams, deserializeCoinbasePayload, serializeCoinbasePayload } from "../../packages/simulator/src/dag/coinbase";
import { transactionIdV1 } from "../../packages/simulator/src/crypto/tx-hashing";

const dag = JSON.parse(fs.readFileSync(path.join(OUT, "exp4-dag.json"), "utf8"));
const facts = JSON.parse(fs.readFileSync(path.join(OUT, "exp4.json"), "utf8"));
const probe = JSON.parse(fs.readFileSync(path.join(OUT, "probe4.json"), "utf8"));
const params = coinbaseParams("simnet");

const genesis = probe.genesis;
const all: any[] = dag.blocks.filter((b: any) => b.header.hash !== genesis.header.hash);
const byHash = new Map<string, any>(all.map((b) => [b.header.hash, b]));

// topological order (Kahn), ties by hash
const indeg = new Map<string, number>();
const children = new Map<string, string[]>();
for (const b of all) {
  const ps: string[] = b.header.parentsByLevel[0];
  indeg.set(b.header.hash, ps.filter((p) => byHash.has(p)).length);
  for (const p of ps) (children.get(p) ?? children.set(p, []).get(p)!).push(b.header.hash);
}
const ready = all.filter((b) => indeg.get(b.header.hash) === 0).map((b) => b.header.hash).sort();
const order: string[] = [];
while (ready.length) {
  const h = ready.shift()!;
  order.push(h);
  for (const c of children.get(h) ?? []) {
    indeg.set(c, indeg.get(c)! - 1);
    if (indeg.get(c) === 0) {
      ready.push(c);
      ready.sort();
    }
  }
}
if (order.length !== all.length) throw new Error("not a DAG");

const index = new Map<string, number>([[genesis.header.hash, 0]]);
order.forEach((h, i) => index.set(h, i + 1));
const spks: string[] = [];
const extras: string[] = [];
const idx = (list: string[], v: string) => {
  let i = list.indexOf(v);
  if (i < 0) i = list.push(v) - 1;
  return i;
};
const t0 = Number(genesis.header.timestamp);
const strip = (t: any) => {
  const { verboseData, ...rest } = t;
  return { ...rest, outputs: rest.outputs.map(({ verboseData: _v, ...o }: any) => o) };
};

let rebuilt = 0;
const blocks = order.map((h) => {
  const b = byHash.get(h)!;
  const cb = b.transactions[0];
  const data = deserializeCoinbasePayload(params, cb.payload);
  if (data.subsidy !== 5_000_000_000n) throw new Error(`subsidy ${data.subsidy} at ${h}`);
  if (data.blueScore !== BigInt(b.header.blueScore)) throw new Error("payload blue score");
  const m = idx(spks, data.minerData.scriptPublicKey);
  const x = idx(extras, data.minerData.extraData);
  const o = cb.outputs.map((out: any) => [String(out.value), idx(spks, String(out.scriptPublicKey).slice(4))]);
  // rebuild the coinbase from the compact form and compare ids
  const payload = serializeCoinbasePayload(params, { blueScore: data.blueScore, subsidy: data.subsidy, minerData: { scriptPublicKeyVersion: 0, scriptPublicKey: spks[m]!, extraData: extras[x]! } });
  const re = rpcTxToSim({ ...cb, payload, outputs: o.map(([v, s]: any) => ({ value: v, scriptPublicKey: "0000" + spks[s] })) });
  if (transactionIdV1(re) !== b.verboseData.transactionIds[0]) throw new Error(`coinbase rebuild mismatch at ${h}`);
  rebuilt++;
  const txs = b.transactions.slice(1).map(strip);
  return {
    h,
    p: b.header.parentsByLevel[0].map((p: string) => index.get(p)),
    t: Number(b.header.timestamp) - t0,
    d: Number(b.header.daaScore),
    bs: Number(b.header.blueScore),
    cb: { m, x, o, id: b.verboseData.transactionIds[0] },
    ...(txs.length ? { txs, ids: b.verboseData.transactionIds.slice(1) } : {}),
    chain: b.verboseData.isChainBlock ? 1 : 0
  };
});

// a few full blocks (header + transactions) for the header hash, merkle root and id checks
const withTxs = all.filter((b) => b.transactions.length > 1).map((b) => b.header.hash);
const multiParent = all.filter((b) => b.header.parentsByLevel[0].length > 2).map((b) => b.header.hash).slice(0, 3);
const sampleHashes = [...new Set([order[0], order[500], ...withTxs, ...multiParent])];
const fullBlocks = [genesis, ...sampleHashes.map((h) => byHash.get(h))].map((b: any) => ({
  header: b.header,
  transactions: b.transactions.map(strip),
  transactionIds: b.verboseData.transactionIds
}));

const fixture = {
  source:
    "rusty-kaspad v2.1.0, isolated simnet (10 BPS, K = 124), recorded 2026-12-03 by exp4-facts.ts (scripts/simulator-recorders): 1100 linear blocks, " +
    "three siblings with one fee transaction, a red block, a chained pair, 40 parallel tips, a held template with invalid transactions, " +
    "a block disqualified from the chain",
  note:
    "blocks are in topological order; index 0 is the genesis; p = parent indexes (the first is the selected parent); t = ms after the genesis " +
    "timestamp; d/bs = DAA score / blue score; cb = coinbase: m/x = miner script / extra data indexes (payload subsidy 5e9), o = outputs " +
    "[sompi, script index], id = the node's transaction id; txs = the other transactions as the node's RPC returned them, ids = their ids; " +
    "chain = isChainBlock at the end of the recording",
  genesis: { h: genesis.header.hash, timestamp: t0, coinbaseId: genesis.verboseData.transactionIds[0] },
  spks,
  extras,
  blocks,
  fullBlocks,
  facts: {
    linearBlocks: facts.linear.blocks,
    minerUtxoCount: facts.minerUtxoCount,
    siblings: facts.siblings,
    red: facts.red,
    chained: facts.chained,
    wide: facts.wide,
    crafted: facts.crafted,
    disq: facts.disq,
    final: facts.final,
    minerAddress: facts.minerAddress,
    addrs: facts.addrs
  }
};
const outPath = path.join(FIXTURES, "rusty-kaspad-v2.1.0-simnet-acceptance.json");
fs.writeFileSync(outPath, JSON.stringify(fixture));
console.log(`blocks ${blocks.length}, coinbases rebuilt ${rebuilt}, spks ${spks.length}, extras ${extras.length}, full ${fullBlocks.length}, bytes ${fs.statSync(outPath).size}`);
