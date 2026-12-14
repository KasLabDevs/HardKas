import { describe, it, expect } from "vitest";
import {
  CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS,
  DagChain,
  GENESIS_HASH,
  Mempool,
  UtxoLedger,
  computeTransactionId,
  createDefaultDevAccounts,
  createKaspaSimulator,
  type KaspaRpcTransaction
} from "../src/index.js";
import { ACCEPTED_TRANSACTION_EXPIRE_INTERVAL_DAA } from "../src/mempool/mempool.js";
import { r0SuccinctVerifierAvailable } from "../src/script/r0-succinct.js";

/*
 * Smaller rules of rusty-kaspa v2.1.0, read from its sources (hermetic):
 *  - a submitted block's timestamp: TimeTooFarIntoTheFuture (pre_ghostdag_validation.rs
 *    check_block_timestamp_in_isolation, before the parents) and TimeTooOld (post_pow_validation.rs
 *    check_median_timestamp);
 *  - the header rules' order: DAA score and bits (pre_pow_validation.rs) before the timestamp against the past median
 *    time, the mergeset size and the merge depth (post_pow_validation.rs);
 *  - the accepted-transaction cache keeps the DAA score of the last block that carried a transaction
 *    (accepted_transactions.rs `add`);
 *  - removing an orphan removes its orphan redeemers, with or without `remove_redeemers` (remove_transaction.rs);
 *  - a simulator made to stand for a node that knows fewer blocks forgets the transactions of the others.
 */

const miner = createDefaultDevAccounts("simnet").miner;
const NOW = 1_800_000_000_000;

const thrown = (fn: () => unknown): { code: string | undefined; message: string } => {
  try {
    fn();
  } catch (e) {
    return { code: (e as { code?: string }).code, message: String((e as Error).message) };
  }
  return { code: "ok", message: "" };
};

function fresh() {
  const dag = new DagChain({ networkId: "simnet", now: () => NOW });
  const ledger = new UtxoLedger();
  const add = (parents: string[], over: { timestampMs?: number; daaScore?: bigint } = {}) =>
    dag.submitBlock({ parents, transactions: [], minerScriptPublicKey: miner.scriptPublicKey, minerAddress: miner.address, ...over }, ledger).header.hash;
  return { dag, ledger, add };
}

/** The parent GHOSTDAG selects first: the highest blue work, then the highest hash. */
function selectedFirst(dag: DagChain, parents: string[]): string[] {
  const key = (h: string) => dag.getGhostdagData(h)?.blueWork ?? 0n;
  const sp = [...parents].sort((a, b) => (key(a) !== key(b) ? (key(a) > key(b) ? -1 : 1) : a > b ? -1 : 1))[0]!;
  return [sp, ...parents.filter((p) => p !== sp)];
}

describe("a submitted block's timestamp", () => {
  it("TimeTooFarIntoTheFuture: more than 132 s ahead of the clock is refused, exactly 132 s is accepted", () => {
    const { dag, add } = fresh();
    expect(CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS).toBe(132_000);
    const max = NOW + CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS;
    const r = thrown(() => add([GENESIS_HASH], { timestampMs: max + 1 }));
    expect(r.code).toBe("TimeTooFarIntoTheFuture");
    expect(r.message).toContain(`the block timestamp is too far into the future: block timestamp is ${max + 1} but maximum timestamp allowed is ${max}`);
    expect(dag.getAllBlocks()).toHaveLength(1);
    expect(thrown(() => add([GENESIS_HASH], { timestampMs: max })).code).toBe("ok");
  });

  it("TimeTooFarIntoTheFuture comes before the parents are looked at", () => {
    const { add } = fresh();
    expect(thrown(() => add([], { timestampMs: NOW + CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS + 1 })).code).toBe("TimeTooFarIntoTheFuture");
    expect(thrown(() => add([], { timestampMs: NOW })).code).toBe("NoParents");
  });

  it("TimeTooOld: a timestamp at the past median time is refused, one millisecond later is accepted", () => {
    const { dag, add } = fresh();
    const a = add([GENESIS_HASH]);
    const pmt = Number(dag.getPastMedianTimeMs()); // of the virtual, whose parent is `a`: the same as a block on `a`
    const r = thrown(() => add([a], { timestampMs: pmt }));
    expect(r.code).toBe("TimeTooOld");
    expect(r.message).toContain(`block timestamp of ${pmt} is not after expected ${pmt}`);
    expect(thrown(() => add([a], { timestampMs: pmt + 1 })).code).toBe("ok");
  });

  it("a block the simulator stamps itself passes both rules", () => {
    const { add } = fresh();
    const a = add([GENESIS_HASH]);
    expect(thrown(() => add([a])).code).toBe("ok");
  });
});

describe("the header rules' order", () => {
  it("a wrong DAA score is reported before a mergeset that is too big, and before a timestamp that is too old", () => {
    const { dag, add } = fresh();
    // six groups of 50 siblings, each merged by one block: a block on the six mergers merges 5 × 51 = 255 blocks
    const mergers = Array.from({ length: 6 }, () => {
      const group = Array.from({ length: 50 }, () => add([GENESIS_HASH]));
      return add(selectedFirst(dag, group));
    });
    const parents = selectedFirst(dag, mergers);
    expect(thrown(() => add(parents)).code).toBe("MergeSetTooBig");
    expect(thrown(() => add(parents, { daaScore: 1n })).code).toBe("UnexpectedHeaderDaaScore");
    expect(thrown(() => add(parents, { timestampMs: 1 })).code).toBe("TimeTooOld");
    expect(thrown(() => add(parents, { daaScore: 1n, timestampMs: 1 })).code).toBe("UnexpectedHeaderDaaScore");
  });
});

describe("mempool details", () => {
  function tx(n: number, spends?: { transactionId: string; index: number }): KaspaRpcTransaction {
    return {
      version: 0,
      inputs: [{ previousOutpoint: spends ?? { transactionId: (0xb000 + n).toString(16).padStart(64, "0"), index: 0 }, signatureScript: "41" + "00".repeat(64) + "01", sequence: 0n, sigOpCount: 1 }],
      outputs: [{ amount: 100_000_000n, scriptPublicKey: { version: 0, scriptPublicKey: miner.scriptPublicKey.replace(/^0000/, "") } }],
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: ""
    };
  }

  it("the accepted cache keeps the DAA score of the last block that carried the transaction", () => {
    const mempool = new Mempool();
    const ledger = new UtxoLedger();
    const t = tx(1);
    const id = computeTransactionId(t);
    mempool.handleNewBlockTransactions([t], 10n, { ledger, virtualDaaScore: 10n });
    mempool.handleNewBlockTransactions([t], 1000n, { ledger, virtualDaaScore: 1000n });
    // past the first block's expiry (10 + 1200) and within the second's (1000 + 1200): the node still remembers it
    const at = 10n + ACCEPTED_TRANSACTION_EXPIRE_INTERVAL_DAA + 90n;
    mempool.handleNewBlockTransactions([], at, { ledger, virtualDaaScore: at });
    expect(mempool.hasAcceptedTransaction(id)).toBe(true);
    const later = 1000n + ACCEPTED_TRANSACTION_EXPIRE_INTERVAL_DAA + 200n;
    mempool.handleNewBlockTransactions([], later, { ledger, virtualDaaScore: later });
    expect(mempool.hasAcceptedTransaction(id)).toBe(false);
  });

  it("removing an orphan removes the orphans that spend it, with or without redeemers", () => {
    for (const withRedeemers of [false, true]) {
      const mempool = new Mempool(undefined, { unsafeRpc: true });
      const ledger = new UtxoLedger();
      const first = tx(2);
      const firstId = computeTransactionId(first);
      const second = tx(3, { transactionId: firstId, index: 0 });
      const secondId = computeTransactionId(second);
      for (const t of [first, second]) {
        const r = mempool.submitTransaction(t, ledger, 100n, {}, { orphan: "allowed" });
        expect(r.ok && r.orphan).toBe(true);
      }
      expect(mempool.getAllOrphans()).toHaveLength(2);
      expect(mempool.removeTransactionWithRedeemers(firstId, withRedeemers).sort()).toEqual([firstId, secondId].sort());
      expect(mempool.getAllOrphans()).toHaveLength(0);
    }
  });

  it("the verifier module's availability is a boolean, never an exception", () => {
    expect(r0SuccinctVerifierAvailable()).toBe(true);
  });
});

describe("reorganizeToTip and the accepted cache", () => {
  it("a transaction of a block the node no longer knows can be submitted again; one of a known block is still accepted", async () => {
    const sim = createKaspaSimulator({ networkId: "simnet", automine: false, bootstrapDevAccounts: true });
    const { alice, bob } = sim.accounts;
    const kept = await sim.transfer({ from: alice, to: bob, amountSompi: 100_000_000n });
    const [carrierOfKept] = sim.mine(1);
    const [target] = sim.mine(1); // accepts `kept`
    const gone = await sim.transfer({ from: alice, to: bob, amountSompi: 200_000_000n });
    const [carrierOfGone] = sim.mine(1);
    sim.mine(1); // accepts `gone`
    const keptTx = carrierOfKept!.transactions.find((_, i) => carrierOfKept!.transactionIds?.[i] === kept.transactionId)!;
    const goneTx = carrierOfGone!.transactions.find((_, i) => carrierOfGone!.transactionIds?.[i] === gone.transactionId)!;
    expect(sim.mempool.hasAcceptedTransaction(kept.transactionId)).toBe(true);
    expect(sim.mempool.hasAcceptedTransaction(gone.transactionId)).toBe(true);

    expect(sim.reorganizeToTip(target!.header.hash)).toBe(true);
    expect(sim.mempool.hasAcceptedTransaction(kept.transactionId)).toBe(true);
    expect(sim.mempool.hasAcceptedTransaction(gone.transactionId)).toBe(false);

    const again = sim.mempool.submitTransaction(goneTx, sim.ledger, sim.dag.getVirtualDaaScore(), { pastMedianTimeMs: sim.dag.getPastMedianTimeMs() });
    expect(again.ok).toBe(true);
    const known = sim.mempool.submitTransaction(keptTx, sim.ledger, sim.dag.getVirtualDaaScore(), { pastMedianTimeMs: sim.dag.getPastMedianTimeMs() });
    expect(known.ok).toBe(false);
    if (!known.ok) expect(known.code).toBe("RejectAlreadyAccepted");
  });
});
