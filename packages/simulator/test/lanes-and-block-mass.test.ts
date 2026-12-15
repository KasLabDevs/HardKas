import { describe, it, expect } from "vitest";
import { v1StorageMass } from "@hardkas/tx-builder";
import {
  CONSENSUS_GAS_PER_LANE_LIMIT,
  CONSENSUS_LANES_PER_BLOCK_LIMIT,
  DagChain,
  GENESIS_HASH,
  Mempool,
  UtxoLedger,
  computeTransactionId,
  createDefaultDevAccounts,
  type KaspaRpcTransaction,
  type SimulatorUtxo
} from "../src/index.js";
import { p2shScript, pushData } from "./helpers/consensus-vectors.js";

/*
 * Lanes, gas and block mass, as rusty-kaspa v2.1.0 limits them (hermetic: the rules are read from its sources, not
 * recorded from a node):
 *  - mempool: a transaction whose gas is above the per-lane limit is RejectGas, before its masses are looked at
 *    (mining/src/mempool/check_transaction_limits.rs, text in mining/errors/src/mempool.rs);
 *  - block template: a transaction that would open a 51st lane, or whose gas does not fit what its lane has left, is
 *    skipped and stays in the pool (mining/src/mempool/model/frontier/selectors.rs LaneSelectionState::try_select);
 *  - a block: ExceedsComputeMassLimit / ExceedsTransientMassLimit / ExceedsStorageMassLimit, ExceedsLanesPerBlockLimit
 *    and ExceedsGasPerLaneLimit, after the transactions' isolation checks and before duplicates
 *    (consensus/src/pipeline/body_processor/body_validation_in_isolation.rs check_block_mass, texts in
 *    consensus/core/src/errors/block.rs).
 */

const miner = createDefaultDevAccounts("simnet").miner;
const FREE_REDEEM = "51"; // OP_TRUE: anyone can spend
const FREE_LOCK = p2shScript(FREE_REDEEM);
const VALUE = 300_000_000n;
const FEE = 20_000_000n;
const lane = (n: number) => n.toString(16).padStart(8, "0") + "00".repeat(16);
const cell = (amount: bigint, script: string) => ({ amountSompi: amount, scriptBytes: script.length / 2, covenantId: false });

function utxo(n: number): SimulatorUtxo {
  return {
    transactionId: (n + 1).toString(16).padStart(64, "0"),
    index: 0,
    address: "",
    amountSompi: VALUE,
    scriptPublicKey: FREE_LOCK,
    scriptPublicKeyVersion: 0,
    blockDaaScore: 0n,
    isCoinbase: false
  };
}

/** A version-1 spend of an anyone-can-spend lock on a user lane, carrying `gas`. */
function laneSpend(u: SimulatorUtxo, subnetworkId: string, gas: bigint, over: Partial<KaspaRpcTransaction> = {}): KaspaRpcTransaction {
  const out = VALUE - FEE;
  return {
    version: 1,
    inputs: [{ previousOutpoint: { transactionId: u.transactionId, index: u.index }, signatureScript: pushData(FREE_REDEEM), sequence: 0n, sigOpCount: 0, computeBudget: 1 }],
    outputs: [{ amount: out, scriptPublicKey: { version: 0, scriptPublicKey: miner.scriptPublicKey.replace(/^0000/, "") } }],
    lockTime: 0n,
    subnetworkId,
    gas,
    payload: "",
    mass: v1StorageMass([cell(VALUE, FREE_LOCK)], [cell(out, miner.scriptPublicKey.replace(/^0000/, ""))]),
    ...over
  } as KaspaRpcTransaction;
}

function world(utxos: number) {
  const ledger = new UtxoLedger();
  const us = Array.from({ length: utxos }, (_, i) => utxo(i));
  for (const u of us) ledger.addUtxo(u);
  return { ledger, us, mempool: new Mempool(), dag: new DagChain({ networkId: "simnet" }) };
}

const submit = (w: ReturnType<typeof world>, tx: KaspaRpcTransaction) => w.mempool.submitTransaction(tx, w.ledger, w.dag.getVirtualDaaScore());
const thrown = (fn: () => unknown): { code: string | undefined; message: string } => {
  try {
    fn();
  } catch (e) {
    return { code: (e as { code?: string }).code, message: String((e as Error).message) };
  }
  return { code: "ok", message: "" };
};
const block = (w: ReturnType<typeof world>, transactions: KaspaRpcTransaction[]) =>
  thrown(() => w.dag.submitBlock({ parents: [GENESIS_HASH], transactions, minerScriptPublicKey: miner.scriptPublicKey, minerAddress: miner.address }, w.ledger));

describe("lanes and gas (rusty-kaspa v2.1.0 block_lane_limits)", () => {
  it("the limits are the node's defaults", () => {
    expect(CONSENSUS_LANES_PER_BLOCK_LIMIT).toBe(50);
    expect(CONSENSUS_GAS_PER_LANE_LIMIT).toBe(1_000_000_000n);
  });

  it("mempool: gas above the per-lane limit is RejectGas with the node's text; gas at the limit is accepted", () => {
    const w = world(2);
    const over = submit(w, laneSpend(w.us[0]!, lane(1), CONSENSUS_GAS_PER_LANE_LIMIT + 1n));
    expect(over).toEqual({ ok: false, code: "RejectGas", error: "transaction gas of 1000000001 is larger than max allowed per-lane gas of 1000000000" });
    expect(w.mempool.getAllTransactions()).toHaveLength(0);

    const at = submit(w, laneSpend(w.us[1]!, lane(1), CONSENSUS_GAS_PER_LANE_LIMIT));
    expect(at.ok).toBe(true);
  });

  it("mempool: RejectGas comes before the mass limits (a transaction above both is RejectGas)", () => {
    const w = world(1);
    // 600 000 payload bytes: compute and transient mass above the block limits as well
    const res = submit(w, laneSpend(w.us[0]!, lane(1), CONSENSUS_GAS_PER_LANE_LIMIT + 1n, { payload: "00".repeat(600_000) }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("RejectGas");
  });

  it("template: the 51st lane is skipped, stays in the pool and is mined in the next block", () => {
    const w = world(CONSENSUS_LANES_PER_BLOCK_LIMIT + 1);
    const ids = w.us.map((u, i) => {
      const res = submit(w, laneSpend(u, lane(i + 1), 0n));
      expect(res.ok).toBe(true);
      return res.ok ? res.transactionId : "";
    });

    const template = w.mempool.selectTransactionsForBlock();
    expect(template).toHaveLength(CONSENSUS_LANES_PER_BLOCK_LIMIT);
    expect(new Set(template.map((t) => t.transaction.subnetworkId)).size).toBe(CONSENSUS_LANES_PER_BLOCK_LIMIT);

    const first = w.dag.mineBlock(miner.address, miner.scriptPublicKey, w.mempool, w.ledger);
    expect(first.transactions).toHaveLength(1 + CONSENSUS_LANES_PER_BLOCK_LIMIT);
    const left = ids.filter((id) => w.mempool.hasTransaction(id));
    expect(left).toHaveLength(1);

    const second = w.dag.mineBlock(miner.address, miner.scriptPublicKey, w.mempool, w.ledger);
    expect((second.transactionIds ?? []).slice(1)).toEqual(left);
    expect(w.mempool.getAllTransactions()).toHaveLength(0);
  });

  it("template: a lane takes transactions while their gas fits; the rest waits; another lane is not affected", () => {
    const w = world(4);
    const gas = 400_000_000n;
    const sameLane = [0, 1, 2].map((i) => submit(w, laneSpend(w.us[i]!, lane(7), gas)));
    const other = submit(w, laneSpend(w.us[3]!, lane(8), CONSENSUS_GAS_PER_LANE_LIMIT));
    for (const r of [...sameLane, other]) expect(r.ok).toBe(true);

    const template = w.mempool.selectTransactionsForBlock();
    const inLane7 = template.filter((t) => t.transaction.subnetworkId === lane(7));
    expect(inLane7).toHaveLength(2); // 400M + 400M; the third would make 1 200M
    expect(template.filter((t) => t.transaction.subnetworkId === lane(8))).toHaveLength(1);

    w.dag.mineBlock(miner.address, miner.scriptPublicKey, w.mempool, w.ledger);
    expect(w.mempool.getAllTransactions()).toHaveLength(1);
    const next = w.dag.mineBlock(miner.address, miner.scriptPublicKey, w.mempool, w.ledger);
    expect(next.transactions).toHaveLength(2);
    expect(w.mempool.getAllTransactions()).toHaveLength(0);
  });

  it("block: 51 lanes are ExceedsLanesPerBlockLimit, 50 are accepted", () => {
    const w = world(CONSENSUS_LANES_PER_BLOCK_LIMIT + 1);
    const txs = w.us.map((u, i) => laneSpend(u, lane(i + 1), 0n));
    const before = w.dag.getAllBlocks().length;
    const r = block(w, txs);
    expect(r.code).toBe("ExceedsLanesPerBlockLimit");
    expect(r.message).toContain("block has 51 lanes, exceeding limit of 50");
    expect(w.dag.getAllBlocks()).toHaveLength(before);
    expect(block(w, txs.slice(0, CONSENSUS_LANES_PER_BLOCK_LIMIT)).code).toBe("ok");
  });

  it("block: a lane's gas above the limit is ExceedsGasPerLaneLimit; at the limit it is accepted", () => {
    const w = world(3);
    const half = CONSENSUS_GAS_PER_LANE_LIMIT / 2n;
    const r = block(w, [laneSpend(w.us[0]!, lane(9), half), laneSpend(w.us[1]!, lane(9), half + 1n)]);
    expect(r.code).toBe("ExceedsGasPerLaneLimit");
    expect(r.message).toContain(`block lane ${lane(9)} gas 1000000001 exceeds limit of 1000000000`);
    expect(block(w, [laneSpend(w.us[0]!, lane(9), half), laneSpend(w.us[1]!, lane(9), half)]).code).toBe("ok");
  });
});

describe("block mass limits (rusty-kaspa v2.1.0 check_block_mass)", () => {
  /** A version-0 native transaction (never valid in UTXO context: only its shape and masses matter here). */
  function v0(n: number, over: Partial<KaspaRpcTransaction> = {}, sigOpCount = 1, inputs = 1): KaspaRpcTransaction {
    return {
      version: 0,
      inputs: Array.from({ length: inputs }, (_, i) => ({
        previousOutpoint: { transactionId: (0xa000 + n).toString(16).padStart(64, "0"), index: i },
        signatureScript: "",
        sequence: 0n,
        sigOpCount
      })),
      outputs: [{ amount: 1_000n, scriptPublicKey: { version: 0, scriptPublicKey: miner.scriptPublicKey.replace(/^0000/, "") } }],
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: "",
      ...over
    } as KaspaRpcTransaction;
  }

  it("compute mass: two inputs of 255 signature operations are above 500 000", () => {
    const w = world(0);
    const r = block(w, [v0(1, {}, 255, 2)]);
    expect(r.code).toBe("ExceedsComputeMassLimit");
    expect(r.message).toMatch(/block compute mass \d+ exceeds limit of 500000$/);
    expect(block(w, [v0(2, {}, 255, 1)]).code).toBe("ok");
  });

  it("transient mass: 260 000 payload bytes are above 1 000 000 (4 per byte)", () => {
    const w = world(0);
    const r = block(w, [v0(1, { payload: "00".repeat(260_000) })]);
    expect(r.code).toBe("ExceedsTransientMassLimit");
    expect(r.message).toMatch(/block transient storage mass \d+ exceeds limit of 1000000$/);
  });

  it("storage mass: the committed masses are summed", () => {
    const w = world(0);
    const r = block(w, [v0(1, { mass: 300_000n }), v0(2, { mass: 200_001n })]);
    expect(r.code).toBe("ExceedsStorageMassLimit");
    expect(r.message).toMatch(/block persistent storage mass 500001 exceeds limit of 500000$/);
    expect(block(w, [v0(1, { mass: 300_000n }), v0(2, { mass: 200_000n })]).code).toBe("ok");
  });

  it("order: a transaction invalid in isolation is reported before the block's mass and before a duplicate", () => {
    const w = world(0);
    const bad = v0(1, { outputs: [{ amount: 0n, scriptPublicKey: { version: 0, scriptPublicKey: miner.scriptPublicKey.replace(/^0000/, "") } }] });
    expect(block(w, [bad, bad]).code).toBe("TxInIsolationValidationFailed");
    expect(block(w, [v0(2, {}, 255, 2), bad]).code).toBe("TxInIsolationValidationFailed");
    // and the mass before a duplicate
    const heavy = v0(3, {}, 255, 1);
    expect(computeTransactionId(heavy)).toBe(computeTransactionId(v0(3, {}, 255, 1)));
    expect(block(w, [heavy, heavy]).code).toBe("ExceedsComputeMassLimit");
    const light = v0(4);
    expect(block(w, [light, light]).code).toBe("DuplicateTransactions");
  });
});
