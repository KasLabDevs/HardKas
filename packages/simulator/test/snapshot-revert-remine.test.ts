import { describe, it, expect } from "vitest";
import { createKaspaSimulator } from "../src/index.js";

/*
 * After a revert, blocks mined on the same parents with the same transactions take the hashes of the reverted ones (the
 * block hash does not cover the coinbase). They must not inherit what the DAG computed for those: here the reverted
 * blocks paid alice and the new ones pay bob, so the state must be the one of a simulator that only ever mined to bob.
 */

const START_MS = 1_700_000_000_000;

function makeSim() {
  const clock = { t: START_MS };
  const sim = createKaspaSimulator({ networkId: "simnet", automine: false, bootstrapDevAccounts: true, clock: () => (clock.t += 100) });
  return { sim, clock };
}

function stateOf(sim: ReturnType<typeof makeSim>["sim"]) {
  return {
    alice: sim.ledger.getBalance(sim.accounts.alice.address),
    bob: sim.ledger.getBalance(sim.accounts.bob.address),
    utxos: sim.ledger
      .getAllUtxos()
      .map((u) => `${u.transactionId}:${u.index}:${u.amountSompi}:${u.address}`)
      .sort(),
    blocks: sim.dag.getAllBlocks().map((b) => ({
      hash: b.header.hash,
      coinbase: b.transactionIds?.[0],
      acceptedIdMerkleRoot: b.header.acceptedIdMerkleRoot,
      accepted: [...(b.acceptedTransactionIds ?? [])]
    }))
  };
}

/** `before` blocks to alice, then `after` blocks to bob; with `detour`, 5 blocks to alice are mined and reverted in between. */
function run(before: number, after: number, detour: boolean) {
  const { sim, clock } = makeSim();
  const { alice, bob } = sim.accounts;
  if (before > 0) sim.mine(before, alice.address, alice.scriptPublicKey);
  if (detour) {
    const snapshotId = sim.snapshot();
    const at = clock.t;
    const reverted = sim.mine(5, alice.address, alice.scriptPublicKey).map((b) => b.header.hash);
    expect(sim.revert(snapshotId)).toBe(true);
    for (const hash of reverted) expect(sim.dag.getBlock(hash)).toBeUndefined();
    clock.t = at; // the same clock as the run without the detour, so timestamps and commitments are comparable
  }
  const mined = sim.mine(after, bob.address, bob.scriptPublicKey).map((b) => b.header.hash);
  return { sim, mined };
}

describe("revert, then the same blocks to another miner", () => {
  it("gives the state of a simulator that never mined the reverted blocks (snapshot at the genesis)", () => {
    const fresh = run(0, 5, false);
    const reverted = run(0, 5, true);
    expect(reverted.mined).toEqual(fresh.mined); // the hashes collide: that is the case under test
    expect(stateOf(reverted.sim)).toEqual(stateOf(fresh.sim));
    expect(stateOf(reverted.sim).alice).toBe(stateOf(makeSim().sim).alice); // alice got no reward
  });

  it("gives that state with a snapshot taken on a chain, and still undoes the chain below the snapshot", () => {
    const fresh = run(3, 5, false);
    const reverted = run(3, 5, true);
    expect(reverted.mined).toEqual(fresh.mined);
    expect(stateOf(reverted.sim)).toEqual(stateOf(fresh.sim));

    // a view below the snapshot point needs the diffs of the blocks that were restored
    for (const { sim } of [fresh, reverted]) {
      const chain = sim.dag.getSelectedChain(sim.dag.getSink()).map((b) => b.header.hash);
      expect(sim.reorganizeToTip(chain[1]!)).toBe(true);
    }
    expect(stateOf(reverted.sim).utxos).toEqual(stateOf(fresh.sim).utxos);
    for (const { sim } of [fresh, reverted]) sim.dag.clearSinkPin(sim.ledger);
    expect(stateOf(reverted.sim)).toEqual(stateOf(fresh.sim));
  });

  it("keeps the same result when the same miner mines again after the revert", () => {
    const { sim, clock } = makeSim();
    const { alice } = sim.accounts;
    const snapshotId = sim.snapshot();
    const at = clock.t;
    sim.mine(3, alice.address, alice.scriptPublicKey);
    const first = stateOf(sim);
    sim.revert(snapshotId);
    clock.t = at;
    sim.mine(3, alice.address, alice.scriptPublicKey);
    expect(stateOf(sim)).toEqual(first);
  });
});
