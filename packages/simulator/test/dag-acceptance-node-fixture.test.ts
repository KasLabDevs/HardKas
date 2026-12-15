import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GENESIS_HASH,
  blockHeaderHash,
  hashMerkleRoot,
  transactionIdV0,
  transactionIdV1,
  transactionHash,
  coinbaseParams,
  calcBlockSubsidy,
  serializeCoinbasePayload,
  genesisCoinbaseTransaction,
  type DagChain,
  type UtxoLedger,
  type KaspaRpcTransaction
} from "../src/index.js";
import { replayNodeDag, rpcTxToSim, type ReplayBlock } from "./helpers/node-replay.js";

/*
 * Hermetic parity of block acceptance, coinbase and chain selection with a DAG recorded from an isolated rusty-kaspad
 * v2.1.0 simnet node (.tmp/dag-parity/exp4-facts.ts → test/fixtures/rusty-kaspad-v2.1.0-simnet-acceptance.json): 1100
 * linear blocks, three siblings carrying one fee transaction, a red block, a chained pair, 40 parallel tips, a held
 * template with four crafted transactions (immature coinbase spend, bad signature, valid, unmet sequence lock) and a
 * block disqualified from the chain (it spends an immature coinbase in its own transactions). Every block is replayed
 * through the simulator's DagChain with the node's hashes, timestamps and transactions; the live twin is
 * dag-parity.simnet.test.ts.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "rusty-kaspad-v2.1.0-simnet-acceptance.json"), "utf8"));
const params = coinbaseParams("simnet");
const SUBSIDY = 5_000_000_000n;

/** Index → node hash (0 = the node's genesis). */
const hashes: string[] = [fx.genesis.h, ...fx.blocks.map((b: any) => b.h)];

function replayBlocks(): ReplayBlock[] {
  return fx.blocks.map((b: any) => {
    const payload = serializeCoinbasePayload(params, {
      blueScore: BigInt(b.bs),
      subsidy: SUBSIDY,
      minerData: { scriptPublicKeyVersion: 0, scriptPublicKey: fx.spks[b.cb.m], extraData: fx.extras[b.cb.x] }
    });
    const coinbase: KaspaRpcTransaction = {
      version: 1,
      inputs: [],
      outputs: b.cb.o.map(([v, s]: [string, number]) => ({ amount: BigInt(v), scriptPublicKey: { version: 0, scriptPublicKey: fx.spks[s] } })),
      lockTime: 0n,
      subnetworkId: "01" + "00".repeat(19),
      gas: 0n,
      payload,
      mass: 0n
    };
    return {
      hash: b.h,
      parents: b.p.map((i: number) => hashes[i]!),
      timestampMs: fx.genesis.timestamp + b.t,
      transactions: [coinbase, ...(b.txs ?? []).map(rpcTxToSim)]
    };
  });
}

let dag: DagChain;
let ledger: UtxoLedger;

describe("block acceptance, coinbase and chain selection match a recorded rusty-kaspad v2.1.0 simnet DAG (hermetic)", () => {
  beforeAll(() => {
    ({ dag, ledger } = replayNodeDag(replayBlocks(), fx.genesis.h));
  }, 120_000);

  it("the genesis coinbase and the compacted coinbases are the node's (transaction ids)", () => {
    expect(genesisCoinbaseTransaction(params).transactionId).toBe(fx.genesis.coinbaseId);
    expect(dag.getBlock(GENESIS_HASH)!.transactionIds).toEqual([fx.genesis.coinbaseId]);
    const blocks = replayBlocks();
    blocks.forEach((b, i) => expect(transactionIdV1(b.transactions[0]!), `block ${i + 1}`).toBe(fx.blocks[i].cb.id));
  });

  it("header hash, hash merkle root, transaction ids and hashes of node blocks are reproduced", () => {
    for (const b of fx.fullBlocks) {
      const h = b.header;
      expect(
        blockHeaderHash({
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
        })
      ).toBe(h.hash);
      // header version 2 (genesis 0); pruning point the genesis (far below the pruning depth), as the simulator reports
      expect(Number(h.version)).toBe(h.hash === fx.genesis.h ? 0 : 2);
      expect(h.pruningPoint).toBe(h.hash === fx.genesis.h ? "00".repeat(32) : fx.genesis.h);
      const txs = b.transactions.map(rpcTxToSim);
      expect(hashMerkleRoot(txs)).toBe(h.hashMerkleRoot);
      txs.forEach((tx: KaspaRpcTransaction, i: number) => {
        expect(tx.version === 0 ? transactionIdV0(tx) : transactionIdV1(tx)).toBe(b.transactionIds[i]);
      });
      // a one-transaction block's hash merkle root is that transaction's hash (merkle.rs calc_hash_merkle_root)
      if (txs.length === 1) expect(transactionHash(txs[0]!)).toBe(h.hashMerkleRoot);
    }
  });

  it("the subsidy schedule gives the node's 5e9 sompi on simnet (calc_block_subsidy, pre-deflationary 10 BPS)", () => {
    for (const b of fx.blocks) expect(calcBlockSubsidy(params, BigInt(b.d))).toBe(SUBSIDY);
  });

  it("every node block is accepted by the simulator's block validation, with the node's DAA and blue scores", () => {
    expect(dag.getAllBlocks()).toHaveLength(fx.blocks.length + 1);
    for (const b of fx.blocks) {
      const block = dag.getBlock(b.h)!;
      expect(block.header.daaScore, b.h).toBe(BigInt(b.d));
      expect(block.header.blueScore, b.h).toBe(BigInt(b.bs));
    }
  });

  it("chain qualification: the node's chain blocks are the simulator's (expected coinbase, valid own transactions); only X and D are disqualified", () => {
    // X (the held template with T1/T2/T4 invalid at its own DAA) and D (an immature coinbase spend) each extended the
    // node's sink with the highest blue work, yet the node kept its sink (facts sinkUnchanged) and the blocks merging
    // them did not select them as parent: verify_expected_utxo_state disqualified both. Every other block qualified.
    expect(fx.facts.crafted.sinkUnchanged && fx.facts.disq.sinkUnchanged).toBe(true);
    const disqualified = fx.blocks.filter((b: any) => dag.isDisqualifiedFromChain(b.h)).map((b: any) => b.h);
    expect(disqualified).toEqual([fx.facts.crafted.xHash, fx.facts.disq.dHash]);
    const mismatches = fx.blocks.filter((b: any) => dag.isChainBlock(b.h) !== (b.chain === 1)).map((b: any) => b.h);
    expect(mismatches).toEqual([]);
  });

  it("the virtual: sink, parents and DAA score are the node's", () => {
    expect(dag.getSink()).toBe(fx.facts.final.sink);
    expect(dag.getVirtualParents()).toEqual(fx.facts.final.virtualParents);
    expect(dag.getVirtualDaaScore()).toBe(BigInt(fx.facts.final.virtualDaaScore));
    expect(dag.getTipHashes()).toEqual(fx.facts.final.tips);
  });

  it("accepted transactions are the node's: the held template's T3 only, never the disqualified block's T5", () => {
    const accepted = (id: string) => dag.findAcceptance(id)?.acceptingBlockHash !== undefined;
    for (const [tag, id] of Object.entries(fx.facts.crafted.ids)) expect(accepted(id as string), tag).toBe(fx.facts.crafted.accepted[tag]);
    expect(accepted(fx.facts.disq.T5)).toBe(fx.facts.disq.T5accepted);
    expect(accepted(fx.facts.siblings.tfee)).toBe(true);
    expect(accepted(fx.facts.chained.P)).toBe(true);
    expect(accepted(fx.facts.chained.C)).toBe(true);
  });

  it("rewards are the node's: per merged blue (subsidy + its accepted fees), red rewards to the merging miner", () => {
    // exp4 labels: F = the siblings' fee transaction's recipient, J = the disqualified block's recipient
    const address = (label: string) => fx.facts.addrs[label === "F" ? "fee-recipient" : label];
    const recorded: Record<string, string> = {
      ...fx.facts.siblings.balances,
      ...fx.facts.red.balances,
      ...fx.facts.crafted.balances,
      J: fx.facts.disq.balanceJ
    };
    const labels = Object.keys(recorded);
    expect(labels).toHaveLength(14);
    for (const l of labels) {
      expect(address(l), l).toBeDefined();
      expect(ledger.getBalance(address(l)), l).toBe(BigInt(recorded[l]!));
    }
  });
});
