// Scratch: check the hashing ports on recorded node blocks (probe4.json / exp4 output).
import fs from "node:fs";
import path from "node:path";
import { OUT } from "./paths";
import { blockHeaderHash, hashMerkleRoot } from "../../packages/simulator/src/dag/header-hash";
import { transactionIdV1, transactionIdV0, transactionHash } from "../../packages/simulator/src/crypto/tx-hashing";

export function rpcTxToSim(t: any): any {
  return {
    version: Number(t.version),
    inputs: (t.inputs ?? []).map((i: any) => ({
      previousOutpoint: { transactionId: i.previousOutpoint.transactionId, index: Number(i.previousOutpoint.index) },
      signatureScript: i.signatureScript ?? "",
      sequence: BigInt(i.sequence),
      sigOpCount: Number(i.sigOpCount ?? 0),
      ...(i.computeBudget !== undefined ? { computeBudget: Number(i.computeBudget) } : {})
    })),
    outputs: (t.outputs ?? []).map((o: any) => {
      const s = String(o.scriptPublicKey);
      return {
        amount: BigInt(o.value),
        scriptPublicKey: { version: parseInt(s.slice(0, 4), 16), scriptPublicKey: s.slice(4) },
        ...(o.covenant ? { covenant: { authorizingInput: Number(o.covenant.authorizingInput), covenantId: o.covenant.covenantId } } : {})
      };
    }),
    lockTime: BigInt(t.lockTime),
    subnetworkId: t.subnetworkId,
    gas: BigInt(t.gas),
    payload: t.payload ?? "",
    mass: BigInt(t.storageMass ?? t.mass ?? 0)
  };
}

export function headerFields(h: any) {
  return {
    version: Number(h.version),
    parentsByLevel: h.parentsByLevel,
    hashMerkleRoot: h.hashMerkleRoot,
    acceptedIdMerkleRoot: h.acceptedIdMerkleRoot,
    utxoCommitment: h.utxoCommitment,
    timestamp: BigInt(h.timestamp),
    bits: Number(h.bits),
    nonce: BigInt(h.nonce),
    daaScore: BigInt(h.daaScore),
    blueScore: BigInt(h.blueScore),
    blueWork: BigInt("0x" + h.blueWork),
    pruningPoint: h.pruningPoint
  };
}

export function checkBlock(b: any): string[] {
  const errs: string[] = [];
  const hh = blockHeaderHash(headerFields(b.header));
  if (hh !== b.header.hash) errs.push(`header hash ${hh} != ${b.header.hash}`);
  const txs = b.transactions.map(rpcTxToSim);
  const mr = hashMerkleRoot(txs);
  if (mr !== b.header.hashMerkleRoot) errs.push(`merkle ${mr} != ${b.header.hashMerkleRoot}`);
  b.transactions.forEach((t: any, i: number) => {
    const s = txs[i];
    const id = s.version === 0 ? transactionIdV0(s) : transactionIdV1(s);
    if (t.verboseData && id !== t.verboseData.transactionId) errs.push(`tx${i} id ${id} != ${t.verboseData.transactionId}`);
    const th = transactionHash(s);
    if (t.verboseData && th !== t.verboseData.hash) errs.push(`tx${i} hash ${th} != ${t.verboseData.hash}`);
  });
  return errs;
}

if (process.argv[2]) {
  const d = JSON.parse(fs.readFileSync(path.join(OUT, process.argv[2]), "utf8"));
  const blocks: any[] = d.blocks ?? [d.genesis, d.block];
  let ok = 0;
  for (const b of blocks) {
    const e = checkBlock(b);
    if (e.length) console.log(b.header.hash, e);
    else ok++;
  }
  console.log(`ok ${ok}/${blocks.length}`);
}
