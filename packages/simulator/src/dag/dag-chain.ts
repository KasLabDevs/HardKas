import { ApproxGhostdagEngine, DEFAULT_K } from "../ghostdag/ghostdag-engine.js";
import { GhostdagStore, genesisGhostdagData } from "../ghostdag/ghostdag-store.js";
import { GENESIS_HASH, SIMNET_BLOCK_BITS, type BlockHash, type GhostdagData } from "../ghostdag/ghostdag-types.js";
import { sortBlocks } from "../ghostdag/ordering.js";
import { KaspaHasher, bytesToHex } from "../crypto/kaspa-sighash.js";
import {
  isCoinbaseTx,
  transactionHash,
  transactionId as computeTransactionId,
  transactionIdV0,
  transactionIdV1
} from "../crypto/tx-hashing.js";
import { extractAddressFromScriptPublicKey, validateTransactionScripts } from "../ledger/script-engine.js";
import { UtxoLedger } from "../ledger/utxo-ledger.js";
import { Mempool } from "../mempool/mempool.js";
import { checkMassCommitment, nonContextualMasses } from "../mass.js";
import { V1_MASS_PARAMS } from "@hardkas/tx-builder";
import { getNetworkPrefix } from "../crypto/accounts.js";
import {
  CONSENSUS_FINALITY_DEPTH,
  CONSENSUS_GAS_PER_LANE_LIMIT,
  CONSENSUS_LANES_PER_BLOCK_LIMIT,
  CONSENSUS_MERGE_DEPTH,
  CONSENSUS_MERGESET_SIZE_LIMIT,
  CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS,
  SIMNET_GENESIS_HASH,
  SIMNET_GENESIS_TIMESTAMP_MS,
  maxBlockParents,
  maxVirtualParentCandidates
} from "../params.js";
import {
  calcDaaScore,
  calcDifficultyBits,
  calcPastMedianTime,
  DEFAULT_DIFFICULTY_PARAMS,
  difficultyWindow,
  mergesetNonDaa,
  type DagWindowView,
  type DifficultyParams,
  type SortableWindowBlock
} from "./window.js";
import {
  calcBlockSubsidy,
  coinbaseParams,
  deserializeCoinbasePayload,
  expectedCoinbaseTransaction,
  genesisCoinbaseTransaction,
  type BlockRewardData,
  type CoinbaseMinerData,
  type CoinbaseParams
} from "./coinbase.js";
import { computeSeqCommit, seqCommitWithinThreshold, ZERO_HASH_HEX, type LaneVersion, type MergedBlockSeqData } from "./seq-commit.js";
import type { SeqCommitAccessor } from "../script/vm.js";
import type { KaspaRpcTransaction, SimulatorBlock, NetworkId, SimulatorUtxo } from "../types.js";

/**
 * @deprecated The simulator's former fixed block reward (500 KAS). Blocks now carry the node's subsidy
 * (coinbase.ts calcBlockSubsidy: 50 KAS per block on simnet); `blockRewardSompi` overrides it explicitly.
 */
export const DEFAULT_BLOCK_REWARD_SOMPI = 500n * 100_000_000n;

/** consensus/core header version of every block after Toccata (the node's blocks report 2; its genesis 0). */
export const BLOCK_HEADER_VERSION = 2;

/** UTXOs a block created and spent (what the simulator's RPC server relays as utxos-changed). */
export interface BlockUtxoDiff {
  readonly added: SimulatorUtxo[];
  readonly removed: SimulatorUtxo[];
}

/**
 * What one acceptance step did to the UTXO set (rusty-kaspa's per-chain-block mergeset diff): the transactions of a
 * mergeset that were valid in the UTXO state of the selected parent, the UTXOs they created (net of the ones spent in
 * the same step) and the UTXOs they spent, and each merged block's reward data (its subsidy, the fees of its accepted
 * transactions and its miner's script), which the coinbase of the accepting block pays.
 */
export interface AcceptanceDiff {
  readonly added: ReadonlyArray<SimulatorUtxo>;
  readonly removed: ReadonlyArray<SimulatorUtxo>;
  readonly acceptedTransactionIds: ReadonlyArray<string>;
  readonly rewards?: ReadonlyArray<readonly [string, BlockRewardData]>;
  /** Per merged block (the selected parent first), what it had accepted: the sequencing commitment's input. */
  readonly mergeset?: ReadonlyArray<MergedBlockSeqData>;
}

/** Acceptance bookkeeping of a DagChain, captured by snapshots so a revert restores it with the ledger. */
export interface DagAcceptanceState {
  readonly acceptedChain: ReadonlyArray<string>;
  readonly virtualDiff: AcceptanceDiff | undefined;
  readonly virtualParents?: ReadonlyArray<string>;
  /** Blocks the simulated node does not know (see reorganizeToTip). */
  readonly hidden?: ReadonlyArray<string>;
  /** Former sink pin; ignored. */
  readonly pinnedSink?: string | undefined;
}

/** A block handed to `submitBlock` (a miner's own block, or a block recorded from a node). */
export interface SubmittedBlock {
  /** Direct parents; the first must be the selected parent for the block to qualify as a chain block. */
  readonly parents: ReadonlyArray<string>;
  /** Coinbase first. Without a coinbase (no transaction of the coinbase subnetwork first), the expected one is built. */
  readonly transactions: ReadonlyArray<KaspaRpcTransaction>;
  /**
   * The header's timestamp. When given it must be after the block's past median time (TimeTooOld) and at most 132 s
   * ahead of the DAG's clock (TimeTooFarIntoTheFuture); without it the simulator stamps the block within both.
   */
  readonly timestampMs?: number;
  /** Only to replay blocks recorded from a node (their hash commits to fields the simulator does not compute). */
  readonly hash?: string;
  /** The miner, when the simulator builds the coinbase: its address and script. */
  readonly minerAddress?: string;
  readonly minerScriptPublicKey?: string;
  /** The header's DAA score and bits, when given, must be the expected ones (UnexpectedHeaderDaaScore, UnexpectedDifficulty). */
  readonly daaScore?: bigint;
  readonly bits?: number;
  /**
   * The header's accepted_id_merkle_root (KIP-21 sequencing commitment). When given, it must be the expected one once
   * the block is on the selected chain, else the block is disqualified from the chain (BadAcceptedIDMerkleRoot).
   */
  readonly acceptedIdMerkleRoot?: string;
}

function hexToBytes(s: string): Uint8Array {
  const bytes = new Uint8Array(s.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(s.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function ruleError(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  const err = new Error(`${code}: ${message}`);
  Object.assign(err, { code, ...extra });
  return err;
}

/** A bare script public key (a leading "0000" version prefix removed, as the simulator's account scripts may carry it). */
function bareScript(spk: string): string {
  const s = spk.toLowerCase().replace(/^0x/, "");
  return /^0000(?:20[0-9a-f]{64}ac|21[0-9a-f]{66}ab|aa20[0-9a-f]{64}87)$/.test(s) ? s.slice(4) : s;
}

/**
 * SIM-07 point 9 · the storage-mass commitment of a list of transactions (rusty-kaspa 2.1.0 tx_validation_in_utxo_context.rs
 * `check_mass_commitment`, TxRuleError::WrongMass), against the ledger's UTXOs or those created by an earlier
 * transaction of the list. Throws on the first mismatch. Block assembly no longer uses it: the block template checks
 * every candidate in UTXO context, mass commitment included, and drops the invalid ones (DagChain.mineBlock).
 */
export function assertBlockMassCommitments(
  transactions: ReadonlyArray<{ readonly transactionId: string; readonly transaction: KaspaRpcTransaction }>,
  ledger: UtxoLedger
): void {
  const createdInBlock = new Map<string, SimulatorUtxo>();
  for (const { transactionId, transaction } of transactions) {
    const spent: SimulatorUtxo[] = [];
    for (const inp of transaction.inputs) {
      const { transactionId: prevId, index } = inp.previousOutpoint;
      const u = createdInBlock.get(UtxoLedger.outpointKey(prevId, index)) ?? ledger.getUtxo(prevId, index);
      if (u) spent.push(u);
    }
    if (spent.length === transaction.inputs.length) {
      const verdict = checkMassCommitment(transaction, spent);
      if (!verdict.ok) throw ruleError(verdict.code, verdict.error, { transactionId });
    }
    transaction.outputs.forEach((out, index) => {
      createdInBlock.set(UtxoLedger.outpointKey(transactionId, index), {
        transactionId,
        index,
        address: "",
        amountSompi: BigInt(out.amount),
        scriptPublicKey: out.scriptPublicKey.scriptPublicKey,
        blockDaaScore: 0n,
        isCoinbase: false,
        ...(out.covenant ? { covenant: out.covenant } : {})
      });
    });
  }
}

/** A transaction validated in UTXO context: its id, fee and the UTXOs it spends. */
interface ValidatedTx {
  readonly txId: string;
  readonly tx: KaspaRpcTransaction;
  readonly fee: bigint;
  readonly spent: ReadonlyArray<SimulatorUtxo>;
}

type TxVerdict = { ok: true; fee: bigint; spent: SimulatorUtxo[] } | { ok: false; code: string; error: string };

/**
 * The simulator's block DAG, run as rusty-kaspa v2.1.0's consensus runs it (each rule cites the upstream function).
 *
 * GHOSTDAG (ghostdag-engine.ts), DAA score (difficulty.rs calc_daa_score) and past median time (window.rs +
 * past_median_time.rs): see window.ts. A mined block's timestamp is max(clock, PMT + 1), as the node's block template.
 *
 * Acceptance (virtual_processor/utxo_validation.rs `calculate_utxo_state`): a chain block, and the virtual, accept from
 * the UTXO state of their selected parent: first the selected parent's coinbase, then the transactions of every merged
 * block (selected parent first, then ascending by blue work, reds included), each validated in UTXO context against the
 * state built so far at the accepting block's DAA score (`validate_transaction_in_utxo_context`: missing outpoint or
 * double spend, coinbase maturity, input amounts, outputs above inputs, storage-mass commitment, sequence locks,
 * covenants, scripts; the selected parent's transactions without their scripts, SkipScriptChecks). Invalid ones are
 * simply not accepted. The coinbases of the other merged blocks are never accepted: the accepting block's coinbase pays
 * them. UTXOs created by an acceptance step carry the accepting block's DAA score.
 *
 * Chain qualification (`verify_expected_utxo_state`): a block becomes a chain block only if its coinbase is the expected
 * one (coinbase.ts expectedCoinbaseTransaction), its first parent is its selected parent and all its own transactions
 * are valid in UTXO context at its own DAA score against the state after its mergeset; else it is disqualified from the
 * chain for good (StatusDisqualifiedFromChain), and so is every block whose selected chain contains it.
 *
 * Virtual (processor.rs `resolve_virtual`): the sink is found by `sink_search_algorithm` (the highest (blue work, hash)
 * tip that is UTXO-valid; a disqualified candidate is replaced by its parents not in the past of the remaining tips),
 * and the virtual's parents by `pick_virtual_parents` (the sink, then the other candidates by descending blue work while
 * the mergeset stays within 248 blocks and the parents within the network's maximum: 64 on simnet, 16 elsewhere).
 *
 * The ledger is the virtual's UTXO set: it is updated by per-chain-block diffs, undone and redone when the selected
 * chain changes, so transactions of merged blocks survive a reorg and UTXOs added outside the DAG (faucet, tests) are
 * never lost. `acceptedTransactionIds` of a chain block are the ids it accepted; of a block that never was a chain block,
 * the ids of its mergeset's transactions. Its own transactions are `transactionIds`.
 *
 * The bounded merge depth (check_bounded_merge_depth, remove_bounded_merge_breaking_parents) and finality (the sink
 * search only accepts candidates with the finality point on their chain) are ported; their depths default to bps.rs
 * (36 000 and 432 000) and can be made small with `mergeDepth` / `finalityDepth`, as kaspad's --override-params-file.
 * Difficulty adjustment is ported too (window.rs sampled difficulty window, difficulty.rs calculate_difficulty_bits):
 * every block's bits come from its window, and blue work is calc_work of them. With simnet's window (661 samples, one
 * DAA block in 40, at least 150) the bits stay at the maximum target for the first ~6 000 blocks; the
 * `difficultyWindowSize` / `minDifficultyWindowSize` / `difficultySampleRate` options make it act sooner.
 *
 * The KIP-21 sequencing commitment (the header's accepted_id_merkle_root; consensus/seq-commit and utxo_validation.rs
 * recompute_seq_commit) is computed for every block mined and every chain block, and read by OpChainblockSeqCommit
 * through `seqCommitAccessor` (model/services/seq_commit_accessor.rs).
 *
 * Not ported (see the package README, "Known divergences"): pruning, the node's random choice among the virtual parent
 * candidates beyond the first half (the simulator takes them by blue work, one of the node's possible choices), and the
 * other commitments of the header (utxo commitment, parents by level), which the simulator's own block hash does not
 * commit to.
 */
export class DagChain {
  private gdEngine: ApproxGhostdagEngine;
  private gdStore: GhostdagStore;
  private blocksByHash = new Map<string, SimulatorBlock>();
  private utxoDiffs = new Map<string, BlockUtxoDiff>();
  private tipHashes: string[] = [];
  private networkId: NetworkId;
  private blockRewardSompi: bigint | undefined;
  private readonly cbParams: CoinbaseParams;
  private readonly maxParents: number;
  private readonly k: number;
  private readonly genesisDaaScore: bigint;
  private readonly now: () => number;
  private readonly mergeDepth: number;
  private readonly finalityDepth: number;
  /** Selected-chain skip lists: skips[h][i] is h's 2^i-th selected ancestor (derived from the DAG, rebuilt lazily). */
  private skips = new Map<string, string[]>();
  private readonly difficultyParams: DifficultyParams;
  /** block_window_cache_for_difficulty (bounded as the node's, 2 000 blocks): each block's difficulty window. */
  private difficultyWindows = new Map<string, SortableWindowBlock[]>();
  /** A block's compact difficulty bits, as its header carries them (GHOSTDAG's blue work is calc_work of them). */
  private readonly bitsOf = (h: BlockHash): number => this.blocksByHash.get(h)?.header.bits ?? SIMNET_BLOCK_BITS;
  /**
   * KIP-21 state the simulator computed itself for a block: its sequencing commitment and the lanes active from its
   * point of view (the node's SMT, read at the block). The genesis: zero commitment, no lanes (genesis.rs / the node).
   */
  private seqStates = new Map<string, { readonly commit: string; readonly lanes: ReadonlyMap<string, LaneVersion> }>([
    [GENESIS_HASH, { commit: ZERO_HASH_HEX, lanes: new Map() }]
  ]);

  // virtual state
  private virtualGd!: GhostdagData;
  private virtualDaaScore!: bigint;
  private virtualParents: string[] = [GENESIS_HASH];
  /** Blocks the simulated node does not know (reorganizeToTip); they are not tips, candidates or parents of the virtual. */
  private hidden = new Set<string>();
  // acceptance state: chain blocks whose diff is applied to the ledger (genesis's child first), then the virtual's
  private acceptedChain: string[] = [];
  private acceptedIndex = new Map<string, number>();
  private chainDiffs = new Map<string, AcceptanceDiff>();
  private disqualified = new Set<string>();
  private virtualDiff: AcceptanceDiff | undefined;
  /** The address each block's miner gave (its coinbase payload holds only the script). */
  private minerAddresses = new Map<string, string>();

  constructor(options?: {
    k?: number;
    networkId?: NetworkId;
    /** DAA score of the genesis = the virtual's before any block (0 on a real simnet). */
    initialDaaScore?: bigint;
    /** Overrides the node's subsidy (calc_block_subsidy) in every coinbase; a node would refuse such blocks (WrongSubsidy). */
    blockRewardSompi?: bigint;
    /** Clock for block timestamps (ms); Date.now by default. */
    now?: () => number;
    /** Merge depth bound in blue score (bps.rs, default 36 000; kaspad --override-params-file blockrate.merge_depth). */
    mergeDepth?: number;
    /** Finality depth in blue score (bps.rs, default 432 000; blockrate.finality_depth). */
    finalityDepth?: number;
    /** Sampled difficulty window size (default 661; kaspad --override-params-file difficulty_window_size). */
    difficultyWindowSize?: number;
    /** Fewest window blocks for a difficulty adjustment (default 150; min_difficulty_window_size). */
    minDifficultyWindowSize?: number;
    /** One DAA block in this many is sampled into the difficulty window (default 40; blockrate.difficulty_sample_rate). */
    difficultySampleRate?: number;
  }) {
    this.networkId = options?.networkId ?? "simnet";
    this.cbParams = coinbaseParams(this.networkId);
    this.maxParents = maxBlockParents(this.networkId);
    this.k = options?.k ?? DEFAULT_K;
    this.gdEngine = new ApproxGhostdagEngine(this.k, GENESIS_HASH);
    this.gdStore = new GhostdagStore();
    this.blockRewardSompi = options?.blockRewardSompi;
    this.genesisDaaScore = options?.initialDaaScore ?? 0n;
    this.now = options?.now ?? Date.now;
    this.mergeDepth = options?.mergeDepth ?? CONSENSUS_MERGE_DEPTH;
    this.finalityDepth = options?.finalityDepth ?? CONSENSUS_FINALITY_DEPTH;
    this.difficultyParams = {
      ...DEFAULT_DIFFICULTY_PARAMS,
      ...(options?.difficultyWindowSize !== undefined ? { windowSize: options.difficultyWindowSize } : {}),
      ...(options?.minDifficultyWindowSize !== undefined ? { minWindowSize: options.minDifficultyWindowSize } : {}),
      ...(options?.difficultySampleRate !== undefined ? { sampleRate: BigInt(options.difficultySampleRate) } : {})
    };
    // difficulty.rs SampledDifficultyManager::new: check_min_difficulty_window_size
    if (this.difficultyParams.minWindowSize > this.difficultyParams.windowSize) {
      throw new Error(`min_difficulty_window_size ${this.difficultyParams.minWindowSize} is expected to be <= difficulty_window_size ${this.difficultyParams.windowSize}`);
    }
    this.windowView = { ...this.windowView, difficulty: this.difficultyParams };

    this.initGenesis();
    this.virtualGd = this.gdEngine.ghostdag([GENESIS_HASH], this.gdStore, this.bitsOf);
    this.virtualDaaScore = this.daaScore(this.virtualGd);
  }

  private initGenesis(): void {
    this.gdStore.insert(GENESIS_HASH, genesisGhostdagData(GENESIS_HASH));
    // genesis.rs: the genesis block's only transaction is a coinbase with no outputs
    const coinbase = genesisCoinbaseTransaction(this.cbParams);
    const genesisBlock: SimulatorBlock = {
      header: {
        hash: GENESIS_HASH,
        version: 0,
        parents: [],
        selectedParent: GENESIS_HASH,
        blueScore: 0n,
        blueWork: 0n,
        daaScore: this.genesisDaaScore,
        timestampMs: SIMNET_GENESIS_TIMESTAMP_MS,
        bits: SIMNET_BLOCK_BITS,
        nonce: 0
      },
      transactions: [coinbase.transaction],
      transactionIds: [coinbase.transactionId],
      acceptedTransactionIds: []
    };
    this.blocksByHash.set(GENESIS_HASH, genesisBlock);
    this.tipHashes = [GENESIS_HASH];
  }

  public getVirtualDaaScore(): bigint {
    return this.virtualDaaScore;
  }

  /** The tips of the DAG the simulated node knows, by (blue work, hash) descending. */
  public getTipHashes(): ReadonlyArray<string> {
    return this.visibleTips();
  }

  /** The virtual's parents (pick_virtual_parents): the sink first. */
  public getVirtualParents(): ReadonlyArray<string> {
    return [...this.virtualParents];
  }

  public getBlock(hash: string): SimulatorBlock | undefined {
    return this.blocksByHash.get(hash);
  }

  public getAllBlocks(): SimulatorBlock[] {
    return Array.from(this.blocksByHash.values());
  }

  /** The GHOSTDAG data the engine computed for a block (undefined for unknown blocks). */
  public getGhostdagData(hash: string): GhostdagData | undefined {
    return this.gdStore.getData(hash);
  }

  /** The virtual's selected parent (the sink). */
  public getSink(): string {
    return this.virtualGd.selectedParent;
  }

  public getBlueScore(): bigint {
    return BigInt(this.gdStore.getBlueScore(this.getSink()) ?? 0);
  }

  /** Whether `hash` is disqualified from the selected chain (its transactions are invalid in its own UTXO context). */
  public isDisqualifiedFromChain(hash: string): boolean {
    return this.disqualified.has(hash);
  }

  /** Whether `hash` is on the virtual's selected chain. */
  public isChainBlock(hash: string): boolean {
    return hash === GENESIS_HASH || this.acceptedIndex.has(hash);
  }

  /** The UTXOs adding a block added to and removed from the virtual's UTXO set (empty for genesis and unknown blocks). */
  public getUtxoDiff(hash: string): BlockUtxoDiff {
    return this.utxoDiffs.get(hash) ?? { added: [], removed: [] };
  }

  /** Past median time (ms) of the virtual. */
  public getPastMedianTimeMs(): bigint {
    return BigInt(this.pastMedianTime(this.virtualGd));
  }

  /** The subsidy a block at `daaScore` carries (calc_block_subsidy, or the configured override). */
  public blockSubsidy(daaScore: bigint): bigint {
    return this.blockRewardSompi ?? calcBlockSubsidy(this.cbParams, daaScore);
  }

  /** The ids of the transactions a block contains (coinbase first). */
  public containedTransactionIds(block: SimulatorBlock): ReadonlyArray<string> {
    return block.transactionIds ?? [];
  }

  /**
   * The chain block that accepted `txId` (it merges the block containing it), with the containing block; undefined
   * while the containing block is not merged yet (it is the sink, or off the selected chain).
   */
  public findAcceptance(txId: string): { containingBlockHash: string; acceptingBlockHash?: string } | undefined {
    const id = txId.toLowerCase();
    let containing: SimulatorBlock | undefined;
    for (const b of this.blocksByHash.values()) {
      if (this.containedTransactionIds(b).includes(id)) {
        containing = b;
        break;
      }
    }
    if (!containing) return undefined;
    const chain = this.getSelectedChain(this.getSink());
    const accepting = chain.find((b) => b.acceptedTransactionIds.includes(id));
    return { containingBlockHash: containing.header.hash, ...(accepting ? { acceptingBlockHash: accepting.header.hash } : {}) };
  }

  // ── mining ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Mines a block as the node's block template builds it (processor.rs `build_block_template`): its parents are the
   * virtual's (or `explicitParents`, selected parent first: a node that knows only their past); its transactions are
   * the mempool's ready transactions that are valid in the UTXO state of those parents' virtual, at the block's DAA
   * score and past median time (header context: lock time; UTXO context: see the class comment). A transaction found
   * invalid is removed from the mempool, with its redeemers unless an input is missing (mining/src/manager.rs); with
   * explicit parents it is only left out. Its coinbase pays the mergeset (coinbase.ts). The ledger then becomes the new
   * virtual's UTXO set.
   */
  public mineBlock(
    minerAddress: string,
    minerScriptPublicKey: string,
    mempool: Mempool,
    ledger: UtxoLedger,
    explicitParents?: string[]
  ): SimulatorBlock {
    const useVirtual = !explicitParents || explicitParents.length === 0;
    let parents = useVirtual ? [...this.virtualParents] : [...new Set(explicitParents)];
    // the virtual's parents are an antichain within the limits by construction (pick_virtual_parents)
    if (!useVirtual) this.checkParents(parents);
    let gd = this.gdEngine.ghostdag(parents, this.gdStore, this.bitsOf);
    // the template's parents list the selected parent first (build_block_template_from_virtual_state asserts it)
    parents = [gd.selectedParent, ...parents.filter((p) => p !== gd.selectedParent)];
    gd = this.gdEngine.ghostdag(parents, this.gdStore, this.bitsOf);
    this.checkMergesetSize(gd);
    this.checkBoundedMergeDepth(gd);
    const daaScore = this.daaScore(gd);
    const pmt = this.pastMedianTime(gd);
    const difficulty = this.difficulty(gd);

    const journal = new LedgerJournal(ledger);
    let acceptance: AcceptanceDiff;
    let step: LedgerJournal | undefined;
    if (useVirtual) {
      if (!this.virtualDiff?.rewards) {
        if (this.virtualDiff) journal.undo(this.virtualDiff);
        this.virtualDiff = this.accept(this.virtualGd, this.virtualDaaScore, new LedgerJournal(ledger, journal));
      }
      acceptance = this.virtualDiff;
    } else {
      // the UTXO state of the block's selected parent, then its mergeset accepted on top of it
      if (this.virtualDiff) journal.undo(this.virtualDiff);
      this.virtualDiff = undefined;
      const reached = this.moveTo(gd.selectedParent, journal);
      if (reached !== gd.selectedParent) {
        this.resolveVirtual(ledger, journal);
        throw ruleError("SIMULATOR_PARENT_DISQUALIFIED", `selected parent ${gd.selectedParent} is disqualified from the chain: no node builds a template on it`);
      }
      step = new LedgerJournal(ledger, journal);
      acceptance = this.accept(gd, daaScore, step);
    }

    // block template: the ready candidates valid in that state, by fee rate, within the block mass
    const selected: ValidatedTx[] = [];
    const spentInBlock = new Set<string>();
    for (const m of mempool.selectTransactionsForBlock()) {
      const verdict = this.validateInUtxoContext(m.transaction, ledger, daaScore, { pastMedianTimeMs: BigInt(pmt), headerContext: true, seqPov: gd.selectedParent });
      const doubleSpend = verdict.ok && m.transaction.inputs.some((i) => spentInBlock.has(UtxoLedger.outpointKey(i.previousOutpoint.transactionId, i.previousOutpoint.index)));
      if (!verdict.ok || doubleSpend) {
        if (useVirtual) mempool.removeTransactionWithRedeemers(m.transactionId, verdict.ok || verdict.code !== "TX_MISSING_OUTPOINTS");
        continue;
      }
      for (const i of m.transaction.inputs) spentInBlock.add(UtxoLedger.outpointKey(i.previousOutpoint.transactionId, i.previousOutpoint.index));
      selected.push({ txId: m.transactionId, tx: m.transaction, fee: verdict.fee, spent: verdict.spent });
    }

    const minerData: CoinbaseMinerData = { scriptPublicKeyVersion: 0, scriptPublicKey: bareScript(minerScriptPublicKey), extraData: "" };
    const coinbase = this.buildCoinbase(daaScore, minerData, gd, acceptance);
    const seq = this.seqCommitFor(gd, daaScore, acceptance);
    if (step) step.rollback();

    const block = this.insertBlock({
      parents,
      gd,
      daaScore,
      difficulty,
      ...(seq ? { seq } : {}),
      timestampMs: Math.max(this.now(), pmt + 1),
      transactions: [coinbase.transaction, ...selected.map((s) => s.tx)],
      transactionIds: [coinbase.transactionId, ...selected.map((s) => s.txId)],
      minerAddress
    });
    this.utxoDiffs.set(block.header.hash, this.resolveVirtual(ledger, journal));
    // mining/src/mempool/handle_new_block_transactions.rs, once the block is in the DAG and the virtual resolved
    mempool.handleNewBlockTransactions(block.transactions, daaScore, {
      ledger,
      virtualDaaScore: this.virtualDaaScore,
      pastMedianTimeMs: this.getPastMedianTimeMs(),
      seqCommit: this.seqCommitAccessor(this.getSink())
    });
    return this.blocksByHash.get(block.header.hash)!;
  }

  /**
   * Adds a block built outside the template, as the node's `submitBlock` validates it, in the node's order: a given
   * timestamp not too far ahead of the clock (TimeTooFarIntoTheFuture), its parents (NoParents, TooManyParents,
   * MissingParents, InvalidParentsRelation), a given DAA score and bits (UnexpectedHeaderDaaScore,
   * UnexpectedDifficulty), a given timestamp after the past median time (TimeTooOld), MergeSetTooBig and
   * ViolatingBoundedMergeDepth; then the body in isolation (a coinbase first and only first, every transaction valid in
   * isolation, the block's compute, transient and storage masses and its lanes and gas within the limits, no duplicate
   * transactions, no double spend inside the block, no transaction spending another of the block: ChainedTransaction)
   * and in context (coinbase payload blue score and subsidy; every lock time final at the block's DAA score / past
   * median time: TxInContextFailed). Not checked: the header's version, proof of work, blue score, blue work and
   * indirect parents, which a submitted block does not carry, and the hash merkle root, which the simulator computes. A block
   * failing them is refused (thrown, nothing changes). A block passing them is added even if its transactions are
   * invalid in UTXO context: those are not accepted when it is merged, and it is disqualified from the chain.
   */
  public submitBlock(submitted: SubmittedBlock, ledger: UtxoLedger): SimulatorBlock {
    const parents = [...submitted.parents];
    // pre_ghostdag_validation.rs check_block_timestamp_in_isolation, before the parents: a given timestamp at most
    // TIMESTAMP_DEVIATION_TOLERANCE (132 s) ahead of the clock. A block the simulator stamps itself is never ahead.
    if (submitted.timestampMs !== undefined) {
      const maxBlockTime = this.now() + CONSENSUS_TIMESTAMP_DEVIATION_TOLERANCE_MS;
      if (submitted.timestampMs > maxBlockTime) {
        throw ruleError("TimeTooFarIntoTheFuture", `the block timestamp is too far into the future: block timestamp is ${submitted.timestampMs} but maximum timestamp allowed is ${maxBlockTime}`);
      }
    }
    if (parents.length === 0) throw ruleError("NoParents", "block has no parents");
    if (new Set(parents).size !== parents.length) throw ruleError("InvalidParentsRelation", "block lists a parent twice");
    this.checkParents(parents);
    if (submitted.hash && this.blocksByHash.has(submitted.hash)) throw ruleError("DuplicateBlock", `block ${submitted.hash} is already known`);
    const gd = this.gdEngine.ghostdag(parents, this.gdStore, this.bitsOf);
    const daaScore = this.daaScore(gd);
    // pre_pow_validation.rs check_difficulty_and_daa_score: a header's DAA score and bits must be the expected ones
    if (submitted.daaScore !== undefined && submitted.daaScore !== daaScore) {
      throw ruleError("UnexpectedHeaderDaaScore", `expected header daa score ${daaScore} but got ${submitted.daaScore}`);
    }
    const difficulty = this.difficulty(gd);
    if (submitted.bits !== undefined && submitted.bits !== difficulty.bits) {
      throw ruleError("UnexpectedDifficulty", `block ${submitted.hash ?? ""} difficulty of ${submitted.bits} is not the expected value of ${difficulty.bits}`);
    }
    // post_pow_validation.rs, in its order: check_median_timestamp, check_mergeset_size_limit, check_bounded_merge_depth
    const pmt = this.pastMedianTime(gd);
    if (submitted.timestampMs !== undefined && submitted.timestampMs <= pmt) {
      throw ruleError("TimeTooOld", `block timestamp of ${submitted.timestampMs} is not after expected ${pmt}`);
    }
    this.checkMergesetSize(gd);
    this.checkBoundedMergeDepth(gd);

    let txs = [...submitted.transactions];
    let txIds: string[];
    let seq: { commit: string; lanes: Map<string, LaneVersion> } | undefined;
    const journal = new LedgerJournal(ledger);
    if (txs.length === 0 || !isCoinbaseTx(txs[0]!)) {
      // build the expected coinbase for the given miner, from the block's own acceptance
      if (!submitted.minerScriptPublicKey) throw ruleError("FirstTxNotCoinbase", "the block's first transaction is not a coinbase and no miner was given");
      if (this.virtualDiff) journal.undo(this.virtualDiff);
      this.virtualDiff = undefined;
      const reached = this.moveTo(gd.selectedParent, journal);
      let coinbase: { transaction: KaspaRpcTransaction; transactionId: string };
      if (reached === gd.selectedParent) {
        const step = new LedgerJournal(ledger, journal);
        const acceptance = this.accept(gd, daaScore, step);
        coinbase = this.buildCoinbase(daaScore, { scriptPublicKeyVersion: 0, scriptPublicKey: bareScript(submitted.minerScriptPublicKey), extraData: "" }, gd, acceptance);
        seq = this.seqCommitFor(gd, daaScore, acceptance);
        step.rollback();
      } else {
        // a disqualified selected parent has no UTXO state: the coinbase pays nothing (the block cannot be a chain block)
        coinbase = expectedCoinbaseTransaction(this.cbParams, daaScore, { scriptPublicKeyVersion: 0, scriptPublicKey: bareScript(submitted.minerScriptPublicKey), extraData: "" }, { ...gd, mergesetBlues: [], mergesetReds: [] }, new Map(), new Set());
      }
      txs = [coinbase.transaction, ...txs];
    }
    try {
      txIds = txs.map((tx) => (isCoinbaseTx(tx) ? txIdOfCoinbase(tx) : computeTransactionId(tx)));
      this.checkBodyInIsolation(txs, txIds, daaScore);
      this.checkBodyInContext(txs, txIds, gd, daaScore, pmt);
    } catch (e) {
      this.resolveVirtual(ledger, journal);
      throw e;
    }

    const block = this.insertBlock({
      parents,
      gd,
      daaScore,
      difficulty,
      timestampMs: submitted.timestampMs ?? Math.max(this.now(), pmt + 1),
      transactions: txs,
      transactionIds: txIds,
      ...(seq ? { seq } : {}),
      ...(submitted.acceptedIdMerkleRoot ? { acceptedIdMerkleRoot: submitted.acceptedIdMerkleRoot.toLowerCase() } : {}),
      ...(submitted.hash ? { hash: submitted.hash } : {}),
      ...(submitted.minerAddress ? { minerAddress: submitted.minerAddress } : {})
    });
    this.utxoDiffs.set(block.header.hash, this.resolveVirtual(ledger, journal));
    return this.blocksByHash.get(block.header.hash)!;
  }

  /**
   * Emulates a node that knows only past(target) ∪ {target}: the other blocks are hidden from the virtual (no tip,
   * candidate or parent of it) until a block mined or submitted on top of them makes them known again, or
   * `clearSinkPin`. The sink is then the node's choice over the known blocks (sink_search_algorithm), usually `target`
   * itself, and the ledger becomes that virtual's UTXO set. Returns false for an unknown block.
   */
  public reorganizeToTip(targetTipHash: string, ledger: UtxoLedger): boolean {
    if (!this.blocksByHash.has(targetTipHash)) return false;
    const known = this.pastOf(targetTipHash);
    known.add(targetTipHash);
    this.hidden = new Set([...this.blocksByHash.keys()].filter((h) => !known.has(h)));
    this.resolveVirtual(ledger, new LedgerJournal(ledger));
    return true;
  }

  /** Makes every block known again (see reorganizeToTip) and updates the virtual and the ledger accordingly. */
  public clearSinkPin(ledger: UtxoLedger): void {
    this.hidden.clear();
    this.resolveVirtual(ledger, new LedgerJournal(ledger));
  }

  /**
   * Retrieves the selected chain of blocks from `tipHash` backwards to GENESIS.
   * Returned in chronological order (earliest block after genesis first, tip last).
   */
  public getSelectedChain(tipHash: string): SimulatorBlock[] {
    const chain: SimulatorBlock[] = [];
    let curr: string | undefined = tipHash;
    const visited = new Set<string>();

    while (curr && curr !== GENESIS_HASH && !visited.has(curr)) {
      visited.add(curr);
      const b = this.blocksByHash.get(curr);
      if (!b) break;
      chain.unshift(b);
      curr = b.header.selectedParent;
    }
    return chain;
  }

  /** A copy with the same blocks, tips, GHOSTDAG data and acceptance bookkeeping (pair it with a copy of the ledger). */
  public clone(): DagChain {
    const next = new DagChain({
      k: this.k,
      networkId: this.networkId,
      initialDaaScore: this.genesisDaaScore,
      ...(this.blockRewardSompi !== undefined ? { blockRewardSompi: this.blockRewardSompi } : {}),
      now: this.now,
      mergeDepth: this.mergeDepth,
      finalityDepth: this.finalityDepth,
      difficultyWindowSize: this.difficultyParams.windowSize,
      minDifficultyWindowSize: this.difficultyParams.minWindowSize,
      difficultySampleRate: Number(this.difficultyParams.sampleRate)
    });
    for (const [hash, block] of this.blocksByHash) {
      next.blocksByHash.set(hash, { ...block });
      const gd = this.gdStore.getData(hash as BlockHash);
      if (gd && hash !== GENESIS_HASH) next.gdStore.insert(hash, gd, [...(this.gdStore.getParents(hash) ?? block.header.parents)]);
      const diff = this.utxoDiffs.get(hash);
      if (diff) next.utxoDiffs.set(hash, diff);
    }
    for (const [h, a] of this.minerAddresses) next.minerAddresses.set(h, a);
    for (const [h, d] of this.chainDiffs) next.chainDiffs.set(h, d);
    for (const [h, s] of this.seqStates) next.seqStates.set(h, s);
    for (const h of this.disqualified) next.disqualified.add(h);
    next.tipHashes = [...this.tipHashes];
    next.setAcceptanceState(this.captureAcceptanceState());
    return next;
  }

  /** The acceptance bookkeeping, for snapshots (the ledger must be captured at the same moment). */
  public captureAcceptanceState(): DagAcceptanceState {
    return {
      acceptedChain: [...this.acceptedChain],
      virtualDiff: this.virtualDiff,
      virtualParents: [...this.virtualParents],
      hidden: [...this.hidden]
    };
  }

  /**
   * Restores blocks, tips and acceptance bookkeeping from a snapshot (the ledger is restored by the caller). GHOSTDAG
   * data the store already holds for a block is kept (SIM-14); blocks the store never saw get a minimal entry. The
   * acceptance diffs, verdicts, commitments and miners of the blocks that are not restored are dropped. Without
   * `acceptance` (an old snapshot), the ledger is assumed to be the virtual's UTXO set and the bookkeeping is rebuilt
   * from the chain diffs this DAG computed; the `daaScore` argument is ignored (the DAA score derives from the DAG).
   */
  public restoreFrom(
    blocks: ReadonlyArray<SimulatorBlock>,
    _tipHashes: ReadonlyArray<string>,
    _daaScore?: bigint,
    acceptance?: DagAcceptanceState
  ): void {
    this.blocksByHash.clear();
    for (const b of blocks) {
      this.blocksByHash.set(b.header.hash, { ...b });
      if (this.gdStore.has(b.header.hash)) continue;
      const parents = [...b.header.parents];
      this.gdStore.insert(
        b.header.hash,
        {
          blueScore: Number(b.header.blueScore),
          blueWork: b.header.blueWork,
          selectedParent: b.header.selectedParent,
          mergesetBlues: [b.header.selectedParent],
          mergesetReds: [],
          bluesAnticoneSizes: [0]
        },
        parents
      );
    }
    for (const hash of [...this.utxoDiffs.keys()]) if (!this.blocksByHash.has(hash)) this.utxoDiffs.delete(hash);
    // What this DAG computed for the blocks that are gone goes with them. The block hash does not cover the coinbase
    // (SIM-14), so a block mined after the restore on the same parents with the same transactions takes the hash of a
    // dropped one: it must not inherit that block's acceptance diff (its coinbase paid another miner), its verdict or
    // its miner. The entries of the restored blocks stay: the chain needs their diffs to undo them.
    for (const hash of [...this.chainDiffs.keys()]) if (!this.blocksByHash.has(hash)) this.chainDiffs.delete(hash);
    for (const hash of [...this.disqualified]) if (!this.blocksByHash.has(hash)) this.disqualified.delete(hash);
    for (const hash of [...this.seqStates.keys()]) if (hash !== GENESIS_HASH && !this.blocksByHash.has(hash)) this.seqStates.delete(hash);
    for (const hash of [...this.minerAddresses.keys()]) if (!this.blocksByHash.has(hash)) this.minerAddresses.delete(hash);
    // the tips of the whole DAG (a snapshot taken while blocks were hidden lists only the known ones)
    const hasChild = new Set<string>();
    for (const b of this.blocksByHash.values()) for (const p of b.header.parents) hasChild.add(p);
    this.tipHashes = [...this.blocksByHash.keys()].filter((h) => !hasChild.has(h));
    this.sortTips();
    if (acceptance) {
      this.setAcceptanceState(acceptance);
    } else {
      const chain = this.getSelectedChain(this.tipHashes[0] ?? GENESIS_HASH).map((b) => b.header.hash);
      this.setAcceptanceState({ acceptedChain: chain.filter((h) => this.chainDiffs.has(h)), virtualDiff: undefined });
    }
  }

  // ── block insertion and validation ───────────────────────────────────────────────────────────────────────────────

  private insertBlock(b: {
    parents: string[];
    gd: GhostdagData;
    daaScore: bigint;
    difficulty: { window: SortableWindowBlock[] | undefined; bits: number };
    timestampMs: number;
    transactions: KaspaRpcTransaction[];
    transactionIds: string[];
    hash?: string;
    minerAddress?: string;
    /** The block's sequencing commitment as the simulator computed it (with its lanes), or as a submitted header gave it. */
    seq?: { commit: string; lanes: Map<string, LaneVersion> };
    acceptedIdMerkleRoot?: string;
  }): SimulatorBlock {
    // SIM-14: the hash depends only on the DAG's history (DAA score, how many blocks precede it, parents and the
    // transactions it carries), never on the clock, so the same history always gives the same block hashes. It is not
    // the node's header hash (header-hash.ts), which commits to fields the simulator does not compute.
    let blockHash = b.hash;
    if (!blockHash) {
      const h = new KaspaHasher("BlockHash");
      h.u64(b.daaScore);
      h.u64(BigInt(this.blocksByHash.size));
      for (const p of b.parents) h.bytes(hexToBytes(p));
      for (const id of b.transactionIds.slice(1)) h.bytes(hexToBytes(id));
      blockHash = bytesToHex(h.digest());
    }
    this.gdStore.insert(blockHash, b.gd, b.parents);

    // Accepted by this block until it is a chain block: the transactions of the blocks it merges (selected parent
    // first, then the other blues, then the reds). A chain block's list is replaced by what it really accepted.
    const mergedTxIds: string[] = [];
    for (const merged of [...b.gd.mergesetBlues, ...b.gd.mergesetReds]) {
      const m = this.blocksByHash.get(merged);
      if (m) mergedTxIds.push(...this.containedTransactionIds(m));
    }

    const block: SimulatorBlock = {
      header: {
        hash: blockHash,
        version: BLOCK_HEADER_VERSION,
        parents: b.parents,
        selectedParent: b.gd.selectedParent,
        blueScore: BigInt(b.gd.blueScore),
        blueWork: b.gd.blueWork,
        daaScore: b.daaScore,
        timestampMs: b.timestampMs,
        bits: b.difficulty.bits,
        nonce: 0,
        ...(b.acceptedIdMerkleRoot !== undefined || b.seq ? { acceptedIdMerkleRoot: b.acceptedIdMerkleRoot ?? b.seq!.commit } : {})
      },
      transactions: b.transactions,
      transactionIds: b.transactionIds,
      acceptedTransactionIds: mergedTxIds
    };
    this.blocksByHash.set(blockHash, block);
    // the simulator's own computation; a submitted header's value is only checked once the block is on the chain
    if (b.seq && (b.acceptedIdMerkleRoot === undefined || b.acceptedIdMerkleRoot === b.seq.commit)) this.seqStates.set(blockHash, b.seq);
    if (b.difficulty.window) {
      this.difficultyWindows.set(blockHash, b.difficulty.window);
      if (this.difficultyWindows.size > 2000) this.difficultyWindows.delete(this.difficultyWindows.keys().next().value!);
    }
    if (b.minerAddress) this.minerAddresses.set(blockHash, b.minerAddress);

    const parentSet = new Set(b.parents);
    this.tipHashes = this.tipHashes.filter((t) => !parentSet.has(t));
    this.tipHashes.push(blockHash);
    this.sortTips();

    // a block built on hidden blocks makes its past known again
    if (this.hidden.size > 0) for (const h of this.pastOf(blockHash)) this.hidden.delete(h);
    return block;
  }

  /** pre_ghostdag_validation.rs check_parents_limit / check_parents_exist / check_parents_incest. */
  private checkParents(parents: ReadonlyArray<string>): void {
    if (parents.length === 0) throw ruleError("NoParents", "block has no parents");
    if (parents.length > this.maxParents) throw ruleError("TooManyParents", `block has ${parents.length} parents where the max allowed is ${this.maxParents}`);
    for (const p of parents) if (!this.blocksByHash.has(p)) throw ruleError("MissingParents", `unknown parent block ${p}`);
    for (const a of parents) {
      for (const b of parents) {
        if (a !== b && this.isInPast(a, b)) throw ruleError("InvalidParentsRelation", `parent ${a} is an ancestor of parent ${b}`);
      }
    }
  }

  /** post_pow_validation.rs check_mergeset_size_limit. */
  private checkMergesetSize(gd: GhostdagData): void {
    const size = gd.mergesetBlues.length + gd.mergesetReds.length;
    if (size > CONSENSUS_MERGESET_SIZE_LIMIT) throw ruleError("MergeSetTooBig", `mergeset size ${size} is above the limit ${CONSENSUS_MERGESET_SIZE_LIMIT}`);
  }

  /** post_pow_validation.rs check_bounded_merge_depth: a red outside future(merge depth root) must be kosherized. */
  private checkBoundedMergeDepth(gd: GhostdagData): void {
    if (this.mergeBoundBreakingReds(gd).length > 0) throw ruleError("ViolatingBoundedMergeDepth", "block is violating bounded merge depth");
  }

  /**
   * The reds of `gd`'s mergeset that violate the merge bound (post_pow_validation.rs check_bounded_merge_depth,
   * processor.rs remove_bounded_merge_breaking_parents): not in the future of the merge depth root and not in the past
   * of a kosherizing blue (block_depth.rs kosherizing_blues: a mergeset blue with the root on its selected chain).
   */
  private mergeBoundBreakingReds(gd: GhostdagData): string[] {
    if (gd.mergesetReds.length === 0) return [];
    const root = this.blockAtDepth(gd, this.mergeDepth);
    let kosherizing: string[] | undefined;
    const bad: string[] = [];
    for (const red of gd.mergesetReds) {
      if (this.isInPast(root, red)) continue;
      kosherizing ??= gd.mergesetBlues.filter((blue) => this.isChainAncestor(root, blue));
      if (!kosherizing.some((blue) => this.isInPast(red, blue))) bad.push(red);
    }
    return bad;
  }

  /**
   * block_depth.rs calculate_block_at_depth with the pruning point at genesis (the simulator never prunes): genesis while
   * the blue score is below `depth`, else the highest block of the selected chain (selected parent included) whose blue
   * score is below `blueScore - depth` (the node walks forward from the selected parent's own point, which is that
   * block or one below it; both give the same block). Merge depth root (`merge_depth`) and finality point
   * (`finality_depth`).
   */
  private blockAtDepth(gd: GhostdagData, depth: number): string {
    if (gd.blueScore < depth) return GENESIS_HASH;
    const required = gd.blueScore - depth;
    const bs = (h: string) => this.gdStore.getBlueScore(h) ?? 0;
    let cur = gd.selectedParent;
    if (bs(cur) < required) return cur;
    // invariant: bs(cur) >= required; climb down the skip lists while that holds
    for (let i = this.skipTable(cur).length - 1; i >= 0; i--) {
      const table = this.skipTable(cur);
      if (i < table.length && bs(table[i]!) >= required) cur = table[i]!;
    }
    return this.skipTable(cur)[0] ?? GENESIS_HASH;
  }

  /** skips[h]: h's selected parent, its 2nd, 4th, 8th … selected ancestors (built iteratively from the nearest known). */
  private skipTable(hash: string): string[] {
    const known = this.skips.get(hash);
    if (known) return known;
    if (!this.skips.has(GENESIS_HASH)) this.skips.set(GENESIS_HASH, []);
    const pending: string[] = [];
    for (let h = hash; !this.skips.has(h); h = this.gdStore.getSelectedParent(h) ?? GENESIS_HASH) pending.push(h);
    for (let i = pending.length - 1; i >= 0; i--) {
      const h = pending[i]!;
      const table = [this.gdStore.getSelectedParent(h) ?? GENESIS_HASH];
      for (let k = 1; ; k++) {
        const mid = this.skips.get(table[k - 1]!)!;
        if (mid.length < k) break;
        table.push(mid[k - 1]!);
      }
      this.skips.set(h, table);
    }
    return this.skips.get(hash)!;
  }

  /**
   * body_validation_in_isolation.rs, in its order: a coinbase first and only first, every transaction valid in isolation
   * (tx_validation_in_isolation.rs), the block's masses and lanes (check_block_mass), then duplicates, double spends and
   * chained transactions. The hash merkle root is the simulator's own: a submitted block carries none to check.
   */
  private checkBodyInIsolation(txs: ReadonlyArray<KaspaRpcTransaction>, txIds: ReadonlyArray<string>, daaScore: bigint): void {
    if (txs.length === 0) throw ruleError("NoTransactions", "block has no transactions");
    if (!isCoinbaseTx(txs[0]!)) throw ruleError("FirstTxNotCoinbase", "the first transaction is not a coinbase");
    txs.forEach((tx, i) => {
      if (i > 0 && isCoinbaseTx(tx)) throw ruleError("MultipleCoinbases", `transaction ${i} is a coinbase`);
    });
    for (let i = 1; i < txs.length; i++) {
      // no UTXO is passed and finality is left to the context check: a transaction passing isolation stops at the
      // (expected) missing-outpoints check
      const r = validateTransactionScripts(txs[i]!, [], daaScore, { skipFinality: true, consensusOnly: true });
      if (!r.valid && r.code !== "TX_MISSING_OUTPOINTS") {
        throw ruleError("TxInIsolationValidationFailed", `transaction ${txIds[i]}: ${r.error}`, { transactionId: txIds[i] });
      }
    }
    this.checkBlockMass(txs);
    if (new Set(txIds).size !== txIds.length) throw ruleError("DuplicateTransactions", "block contains a transaction twice");
    const spent = new Set<string>();
    const ids = new Set(txIds);
    for (let i = 1; i < txs.length; i++) {
      for (const inp of txs[i]!.inputs) {
        const key = UtxoLedger.outpointKey(inp.previousOutpoint.transactionId, inp.previousOutpoint.index);
        if (spent.has(key)) throw ruleError("DoubleSpendInSameBlock", `outpoint ${key} is spent twice in the block`);
        spent.add(key);
        if (ids.has(inp.previousOutpoint.transactionId.toLowerCase())) throw ruleError("ChainedTransaction", `outpoint ${key} is created in the same block`);
      }
    }
  }

  /**
   * body_validation_in_isolation.rs `check_block_mass`: the compute, transient and storage masses of all the block's
   * transactions, each summed against its own limit (the storage mass is the one each transaction commits to; its
   * truth is checked in UTXO context), then the lanes: the non-coinbase transactions occupy at most
   * CONSENSUS_LANES_PER_BLOCK_LIMIT subnetwork ids, and one lane's gas sums to at most CONSENSUS_GAS_PER_LANE_LIMIT.
   * Checked transaction by transaction, as the node does, so the first limit crossed is the one reported.
   */
  private checkBlockMass(txs: ReadonlyArray<KaspaRpcTransaction>): void {
    const limits = V1_MASS_PARAMS.blockLimits;
    let compute = 0n;
    let transient = 0n;
    let storage = 0n;
    const lanes = new Map<string, bigint>();
    for (const tx of txs) {
      const nc = nonContextualMasses(tx);
      compute += nc.computeMass;
      transient += nc.transientMass;
      storage += BigInt(tx.mass ?? 0);
      if (compute > limits.compute) throw ruleError("ExceedsComputeMassLimit", `block compute mass ${compute} exceeds limit of ${limits.compute}`);
      if (transient > limits.transient) throw ruleError("ExceedsTransientMassLimit", `block transient storage mass ${transient} exceeds limit of ${limits.transient}`);
      if (storage > limits.storage) throw ruleError("ExceedsStorageMassLimit", `block persistent storage mass ${storage} exceeds limit of ${limits.storage}`);
      if (isCoinbaseTx(tx)) continue;
      const lane = String(tx.subnetworkId ?? "").toLowerCase();
      const used = lanes.get(lane);
      if (used === undefined && lanes.size >= CONSENSUS_LANES_PER_BLOCK_LIMIT) {
        throw ruleError("ExceedsLanesPerBlockLimit", `block has ${lanes.size + 1} lanes, exceeding limit of ${CONSENSUS_LANES_PER_BLOCK_LIMIT}`);
      }
      const gas = (used ?? 0n) + BigInt(tx.gas ?? 0);
      lanes.set(lane, gas);
      if (gas > CONSENSUS_GAS_PER_LANE_LIMIT) {
        throw ruleError("ExceedsGasPerLaneLimit", `block lane ${lane} gas ${gas} exceeds limit of ${CONSENSUS_GAS_PER_LANE_LIMIT}`);
      }
    }
  }

  /**
   * body_validation_in_context.rs: the coinbase payload's blue score and subsidy, and every transaction final at the
   * block's DAA score / past median time (TxInContextFailed). Isolation was checked before (checkBodyInIsolation).
   */
  private checkBodyInContext(txs: ReadonlyArray<KaspaRpcTransaction>, txIds: ReadonlyArray<string>, gd: GhostdagData, daaScore: bigint, pmt: number): void {
    let data;
    try {
      data = deserializeCoinbasePayload(this.cbParams, String(txs[0]!.payload ?? ""));
    } catch (e: any) {
      throw ruleError("BadCoinbasePayload", String(e?.message ?? e));
    }
    if (data.blueScore !== BigInt(gd.blueScore)) throw ruleError("BadCoinbasePayloadBlueScore", `coinbase payload blue score ${data.blueScore} is not the block's ${gd.blueScore}`);
    const expectedSubsidy = this.blockSubsidy(daaScore);
    if (data.subsidy !== expectedSubsidy) throw ruleError("WrongSubsidy", `coinbase subsidy ${data.subsidy}, expected ${expectedSubsidy}`);
    for (let i = 1; i < txs.length; i++) {
      // no UTXO is passed: a transaction passing isolation and finality stops at the (expected) missing-outpoints check
      const r = validateTransactionScripts(txs[i]!, [], daaScore, { pastMedianTimeMs: BigInt(pmt), consensusOnly: true });
      if (!r.valid && r.code !== "TX_MISSING_OUTPOINTS") {
        throw ruleError(r.code === "TX_NOT_FINALIZED" ? "TxInContextFailed" : "TxInIsolationValidationFailed", `transaction ${txIds[i]}: ${r.error}`, { transactionId: txIds[i] });
      }
    }
  }

  /**
   * validate_transaction_in_utxo_context (and, with `headerContext`, the template's header-context check): resolves the
   * inputs in the ledger (MissingTxOutpoints) and validates the transaction at `povDaaScore`.
   */
  private validateInUtxoContext(
    tx: KaspaRpcTransaction,
    ledger: UtxoLedger,
    povDaaScore: bigint,
    opts: { skipScripts?: boolean; headerContext?: boolean; pastMedianTimeMs?: bigint; seqPov: string }
  ): TxVerdict {
    const spent: SimulatorUtxo[] = [];
    for (const i of tx.inputs) {
      const u = ledger.getUtxo(i.previousOutpoint.transactionId, i.previousOutpoint.index);
      if (!u) return { ok: false, code: "TX_MISSING_OUTPOINTS", error: "one or more of the transaction inputs is missing" };
      spent.push(u);
    }
    const r = validateTransactionScripts(tx, spent, povDaaScore, {
      coinbaseMaturity: ledger.getCoinbaseMaturity(),
      consensusOnly: true,
      skipFinality: !opts.headerContext,
      seqCommit: this.seqCommitAccessor(opts.seqPov),
      ...(opts.skipScripts ? { skipScripts: true } : {}),
      ...(opts.pastMedianTimeMs !== undefined ? { pastMedianTimeMs: opts.pastMedianTimeMs } : {})
    });
    if (!r.valid) return { ok: false, code: r.code ?? "TX_INVALID", error: r.error ?? "invalid" };
    const mass = checkMassCommitment(tx, spent);
    if (!mass.ok) return { ok: false, code: mass.code, error: mass.error };
    return { ok: true, fee: r.feeSompi, spent };
  }

  // ── virtual, DAA score, past median time ─────────────────────────────────────────────────────────────────────────

  private setAcceptanceState(s: DagAcceptanceState): void {
    this.acceptedChain = s.acceptedChain.filter((h) => this.blocksByHash.has(h));
    this.acceptedIndex = new Map(this.acceptedChain.map((h, i) => [h, i]));
    this.virtualDiff = s.virtualDiff;
    this.hidden = new Set((s.hidden ?? []).filter((h) => this.blocksByHash.has(h)));
    const vp = (s.virtualParents ?? []).filter((h) => this.blocksByHash.has(h));
    this.virtualParents = vp.length > 0 ? [...vp] : [this.acceptedChain[this.acceptedChain.length - 1] ?? GENESIS_HASH];
    this.virtualGd = this.gdEngine.ghostdag(this.virtualParents, this.gdStore, this.bitsOf);
    this.virtualDaaScore = this.daaScore(this.virtualGd);
  }

  /** Tips by (blue work, hash) descending (ordering.rs SortableBlock). */
  private sortTips(): void {
    this.tipHashes.sort((a, b) => this.compareDesc(a, b));
  }

  private compareDesc(a: string, b: string): number {
    const wa = this.gdStore.getBlueWork(a) ?? 0n;
    const wb = this.gdStore.getBlueWork(b) ?? 0n;
    if (wa !== wb) return wa > wb ? -1 : 1;
    return a > b ? -1 : a < b ? 1 : 0;
  }

  /** The tips of the known DAG (all tips unless blocks are hidden by reorganizeToTip). */
  private visibleTips(): string[] {
    if (this.hidden.size === 0) return [...this.tipHashes];
    const hasVisibleChild = new Set<string>();
    for (const [h, b] of this.blocksByHash) {
      if (this.hidden.has(h)) continue;
      for (const p of b.header.parents) hasVisibleChild.add(p);
    }
    return [...this.blocksByHash.keys()].filter((h) => !this.hidden.has(h) && !hasVisibleChild.has(h)).sort((a, b) => this.compareDesc(a, b));
  }

  private daaOf(hash: string): bigint {
    const b = this.blocksByHash.get(hash);
    if (!b) throw new Error(`unknown block ${hash}`);
    return b.header.daaScore;
  }

  /** The window rules' view of this DAG (window.ts). */
  private readonly windowView: DagWindowView = {
    genesisHash: GENESIS_HASH,
    ghostdag: (h) => this.gdStore.getData(h),
    daaScore: (h) => this.daaOf(h),
    timestampMs: (h) => this.blocksByHash.get(h)?.header.timestampMs ?? SIMNET_GENESIS_TIMESTAMP_MS,
    bits: (h) => this.bitsOf(h),
    difficulty: DEFAULT_DIFFICULTY_PARAMS,
    cachedDifficultyWindow: (h) => this.difficultyWindows.get(h)
  };

  /**
   * The difficulty window and bits of `gd`'s block (window.rs block_daa_window + calculate_difficulty_bits). The sampled
   * DAA indexes along the block's selected chain are distinct integers above the genesis DAA score and at most the
   * block's own, so with fewer than (minWindowSize − 1) × sample rate DAA blocks since the genesis the window cannot
   * reach minWindowSize: it is not built and the selected parent's bits are kept, as the node does with a short window.
   */
  private difficulty(gd: GhostdagData): { window: SortableWindowBlock[] | undefined; bits: number } {
    const p = this.difficultyParams;
    if (this.daaScore(gd) - this.genesisDaaScore < BigInt(p.minWindowSize - 1) * p.sampleRate) {
      return { window: undefined, bits: calcDifficultyBits(gd, this.windowView, []) };
    }
    const window = difficultyWindow(gd, this.windowView);
    return { window, bits: calcDifficultyBits(gd, this.windowView, window) };
  }

  /** The bits of a block on the virtual's parents (the template's; virtual_state.bits). */
  public getVirtualBits(): number {
    return this.difficulty(this.virtualGd).bits;
  }

  /** difficulty.rs calc_daa_score (window.ts calcDaaScore). */
  private daaScore(gd: GhostdagData): bigint {
    return calcDaaScore(gd, this.windowView);
  }

  /** window.rs + past_median_time.rs (window.ts calcPastMedianTime), for `gd`'s block. */
  private pastMedianTime(gd: GhostdagData): number {
    return calcPastMedianTime(gd, this.windowView);
  }

  /** Whether `ancestor` is in the past of `descendant` (or is it). */
  private isInPast(ancestor: string, descendant: string): boolean {
    if (ancestor === descendant || ancestor === GENESIS_HASH) return true;
    const ia = this.gdStore.getIndex(ancestor);
    const seen = new Set<string>([descendant]);
    const stack = [descendant];
    while (stack.length > 0) {
      const h = stack.pop()!;
      for (const p of this.gdStore.getParents(h) ?? []) {
        if (p === ancestor) return true;
        if (seen.has(p)) continue;
        seen.add(p);
        const ip = this.gdStore.getIndex(p);
        if (ia !== undefined && ip !== undefined && ip < ia) continue;
        stack.push(p);
      }
    }
    return false;
  }

  /** past(hash), genesis included. */
  private pastOf(hash: string): Set<string> {
    const out = new Set<string>();
    const stack = [hash];
    while (stack.length > 0) {
      const h = stack.pop()!;
      for (const p of this.gdStore.getParents(h) ?? this.blocksByHash.get(h)?.header.parents ?? []) {
        if (out.has(p)) continue;
        out.add(p);
        stack.push(p);
      }
    }
    out.add(GENESIS_HASH);
    return out;
  }

  /** Whether `ancestor` is on the selected chain of `block` (reachability is_chain_ancestor_of). */
  private isChainAncestor(ancestor: string, block: string): boolean {
    if (ancestor === GENESIS_HASH) return true;
    const target = this.gdStore.getBlueScore(ancestor) ?? 0;
    let h = block;
    while (h !== GENESIS_HASH && (this.gdStore.getBlueScore(h) ?? 0) >= target) {
      if (h === ancestor) return true;
      h = this.gdStore.getSelectedParent(h) ?? GENESIS_HASH;
    }
    return false;
  }

  // ── acceptance and virtual resolution ────────────────────────────────────────────────────────────────────────────

  /**
   * processor.rs `resolve_virtual`: undo the virtual's diff, find the sink (sink_search_algorithm), pick the virtual's
   * parents (pick_virtual_parents), then accept the virtual's mergeset. Returns the net change of the ledger since
   * `journal` was opened.
   */
  private resolveVirtual(ledger: UtxoLedger, journal: LedgerJournal): BlockUtxoDiff {
    if (this.virtualDiff) journal.undo(this.virtualDiff);
    this.virtualDiff = undefined;

    // the finality point of the previous virtual (virtual_finality_point): only tips in its future are considered
    const finalityPoint = this.blockAtDepth(this.virtualGd, this.finalityDepth);
    // sink_search_algorithm: a max-heap of the tips by (blue work, hash); a candidate without the finality point on its
    // chain violates finality and is skipped (its parents in the finality point's future are still pushed)
    const heap = this.visibleTips().filter((t) => this.isInPast(finalityPoint, t));
    let sink = GENESIS_HASH;
    let candidates: string[] = [];
    while (heap.length > 0) {
      const candidate = heap.shift()!;
      if (this.isChainAncestor(finalityPoint, candidate) && this.moveTo(candidate, journal) === candidate) {
        sink = candidate;
        // blocks with less blue work than the candidate's merge depth root would be removed by the bounded merge rule
        const filteringWork = this.gdStore.getBlueWork(this.blockAtDepth(this.gdStore.getData(candidate)!, this.mergeDepth)) ?? 0n;
        const cut = heap.findIndex((h) => (this.gdStore.getBlueWork(h) ?? 0n) < filteringWork);
        candidates = cut < 0 ? heap : heap.slice(0, cut);
        break;
      }
      for (const p of this.gdStore.getParents(candidate) ?? []) {
        if (!this.isInPast(finalityPoint, p)) continue;
        if (heap.some((h) => this.isInPast(p, h))) continue;
        heap.push(p);
      }
      heap.sort((a, b) => this.compareDesc(a, b));
    }
    if (sink === GENESIS_HASH) this.moveTo(GENESIS_HASH, journal);

    this.virtualParents = this.pickVirtualParents(sink, candidates);
    this.virtualGd = this.gdEngine.ghostdag(this.virtualParents, this.gdStore, this.bitsOf);
    this.virtualDaaScore = this.daaScore(this.virtualGd);
    this.virtualDiff = this.accept(this.virtualGd, this.virtualDaaScore, new LedgerJournal(ledger, journal));
    return journal.net();
  }

  /**
   * processor.rs `pick_virtual_parents`: the sink, then the candidates (an antichain, by descending blue work) while
   * the parents stay within the network's maximum and the mergeset within the mergeset size limit (`mergeset_increase`;
   * a candidate whose past would exceed the budget is replaced by the block where the budget ran out). The node keeps
   * the first half of max parents by blue work and draws the rest at random among up to 3 × max parents candidates;
   * the simulator keeps them in blue-work order, one of the node's possible draws. Then the bounded-merge filter
   * (remove_bounded_merge_breaking_parents).
   */
  private pickVirtualParents(sink: string, candidatesIn: ReadonlyArray<string>): string[] {
    const candidates = candidatesIn.slice(0, maxVirtualParentCandidates(this.maxParents));
    const parents = [sink];
    let mergesetSize = 1;
    while (candidates.length > 0) {
      const candidate = candidates.shift()!;
      if (mergesetSize >= CONSENSUS_MERGESET_SIZE_LIMIT || parents.length >= this.maxParents) break;
      const r = this.mergesetIncrease(parents, candidate, CONSENSUS_MERGESET_SIZE_LIMIT - mergesetSize);
      if (r.accepted) {
        mergesetSize += r.increase;
        parents.push(candidate);
      } else {
        if (candidates.some((c) => this.isInPast(c, r.newCandidate))) continue;
        for (let i = candidates.length - 1; i >= 0; i--) if (this.isInPast(r.newCandidate, candidates[i]!)) candidates.splice(i, 1);
        candidates.push(r.newCandidate);
      }
    }
    // remove_bounded_merge_breaking_parents: drop every parent with a merge-bound-violating red in its past
    const bad = this.mergeBoundBreakingReds(this.gdEngine.ghostdag(parents, this.gdStore, this.bitsOf));
    return bad.length === 0 ? parents : parents.filter((h) => !bad.some((red) => this.isInPast(red, h)));
  }

  /** processor.rs `mergeset_increase`: the blocks of past(candidate) ∪ {candidate} outside past(selected parents). */
  private mergesetIncrease(selected: ReadonlyArray<string>, candidate: string, budget: number): { accepted: true; increase: number } | { accepted: false; newCandidate: string } {
    const queue = [...(this.gdStore.getParents(candidate) ?? [])];
    const visited = new Set(queue);
    let increase = 1;
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (selected.some((s) => this.isInPast(current, s))) continue;
      increase += 1;
      if (increase > budget) return { accepted: false, newCandidate: current };
      for (const p of this.gdStore.getParents(current) ?? []) {
        if (!visited.has(p)) {
          visited.add(p);
          queue.push(p);
        }
      }
    }
    return { accepted: true, increase };
  }

  /**
   * processor.rs `calculate_utxo_state_relatively`: moves the ledger (whose virtual diff is undone) from the state of
   * the current top accepted chain block to the state of `target`, validating and accepting the chain blocks on the way
   * (chain qualification, see the class comment). Returns the highest UTXO-valid block reached on target's chain:
   * `target` itself when it qualifies.
   */
  private moveTo(target: string, journal: LedgerJournal): string {
    const top = () => this.acceptedChain[this.acceptedChain.length - 1] ?? GENESIS_HASH;
    if (this.disqualified.has(target)) return top();

    while (this.acceptedChain.length > 0 && !this.isChainAncestor(top(), target)) {
      const removed = this.acceptedChain.pop()!;
      const diff = this.chainDiffs.get(removed);
      if (diff) journal.undo(diff);
      this.acceptedIndex.delete(removed);
    }
    const split = top();
    const path: string[] = [];
    for (let h = target; h !== split && h !== GENESIS_HASH; h = this.gdStore.getSelectedParent(h) ?? GENESIS_HASH) path.push(h);
    path.reverse();

    let diffPoint = split;
    for (const current of path) {
      const sp = this.gdStore.getSelectedParent(current) ?? GENESIS_HASH;
      if (sp !== diffPoint) {
        this.disqualified.add(current);
        continue;
      }
      let diff = this.chainDiffs.get(current);
      if (!diff) {
        if (this.disqualified.has(current)) continue;
        const step = new LedgerJournal(journal.ledger, journal);
        const currentGd = this.gdStore.getData(current)!;
        diff = this.accept(currentGd, this.daaOf(current), step);
        // verify_expected_utxo_state: the header's accepted_id_merkle_root must be the recomputed seq commitment
        // (BadAcceptedIDMerkleRoot), then the coinbase, the selected parent order and the block's own transactions
        const seq = this.seqCommitFor(currentGd, this.daaOf(current), diff);
        const given = this.blocksByHash.get(current)?.header.acceptedIdMerkleRoot;
        if ((seq && given !== undefined && given !== seq.commit) || !this.verifyChainBlock(current, diff, journal.ledger)) {
          step.rollback();
          this.disqualified.add(current);
          continue;
        }
        this.chainDiffs.set(current, diff);
        if (seq) this.seqStates.set(current, seq);
        const b = this.blocksByHash.get(current);
        if (b) {
          this.blocksByHash.set(current, {
            ...b,
            ...(seq ? { header: { ...b.header, acceptedIdMerkleRoot: seq.commit } } : {}),
            acceptedTransactionIds: [...diff.acceptedTransactionIds]
          });
        }
      } else {
        journal.apply(diff);
      }
      this.acceptedIndex.set(current, this.acceptedChain.length);
      this.acceptedChain.push(current);
      diffPoint = current;
    }
    return diffPoint;
  }

  /**
   * utxo_validation.rs `verify_expected_utxo_state` (the parts the simulator's blocks carry): the coinbase is the expected
   * one, the first parent is the selected parent, and every own transaction is valid in UTXO context at the block's DAA
   * score against the state after its mergeset (the ledger now).
   */
  private verifyChainBlock(hash: string, acceptance: AcceptanceDiff, ledger: UtxoLedger): boolean {
    const block = this.blocksByHash.get(hash)!;
    const gd = this.gdStore.getData(hash)!;
    const coinbase = block.transactions[0];
    if (!coinbase) return false;
    let minerData: CoinbaseMinerData;
    try {
      minerData = deserializeCoinbasePayload(this.cbParams, String(coinbase.payload ?? "")).minerData;
    } catch {
      return false;
    }
    const expected = this.buildCoinbase(block.header.daaScore, minerData, gd, acceptance);
    if (transactionHash(expected.transaction) !== transactionHash(coinbase)) return false;
    if (block.header.parents[0] !== gd.selectedParent) return false;
    for (let i = 1; i < block.transactions.length; i++) {
      if (!this.validateInUtxoContext(block.transactions[i]!, ledger, block.header.daaScore, { seqPov: gd.selectedParent }).ok) return false;
    }
    return true;
  }

  /**
   * utxo_validation.rs `recompute_seq_commit` for a block with `gd` whose mergeset acceptance (on its selected parent's
   * UTXO state) is `acceptance`: the selected parent's commitment and active lanes, the mergeset context (the selected
   * parent's timestamp, the block's DAA score and blue score) and the inactivity shortcut, the commitment of
   * processor.rs `compute_inactivity_shortcut_block` (the highest chain block at blue score ≤ blue score − finality
   * depth − 1; the genesis on a shorter chain). Undefined when the selected parent's state is unknown to the simulator
   * (a block restored from a snapshot without its acceptance data).
   */
  private seqCommitFor(gd: GhostdagData, daaScore: bigint, acceptance: AcceptanceDiff): { commit: string; lanes: Map<string, LaneVersion> } | undefined {
    const parent = this.seqStates.get(gd.selectedParent);
    if (!parent || !acceptance.mergeset) return undefined;
    const shortcut = this.seqStates.get(this.blockAtDepth(gd, this.finalityDepth));
    if (!shortcut) return undefined;
    return computeSeqCommit({
      parentSeqCommit: parent.commit,
      parentLanes: parent.lanes,
      parentTimestampMs: this.blocksByHash.get(gd.selectedParent)?.header.timestampMs ?? SIMNET_GENESIS_TIMESTAMP_MS,
      daaScore,
      blueScore: gd.blueScore,
      finalityDepth: this.finalityDepth,
      inactivityShortcut: shortcut.commit,
      // the genesis merged by the first blocks is the node's simnet genesis (genesis.rs), not the DAG's zero name
      mergeset: acceptance.mergeset.map((m) => (m.hash === GENESIS_HASH && this.networkId === "simnet" ? { ...m, hash: SIMNET_GENESIS_HASH } : m))
    });
  }

  /**
   * model/services/seq_commit_accessor.rs `SeqCommitAccessor` from the point of view of `selectedParent` (the selected
   * parent of the block whose transactions are validated; the sink for the mempool and the template):
   * `is_chain_ancestor_from_pov` is reachability's inclusive is_chain_ancestor_of (undefined for an unknown block, the
   * node's pruned case), `seq_commitment_within_depth` the block's header commitment when its blue score + finality
   * depth > the selected parent's (seq_commit_within_threshold).
   */
  public seqCommitAccessor(selectedParent: string): SeqCommitAccessor {
    return {
      isChainAncestorFromPov: (blockHash) => {
        const h = blockHash.toLowerCase();
        return this.blocksByHash.has(h) ? this.isChainAncestor(h, selectedParent) : undefined;
      },
      seqCommitmentWithinDepth: (blockHash) => {
        const h = blockHash.toLowerCase();
        const block = this.blocksByHash.get(h);
        if (!block) return undefined;
        const spBlueScore = this.gdStore.getBlueScore(selectedParent) ?? 0;
        if (!seqCommitWithinThreshold(spBlueScore, Number(block.header.blueScore), this.finalityDepth)) return undefined;
        return block.header.acceptedIdMerkleRoot ?? this.seqStates.get(h)?.commit;
      }
    };
  }

  /** A block's sequencing commitment (its header's accepted_id_merkle_root), when the simulator knows it. */
  public getSeqCommit(hash: string): string | undefined {
    return this.blocksByHash.get(hash)?.header.acceptedIdMerkleRoot ?? this.seqStates.get(hash)?.commit;
  }

  /** The commitment the simulator computed itself for a block (never a submitted header's value). */
  public computedSeqCommit(hash: string): string | undefined {
    return this.seqStates.get(hash)?.commit;
  }

  /** The commitment a block template built on the current virtual carries (build_block_template: accepted_id_digests[0]). */
  public getVirtualSeqCommit(): string | undefined {
    const acceptance = this.virtualDiff;
    return acceptance ? this.seqCommitFor(this.virtualGd, this.virtualDaaScore, acceptance)?.commit : undefined;
  }

  /** The coinbase a block with `gd` and this acceptance must carry (coinbase.rs expected_coinbase_transaction). */
  private buildCoinbase(daaScore: bigint, minerData: CoinbaseMinerData, gd: GhostdagData, acceptance: AcceptanceDiff) {
    const rewards = new Map(acceptance.rewards ?? []);
    const cb = expectedCoinbaseTransaction(this.cbParams, daaScore, minerData, gd, rewards, mergesetNonDaa(gd, this.windowView));
    if (this.blockRewardSompi === undefined) return cb;
    // explicit subsidy override (see the constructor)
    const payload = String(cb.transaction.payload);
    const subsidyHex = Buffer.alloc(8);
    subsidyHex.writeBigUInt64LE(this.blockRewardSompi);
    const transaction = { ...cb.transaction, payload: payload.slice(0, 16) + subsidyHex.toString("hex") + payload.slice(32) };
    return { ...cb, transaction, transactionId: txIdOfCoinbase(transaction) };
  }

  /**
   * utxo_validation.rs `calculate_utxo_state`, one acceptance step on the ledger (which holds the selected parent's UTXO
   * state): see the class comment.
   */
  private accept(gd: GhostdagData, povDaaScore: bigint, step: LedgerJournal): AcceptanceDiff {
    const ledger = step.ledger;
    const accepted: string[] = [];
    const rewards: Array<readonly [string, BlockRewardData]> = [];
    const prefix = getNetworkPrefix(this.networkId);
    const sp = gd.selectedParent;

    const addOutputs = (txId: string, tx: KaspaRpcTransaction, isCoinbase: boolean, rewardedBlocks?: ReadonlyArray<string | undefined>) => {
      tx.outputs.forEach((out, index) => {
        const spk = out.scriptPublicKey.scriptPublicKey;
        const rewarded = rewardedBlocks?.[index];
        const address =
          (rewarded ? this.minerAddresses.get(rewarded) : undefined) ||
          (out as any).address ||
          extractAddressFromScriptPublicKey(spk, prefix) ||
          "";
        step.add({
          transactionId: txId,
          index,
          address,
          amountSompi: BigInt(out.amount),
          scriptPublicKey: spk,
          blockDaaScore: povDaaScore,
          isCoinbase,
          ...(!isCoinbase && out.scriptPublicKey.version ? { scriptPublicKeyVersion: Number(out.scriptPublicKey.version) } : {}),
          ...(!isCoinbase && (out as any).covenant ? { covenant: (out as any).covenant } : {})
        });
      });
    };

    // calculate_utxo_state's MergesetBlockAcceptanceData, as the sequencing commitment reads it
    const mergeset: MergedBlockSeqData[] = [];
    const entry = (tx: KaspaRpcTransaction, txId: string) => ({ txId, version: Number(tx.version ?? 0), subnetworkId: String(tx.subnetworkId || "00".repeat(20)) });

    // the selected parent's coinbase, first
    const spBlock = this.blocksByHash.get(sp);
    const spCoinbase = spBlock?.transactions[0];
    const spCoinbaseId = spBlock?.transactionIds?.[0];
    const spAccepted: MergedBlockSeqData["accepted"][number][] = [];
    if (spCoinbase && spCoinbaseId && isCoinbaseTx(spCoinbase)) {
      addOutputs(spCoinbaseId, spCoinbase, true, this.coinbaseRewardedBlocks(sp, spCoinbase));
      accepted.push(spCoinbaseId);
      spAccepted.push(entry(spCoinbase, spCoinbaseId));
    }

    const rest = sortBlocks(
      [...gd.mergesetBlues.slice(1), ...gd.mergesetReds].map((h) => ({ hash: h, blueWork: this.gdStore.getBlueWork(h) ?? 0n }))
    ).map((s) => s.hash);
    for (const merged of [sp, ...rest]) {
      const block = this.blocksByHash.get(merged);
      if (!block) continue;
      // every transaction against the state before this block's (validate_transactions_with_muhash_in_parallel)
      const valid: ValidatedTx[] = [];
      block.transactions.forEach((tx, i) => {
        const txId = block.transactionIds?.[i];
        if (i === 0 || !txId || isCoinbaseTx(tx)) return;
        const v = this.validateInUtxoContext(tx, ledger, povDaaScore, { skipScripts: merged === sp, seqPov: sp });
        if (v.ok) valid.push({ txId, tx, fee: v.fee, spent: v.spent });
      });
      let fees = 0n;
      const blockAccepted = merged === sp ? spAccepted : [];
      for (const v of valid) {
        if (!v.tx.inputs.every((i) => ledger.hasUtxo(i.previousOutpoint.transactionId, i.previousOutpoint.index))) continue;
        for (const i of v.tx.inputs) step.spend(i.previousOutpoint.transactionId, i.previousOutpoint.index);
        addOutputs(v.txId, v.tx, false);
        accepted.push(v.txId);
        blockAccepted.push(entry(v.tx, v.txId));
        fees += v.fee;
      }
      rewards.push([merged, this.rewardData(block, fees)]);
      mergeset.push({
        hash: merged,
        blueWork: this.gdStore.getBlueWork(merged) ?? 0n,
        coinbasePayload: String(block.transactions[0]?.payload ?? ""),
        accepted: blockAccepted
      });
    }
    const net = step.net();
    return { added: net.added, removed: net.removed, acceptedTransactionIds: accepted, rewards, mergeset };
  }

  /** BlockRewardData of a merged block: the subsidy and miner script of its coinbase payload, and its accepted fees. */
  private rewardData(block: SimulatorBlock, totalFees: bigint): BlockRewardData {
    try {
      const data = deserializeCoinbasePayload(this.cbParams, String(block.transactions[0]?.payload ?? ""));
      return { subsidy: data.subsidy, totalFees, scriptPublicKeyVersion: data.minerData.scriptPublicKeyVersion, scriptPublicKey: data.minerData.scriptPublicKey };
    } catch {
      // a block without a valid coinbase payload is refused by body validation (BadCoinbasePayload); none is stored
      return { subsidy: 0n, totalFees, scriptPublicKeyVersion: 0, scriptPublicKey: "" };
    }
  }

  /** For each output of a block's coinbase, the merged block it rewards (undefined: the red reward, to the block's miner). */
  private coinbaseRewardedBlocks(hash: string, coinbase: KaspaRpcTransaction): Array<string | undefined> {
    const gd = this.gdStore.getData(hash);
    if (!gd) return [];
    const nonDaa = mergesetNonDaa(gd, this.windowView);
    const out: Array<string | undefined> = [];
    const diff = this.chainDiffs.get(hash);
    const rewards = new Map(diff?.rewards ?? []);
    for (const blue of gd.mergesetBlues) {
      if (nonDaa.has(blue)) continue;
      const r = rewards.get(blue);
      if (!r || r.subsidy + r.totalFees > 0n) out.push(blue);
    }
    while (out.length < coinbase.outputs.length) out.push(hash);
    return out.slice(0, coinbase.outputs.length);
  }
}

/** A coinbase's id, computed locally: version 1 (the node's) via id_v1, version 0 (the genesis') via id_v0. */
function txIdOfCoinbase(tx: KaspaRpcTransaction): string {
  return Number(tx.version ?? 0) === 0 ? transactionIdV0(tx) : transactionIdV1(tx);
}

/**
 * Records ledger changes so a sequence of adds and spends can be reported (and undone) as a net diff: a UTXO created
 * and spent inside the journal appears in neither list. A child journal forwards its operations to its parent.
 */
class LedgerJournal {
  private readonly initial = new Map<string, SimulatorUtxo | undefined>();
  constructor(
    readonly ledger: UtxoLedger,
    private readonly parent?: LedgerJournal
  ) {}

  private touch(key: string, txId: string, index: number): void {
    if (!this.initial.has(key)) this.initial.set(key, this.ledger.getUtxo(txId, index));
  }

  add(utxo: SimulatorUtxo): void {
    this.touch(UtxoLedger.outpointKey(utxo.transactionId, utxo.index), utxo.transactionId, utxo.index);
    if (this.parent) this.parent.add(utxo);
    else this.ledger.addUtxo(utxo);
  }

  spend(txId: string, index: number): void {
    this.touch(UtxoLedger.outpointKey(txId, index), txId, index);
    if (this.parent) this.parent.spend(txId, index);
    else this.ledger.spendUtxo(txId, index);
  }

  apply(diff: AcceptanceDiff): void {
    for (const u of diff.removed) this.spend(u.transactionId, u.index);
    for (const u of diff.added) this.add(u);
  }

  undo(diff: AcceptanceDiff): void {
    for (const u of diff.added) this.spend(u.transactionId, u.index);
    for (const u of diff.removed) this.add(u);
  }

  /** Puts every UTXO this journal touched back as it was when first touched. */
  rollback(): void {
    for (const [key, before] of this.initial) {
      const [txId, idx] = splitKey(key);
      const after = this.ledger.getUtxo(txId, idx);
      if (before && after && sameUtxo(before, after)) continue;
      if (after) this.spend(txId, idx);
      if (before) this.add(before);
    }
    this.initial.clear();
  }

  net(): BlockUtxoDiff {
    const added: SimulatorUtxo[] = [];
    const removed: SimulatorUtxo[] = [];
    for (const [key, before] of this.initial) {
      const [txId, idx] = splitKey(key);
      const after = this.ledger.getUtxo(txId, idx);
      if (before && after && sameUtxo(before, after)) continue;
      if (before) removed.push(before);
      if (after) added.push(after);
    }
    return { added, removed };
  }
}

function splitKey(key: string): [string, number] {
  const i = key.lastIndexOf(":");
  return [key.slice(0, i), Number(key.slice(i + 1))];
}

function sameUtxo(a: SimulatorUtxo, b: SimulatorUtxo): boolean {
  return (
    a.amountSompi === b.amountSompi &&
    a.scriptPublicKey === b.scriptPublicKey &&
    a.blockDaaScore === b.blockDaaScore &&
    a.isCoinbase === b.isCoinbase &&
    a.address === b.address
  );
}
