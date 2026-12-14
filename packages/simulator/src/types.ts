export type NetworkId = "mainnet" | "testnet-10" | "testnet-11" | "simnet" | "devnet";

export interface SimulatorConfig {
  readonly networkId?: NetworkId;
  readonly k?: number;
  readonly automine?: boolean;
  readonly defaultFeeRate?: bigint;
  readonly coinbaseMaturity?: bigint;
  /** DAA score of the genesis, i.e. the virtual's before any block (default 0, as a real simnet's genesis). */
  readonly initialDaaScore?: bigint;
  /** Clock for block timestamps in ms (default Date.now); a fixed clock makes past median times reproducible. */
  readonly clock?: () => number;
  readonly defaultBlockRewardSompi?: bigint;
  readonly bootstrapDevAccounts?: boolean;
  /** As kaspad's `--unsaferpc`: submitTransaction's `allowOrphan` is honoured only then (default false, as the node). */
  readonly unsafeRpc?: boolean;
  /** Merge depth bound in blue score (default 36 000, as kaspad's blockrate.merge_depth at 10 BPS). */
  readonly mergeDepth?: number;
  /** Finality depth in blue score (default 432 000, blockrate.finality_depth). */
  readonly finalityDepth?: number;
  /** Sampled difficulty window size (default 661, kaspad's difficulty_window_size). */
  readonly difficultyWindowSize?: number;
  /** Fewest window blocks for a difficulty adjustment (default 150, min_difficulty_window_size). */
  readonly minDifficultyWindowSize?: number;
  /** Difficulty window sample rate (default 40, blockrate.difficulty_sample_rate). */
  readonly difficultySampleRate?: number;
}

export interface DevAccount {
  readonly name: string;
  readonly address: string;
  readonly publicKey: string; // 32-byte x-only Schnorr public key hex (64 chars)
  readonly privateKey: string; // 32-byte private key hex (64 chars)
  readonly scriptPublicKey: string; // "20" + pubkey + "ac"
}

export interface SimulatorUtxo {
  readonly transactionId: string;
  readonly index: number;
  readonly address: string;
  readonly amountSompi: bigint;
  readonly scriptPublicKey: string;
  readonly blockDaaScore: bigint;
  readonly isCoinbase: boolean;
  readonly covenant?: { readonly authorizingInput: number; readonly covenantId: string } | undefined;
  /**
   * The covenant id the UTXO carries (UtxoEntry.covenant_id), filled by UtxoLedger.addUtxo from `covenant` when absent.
   * The authorizing input of the output that created it is not a property of the UTXO.
   */
  readonly covenantId?: string | undefined;
  /** The script public key version (`scriptPublicKey` is then the bare script). Treated as 0 when absent. */
  readonly scriptPublicKeyVersion?: number | undefined;
}

export interface Outpoint {
  readonly transactionId: string;
  readonly index: number;
}

export interface ScriptPublicKey {
  readonly version: number;
  readonly scriptPublicKey: string;
}

export interface TransactionInput {
  readonly previousOutpoint: Outpoint;
  readonly signatureScript: string;
  readonly sequence: bigint | number;
  readonly sigOpCount?: number;
  /** v1 compute budget (ComputeCommit::ComputeBudget); the input may consume budget * 10 000 + 9 999 script units. */
  readonly computeBudget?: number;
}

export interface TransactionOutput {
  readonly amount: bigint | number | string;
  readonly scriptPublicKey: ScriptPublicKey;
  readonly covenant?: {
    readonly authorizingInput: number;
    readonly covenantId: string;
  };
}

export interface KaspaRpcTransaction {
  readonly id?: string;
  readonly version: number;
  readonly inputs: ReadonlyArray<TransactionInput>;
  readonly outputs: ReadonlyArray<TransactionOutput>;
  readonly lockTime: bigint | number | string;
  readonly subnetworkId: string;
  readonly gas: bigint | number | string;
  readonly payload: string;
  readonly mass?: bigint | number | string;
}

export interface MempoolTransaction {
  readonly transactionId: string;
  readonly transaction: KaspaRpcTransaction;
  readonly mass: bigint;
  readonly feeSompi: bigint;
  readonly feeRate: number; // sompi per mass unit
  readonly addedAtDaaScore: bigint;
  readonly spentOutpoints: ReadonlyArray<string>; // "txId:index"
}

export interface BlockHeader {
  readonly hash: string;
  readonly version: number;
  readonly parents: ReadonlyArray<string>;
  readonly selectedParent: string;
  readonly blueScore: bigint;
  readonly blueWork: bigint;
  readonly daaScore: bigint;
  readonly timestampMs: number;
  readonly bits: number;
  readonly nonce: number;
  /**
   * KIP-21 sequencing commitment (the header's accepted_id_merkle_root): set for every block the simulator mines and
   * for every chain block; absent on a submitted block that never was on the chain and did not carry one.
   */
  readonly acceptedIdMerkleRoot?: string;
}

export interface SimulatorBlock {
  readonly header: BlockHeader;
  readonly transactions: ReadonlyArray<KaspaRpcTransaction>;
  /** Ids of the transactions this block contains, in the order of `transactions` (coinbase first). */
  readonly transactionIds?: ReadonlyArray<string>;
  /** Ids this block accepts: the transactions of the blocks it merges (never its own; see DagChain). */
  readonly acceptedTransactionIds: ReadonlyArray<string>;
}

export interface BlockDagInfo {
  readonly networkId: NetworkId;
  readonly blockCount: bigint;
  readonly headerCount: bigint;
  readonly tipHashes: ReadonlyArray<string>;
  readonly difficulty: number;
  readonly pastMedianTime: bigint;
  readonly virtualParentHashes: ReadonlyArray<string>;
  readonly pruningPointHash: string;
  readonly virtualDaaScore: bigint;
  readonly sink: string;
}

export interface SimulatorSnapshot {
  readonly id: string;
  readonly daaScore: bigint;
  readonly blueScore: bigint;
  readonly utxos: ReadonlyArray<SimulatorUtxo>;
  readonly mempool: ReadonlyArray<MempoolTransaction>;
  readonly blocks: ReadonlyArray<SimulatorBlock>;
  readonly tipHashes: ReadonlyArray<string>;
  readonly timestampMs: number;
  /** The DAG's acceptance bookkeeping at snapshot time (dag-chain.ts DagAcceptanceState), restored with the ledger. */
  readonly acceptance?: unknown;
}
