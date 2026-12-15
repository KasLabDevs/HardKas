// Shared scenarios of the DAG-parity tests (dag-parity-node-fixture.test.ts, hermetic, and dag-parity.simnet.test.ts,
// live): the simulator node's side of the timelock boundary vectors and of the double-spend reorg, in the shape the node's
// side is recorded in.
import { createKaspaSimulator, encodeKaspaAddress, SIMNET_GENESIS_TIMESTAMP_MS, type KaspaRpcTransaction } from "../../src/index.js";
import { pushData, pushU64Le, p2shScript } from "./consensus-vectors.js";

export type Verdict = "ACCEPT" | "REJECT";
export type TimelockKind = "lockTimeDaa" | "lockTimeTime" | "sequenceAge" | "scriptCltvOperandVsTxLockTime1000" | "scriptCsvOperandVsSequence3";

/** The 15 boundary vectors, each relative to the virtual DAA score D, the past median time P or the funding UTXO's age. */
export const TIMELOCK_VECTORS: ReadonlyArray<{ tag: string; kind: TimelockKind; offset: -1 | 0 | 1 }> = [
  { tag: "LD-1", kind: "lockTimeDaa", offset: -1 },
  { tag: "LD0", kind: "lockTimeDaa", offset: 0 },
  { tag: "LD+1", kind: "lockTimeDaa", offset: 1 },
  { tag: "LT-1", kind: "lockTimeTime", offset: -1 },
  { tag: "LT0", kind: "lockTimeTime", offset: 0 },
  { tag: "LT+1", kind: "lockTimeTime", offset: 1 },
  { tag: "SQ-1", kind: "sequenceAge", offset: -1 },
  { tag: "SQ0", kind: "sequenceAge", offset: 0 },
  { tag: "SQ+1", kind: "sequenceAge", offset: 1 },
  { tag: "SCLTV999", kind: "scriptCltvOperandVsTxLockTime1000", offset: -1 },
  { tag: "SCLTV1000", kind: "scriptCltvOperandVsTxLockTime1000", offset: 0 },
  { tag: "SCLTV1001", kind: "scriptCltvOperandVsTxLockTime1000", offset: 1 },
  { tag: "SCSV2", kind: "scriptCsvOperandVsSequence3", offset: -1 },
  { tag: "SCSV3", kind: "scriptCsvOperandVsSequence3", offset: 0 },
  { tag: "SCSV4", kind: "scriptCsvOperandVsSequence3", offset: 1 }
];

/** P2SH redeem script of a vector: OP_TRUE, or <n> CHECKLOCKTIMEVERIFY / CHECKSEQUENCEVERIFY TRUE. */
export function timelockRedeem(tag: string): string {
  const m = /^SCLTV(\d+)$/.exec(tag) ?? /^SCSV(\d+)$/.exec(tag);
  if (!m) return "51";
  return `${pushU64Le(BigInt(m[1]!))}${tag.startsWith("SCLTV") ? "b0" : "b1"}51`;
}

/** The spending transaction's lock time and input sequence for a vector. */
export function timelockFields(kind: TimelockKind, offset: number, D: bigint, P: bigint, utxoDaa: bigint): { lockTime: bigint; sequence: bigint } {
  const o = BigInt(offset);
  switch (kind) {
    case "lockTimeDaa":
      return { lockTime: D + o, sequence: 0n };
    case "lockTimeTime":
      return { lockTime: P + o, sequence: 0n };
    case "sequenceAge":
      return { lockTime: 0n, sequence: D - utxoDaa + o };
    case "scriptCltvOperandVsTxLockTime1000":
      return { lockTime: 1000n, sequence: 0n };
    case "scriptCsvOperandVsSequence3":
      return { lockTime: 0n, sequence: 3n };
  }
}

/**
 * The simulator node's verdicts: past DAA score 1000 (the script CLTV vectors use a final tx lock time of 1000), one
 * P2SH UTXO per vector, 5 more blocks, then each spend submitted through its RPC at its own virtual DAA score and past
 * median time.
 */
export async function simTimelockVerdicts(): Promise<Record<string, Verdict>> {
  const VAL = 1_000_000_000n;
  const FEE = 3_000_000n;
  let tick = 0;
  const sim = createKaspaSimulator({ networkId: "simnet", automine: false, clock: () => SIMNET_GENESIS_TIMESTAMP_MS + 100 * tick++ });
  try {
    sim.mine(1100);
    const utxo: Record<string, { txid: string; daa: bigint }> = {};
    for (const v of TIMELOCK_VECTORS) {
      const hash = Buffer.from(p2shScript(timelockRedeem(v.tag)).slice(4, 68), "hex");
      const txid = sim.fund(encodeKaspaAddress("kaspasim", 8, hash), VAL);
      utxo[v.tag] = { txid, daa: sim.ledger.getUtxo(txid, 0)!.blockDaaScore };
    }
    sim.mine(5);
    const D = sim.dag.getVirtualDaaScore();
    const P = BigInt(sim.dag.getPastMedianTimeMs());
    const verdicts: Record<string, Verdict> = {};
    for (const v of TIMELOCK_VECTORS) {
      const u = utxo[v.tag]!;
      const { lockTime, sequence } = timelockFields(v.kind, v.offset, D, P, u.daa);
      const tx: KaspaRpcTransaction = {
        version: 0,
        inputs: [{ previousOutpoint: { transactionId: u.txid, index: 0 }, signatureScript: pushData(timelockRedeem(v.tag)), sequence, sigOpCount: 1 }],
        outputs: [{ amount: VAL - FEE, scriptPublicKey: { version: 0, scriptPublicKey: "20" + "11".repeat(32) + "ac" } }],
        lockTime,
        subnetworkId: "00".repeat(20),
        gas: 0n,
        payload: ""
      };
      verdicts[v.tag] = await sim.rpc.submitTransaction(tx).then(
        (): Verdict => "ACCEPT",
        (): Verdict => "REJECT"
      );
    }
    return verdicts;
  } finally {
    sim.close();
  }
}

export interface ReorgOutcome {
  acceptedFromFork: { tx1: boolean; tx2: boolean; tx3: boolean };
  addedChainBlocks: number;
  mergeBlock: { blues: number; reds: number };
  oldSinkAIsChainBlock: boolean;
  recipientsFunded: { tx1: boolean; tx2: boolean; tx3: boolean };
  faucetFundsKept: boolean;
}

/**
 * The simulator node's side of the reorg scenario: branch A (3 blocks) holds tx1 (spends alice's UTXO) and tx3
 * (independent, bob → erin); branch B (8 blocks, from the same fork) holds tx2, a double spend of tx1's input; one block
 * then merges both tips. Faucet funds added before the fork must survive.
 */
export async function simReorgOutcome(): Promise<ReorgOutcome> {
  const sim = createKaspaSimulator({ networkId: "simnet", automine: false, bootstrapDevAccounts: true });
  try {
    const acc = sim.accounts;
    const bal = (addr: string) => sim.ledger.getUtxosByAddress(addr, sim.dag.getVirtualDaaScore()).reduce((s, u) => s + u.amountSompi, 0n);
    const to = { tx1: acc.dave.address, tx2: acc.carol.address, tx3: acc.erin.address };
    const before = { tx1: bal(to.tx1), tx2: bal(to.tx2), tx3: bal(to.tx3) };
    sim.mine(5);
    const F = encodeKaspaAddress("kaspasim", 0, new Uint8Array(32).fill(9));
    sim.fund(F, 700_000_000n);
    const fork = sim.dag.getSink();
    const tx1 = (await sim.transfer({ from: acc.alice, to: acc.dave, amountSompi: 10_000_000_000n })).transactionId;
    const tx3 = (await sim.transfer({ from: acc.bob, to: acc.erin, amountSompi: 5_000_000_000n })).transactionId;
    let tipA = fork;
    for (let i = 0; i < 3; i++) tipA = sim.mine(1, undefined, undefined, [tipA])[0]!.header.hash;
    sim.reorganizeToTip(fork);
    const tx2 = (await sim.transfer({ from: acc.alice, to: acc.carol, amountSompi: 10_000_000_000n })).transactionId;
    let tipB = fork;
    for (let i = 0; i < 8; i++) tipB = sim.mine(1, undefined, undefined, [tipB])[0]!.header.hash;
    const merge = sim.mine(1, undefined, undefined, [tipB, tipA])[0]!;
    sim.reorganizeToTip(merge.header.hash);
    const gd = sim.dag.getGhostdagData(merge.header.hash)!;
    const vc = await sim.rpc.getVirtualChainFromBlock({ startHash: fork, includeAcceptedTransactionIds: true });
    const ids = vc.acceptedTransactionIds.flatMap((a: { acceptedTransactionIds: string[] }) => a.acceptedTransactionIds);
    return {
      acceptedFromFork: { tx1: ids.includes(tx1), tx2: ids.includes(tx2), tx3: ids.includes(tx3) },
      addedChainBlocks: vc.addedChainBlockHashes.length,
      mergeBlock: { blues: gd.mergesetBlues.length, reds: gd.mergesetReds.length },
      oldSinkAIsChainBlock: sim.dag.getSelectedChain(merge.header.hash).some((b) => b.header.hash === tipA),
      recipientsFunded: { tx1: bal(to.tx1) > before.tx1, tx2: bal(to.tx2) > before.tx2, tx3: bal(to.tx3) > before.tx3 },
      faucetFundsKept: bal(F) === 700_000_000n
    };
  } finally {
    sim.close();
  }
}
