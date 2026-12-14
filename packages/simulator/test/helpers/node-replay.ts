// Replays blocks recorded from (or fetched live from) a rusty-kaspad simnet node through the simulator's DagChain, with
// the node's own hashes, timestamps and transactions (DagChain.submitBlock), so the simulator's acceptance, coinbase,
// chain qualification and virtual rules run on the node's very DAG. Used by dag-acceptance-node-fixture.test.ts
// (recorded) and dag-parity.simnet.test.ts (live).

import { DagChain, GENESIS_HASH, UtxoLedger, type KaspaRpcTransaction } from "../../src/index.js";

/** A transaction as the node's RPC returns it (bigints as strings or numbers, script public keys as "vvvv"+script). */
export function rpcTxToSim(t: any): KaspaRpcTransaction {
  return {
    version: Number(t.version),
    inputs: (t.inputs ?? []).map((i: any) => ({
      previousOutpoint: { transactionId: String(i.previousOutpoint.transactionId), index: Number(i.previousOutpoint.index) },
      signatureScript: i.signatureScript ?? "",
      sequence: BigInt(i.sequence),
      sigOpCount: Number(i.sigOpCount ?? 0),
      ...(i.computeBudget !== undefined ? { computeBudget: Number(i.computeBudget) } : {})
    })),
    outputs: (t.outputs ?? []).map((o: any) => {
      // "vvvv"+script (serialized), or { version, script } (a live RpcClient object)
      const spk = o.scriptPublicKey;
      const s = typeof spk === "string" ? spk : Number(spk.version).toString(16).padStart(4, "0") + String(spk.script ?? spk.scriptPublicKey);
      return {
        amount: BigInt(o.value),
        scriptPublicKey: { version: parseInt(s.slice(0, 4), 16), scriptPublicKey: s.slice(4).toLowerCase() },
        ...(o.covenant ? { covenant: { authorizingInput: Number(o.covenant.authorizingInput), covenantId: String(o.covenant.covenantId) } } : {})
      };
    }),
    lockTime: BigInt(t.lockTime),
    subnetworkId: String(t.subnetworkId),
    gas: BigInt(t.gas),
    payload: t.payload ?? "",
    mass: BigInt(t.storageMass ?? t.mass ?? 0)
  };
}

export interface ReplayBlock {
  readonly hash: string;
  /** The node's direct parents, in the node's order. */
  readonly parents: ReadonlyArray<string>;
  readonly timestampMs: number;
  /** Coinbase first. */
  readonly transactions: ReadonlyArray<KaspaRpcTransaction>;
}

/**
 * Adds `blocks` (parents before children; the node's genesis excluded) to a fresh simnet DagChain whose genesis stands
 * for `nodeGenesisHash`. Returns the DAG and its virtual's UTXO set.
 */
export function replayNodeDag(
  blocks: ReadonlyArray<ReplayBlock>,
  nodeGenesisHash: string,
  params: { k?: number; mergeDepth?: number; finalityDepth?: number } = {}
): { dag: DagChain; ledger: UtxoLedger } {
  const dag = new DagChain({ networkId: "simnet", ...params });
  const ledger = new UtxoLedger();
  const mapHash = (h: string) => (h === nodeGenesisHash ? GENESIS_HASH : h);
  for (const b of blocks) {
    dag.submitBlock({ hash: b.hash, parents: b.parents.map(mapHash), timestampMs: b.timestampMs, transactions: b.transactions }, ledger);
  }
  return { dag, ledger };
}
