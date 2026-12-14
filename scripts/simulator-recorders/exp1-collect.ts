// Experiment 1 (collection): build a wide DAG with real reds on an isolated rusty-kaspad v2.1.0 simnet, dump it.
import { startNode, stopNode, template, submit, mineLinear, fetchDag, save, type Node } from "./common";

async function main() {
  let node: Node | undefined;
  const log: string[] = [];
  try {
    node = await startNode("exp1");
    const { rpc } = node;
    const si = await rpc.getServerInfo();
    log.push(`server ${si.serverVersion} ${si.networkId}`);
    let seq = 0;
    // Phase A: 30 rounds of siblings (width 1..20), all fetched before any is submitted
    const widths: number[] = [];
    for (let r = 0; r < 30; r++) {
      const w = 1 + ((r * 7) % 20);
      widths.push(w);
      const ts = [];
      for (let i = 0; i < w; i++) ts.push(await template(rpc, `w${seq++}`));
      for (const t of ts) {
        const res = await submit(rpc, t);
        if (res !== "ok") log.push(`A r${r}: ${res.slice(0, 200)}`);
      }
    }
    // Phase B: hidden blocks. Hold templates, mine a linear stretch, then submit the held ones (anticone > k=124 → red).
    for (const [held, stretch] of [[3, 140], [2, 30], [1, 10]] as const) {
      const hs = [];
      for (let i = 0; i < held; i++) hs.push(await template(rpc, `h${seq++}`));
      await mineLinear(rpc, stretch, `lin${seq++}`);
      for (const t of hs) {
        const res = await submit(rpc, t, true);
        log.push(`B held(${held},${stretch}): ${res.slice(0, 300)}`);
      }
      await mineLinear(rpc, 2, `m${seq++}`);
    }
    // Phase C: more width after the reds
    for (let r = 0; r < 10; r++) {
      const ts = [];
      for (let i = 0; i < 12; i++) ts.push(await template(rpc, `c${seq++}`));
      for (const t of ts) await submit(rpc, t);
    }
    await mineLinear(rpc, 3, "tail");
    await new Promise((r) => setTimeout(r, 1500));
    const dag = await fetchDag(rpc);
    log.push(`blocks=${dag.blocks.length} genesis=${dag.genesis} tips=${dag.info.tipHashes.length} virtualDaa=${dag.info.virtualDaaScore} pmt=${dag.info.pastMedianTime}`);
    const reds = dag.blocks.reduce((a, b) => a + b.mergeSetReds.length, 0);
    const multi = dag.blocks.filter((b) => b.parents.length > 1).length;
    const maxP = Math.max(...dag.blocks.map((b) => b.parents.length));
    log.push(`multi-parent blocks=${multi} maxParents=${maxP} total reds=${reds} widths=${widths.join(",")}`);
    save("exp1-dag.json", { genesis: dag.genesis, info: { virtualDaaScore: String(dag.info.virtualDaaScore), pastMedianTime: String(dag.info.pastMedianTime), sink: dag.info.sink }, blocks: dag.blocks });
    console.log(log.join("\n"));
  } finally {
    await stopNode(node);
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
