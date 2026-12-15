// Scratch: inspect the JSON shapes of a template block, a mined block with transactions and the genesis.
import { k, startNode, stopNode, template, submit, addrOf, save, type Node } from "./common";
import { blockHeaderHash, hashMerkleRoot } from "../../packages/simulator/src/dag/header-hash";
import { transactionIdV1, transactionId } from "../../packages/simulator/src/crypto/tx-hashing";

const j = (x: any) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

async function main() {
  let n: Node | undefined;
  try {
    n = await startNode("probe4");
    const rpc = n.rpc;
    const info = await rpc.getBlockDagInfo();
    const g = await rpc.getBlock({ hash: info.tipHashes[0], includeTransactions: true });
    console.log("GENESIS", j(g.block).slice(0, 3000));
    const t = await template(rpc, "probe");
    console.log("TEMPLATE", j(t).slice(0, 3000));
    console.log(await submit(rpc, t));
    const t2 = await template(rpc, "probe");
    await submit(rpc, t2);
    const info2 = await rpc.getBlockDagInfo();
    const b = await rpc.getBlock({ hash: info2.sink, includeTransactions: true });
    console.log("BLOCK", j(b.block).slice(0, 4000));
    save("probe4.json", { genesis: g.block, template: t, block: b.block });
  } finally {
    await stopNode(n);
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
