import { UtxoLedger } from "./ledger/utxo-ledger.js";
import { Mempool, DEFAULT_MIN_FEE_RATE } from "./mempool/mempool.js";
import { DagChain, type SubmittedBlock } from "./dag/dag-chain.js";
import { SimulatorRpcClient } from "./rpc/simulator-rpc.js";
import { SnapshotManager } from "./snapshots.js";
import {
  createDefaultDevAccounts,
  signInputForAccount,
  type DevAccountName,
  getNetworkPrefix
} from "./crypto/accounts.js";
import { decodeKaspaAddress } from "./crypto/bech32.js";
import { KaspaHasher, bytesToHex } from "./crypto/kaspa-sighash.js";
import { measureTransactionMass, minimumRelayFee } from "./mass.js";
import { CONSENSUS_COINBASE_MATURITY } from "./params.js";
import type { DevAccount, NetworkId, SimulatorConfig, KaspaRpcTransaction, SimulatorBlock } from "./types.js";

export const SOMPI_PER_KAS = 100_000_000n;

function simulatorError(code: string, message: string): Error {
  const err = new Error(`${code}: ${message}`);
  (err as any).code = code;
  return err;
}

/**
 * SIM-15: the script public key a Kaspa address pays to (rusty-kaspa `pay_to_address_script`): version 0 (Schnorr,
 * 32 bytes) → `20 <pk> ac`, version 1 (ECDSA, 33 bytes) → `21 <pk> ab`, version 8 (script hash, 32 bytes) → `aa 20 <h> 87`.
 * Any other address, or one of another network, is refused; it used to become a P2PK of its payload or a burn script.
 */
export function scriptPublicKeyForAddress(address: string, networkId: NetworkId): string {
  const dec = decodeKaspaAddress(address);
  if (!dec) throw simulatorError("SIMULATOR_ADDRESS_INVALID", `'${address}' is not a Kaspa address`);
  const prefix = getNetworkPrefix(networkId);
  if (dec.prefix !== prefix) {
    throw simulatorError("SIMULATOR_ADDRESS_NETWORK_MISMATCH", `'${address}' is a ${dec.prefix} address; this simulator runs ${networkId} (${prefix})`);
  }
  const payload = bytesToHex(dec.payload);
  if (dec.version === 0 && dec.payload.length === 32) return `20${payload}ac`;
  if (dec.version === 1 && dec.payload.length === 33) return `21${payload}ab`;
  if (dec.version === 8 && dec.payload.length === 32) return `aa20${payload}87`;
  throw simulatorError("SIMULATOR_ADDRESS_UNSUPPORTED", `'${address}' (version ${dec.version}, ${dec.payload.length} bytes) has no standard script`);
}

export class KaspaSimulatorNode {
  public readonly accounts: Record<DevAccountName, DevAccount>;
  public readonly ledger: UtxoLedger;
  public readonly mempool: Mempool;
  public readonly dag: DagChain;
  public get dagChain(): DagChain {
    return this.dag;
  }
  public readonly rpc: SimulatorRpcClient;
  public readonly snapshots: SnapshotManager;
  public baseSnapshotId?: string;
  public readonly networkId: NetworkId;

  constructor(config?: SimulatorConfig) {
    this.networkId = config?.networkId ?? "simnet";
    // SIM-16: the dev accounts' keys derive from a public seed, so a mainnet simulator would print `kaspa:` addresses
    // anyone can spend from. The simulator runs simnet, devnet or a testnet only.
    if (this.networkId === "mainnet") {
      throw simulatorError(
        "SIMULATOR_MAINNET_REFUSED",
        "the simulator does not run as mainnet: its dev accounts derive from a public seed (use simnet, devnet or testnet-10)"
      );
    }
    this.accounts = createDefaultDevAccounts(this.networkId);

    // The node's coinbase maturity (1000 DAA scores at 10 BPS) unless a test sets its own.
    const coinbaseMaturity = config?.coinbaseMaturity ?? CONSENSUS_COINBASE_MATURITY;
    this.ledger = new UtxoLedger(coinbaseMaturity);

    const feeRate = config?.defaultFeeRate ?? DEFAULT_MIN_FEE_RATE;
    // `unsafeRpc` as kaspad's --unsaferpc: only then does submitTransaction's allowOrphan reach the orphan pool
    this.mempool = new Mempool(feeRate, { unsafeRpc: config?.unsafeRpc ?? false });

    this.dag = new DagChain({
      ...(config?.k !== undefined ? { k: config.k } : {}),
      networkId: this.networkId,
      // the genesis DAA score (0, as a real simnet's); the virtual's DAA score derives from the DAG from there
      ...(config?.initialDaaScore !== undefined ? { initialDaaScore: config.initialDaaScore } : {}),
      ...(config?.clock ? { now: config.clock } : {}),
      // the node's subsidy (calc_block_subsidy) unless the config overrides it explicitly
      ...(config?.defaultBlockRewardSompi !== undefined ? { blockRewardSompi: config.defaultBlockRewardSompi } : {}),
      ...(config?.mergeDepth !== undefined ? { mergeDepth: config.mergeDepth } : {}),
      ...(config?.finalityDepth !== undefined ? { finalityDepth: config.finalityDepth } : {}),
      ...(config?.difficultyWindowSize !== undefined ? { difficultyWindowSize: config.difficultyWindowSize } : {}),
      ...(config?.minDifficultyWindowSize !== undefined ? { minDifficultyWindowSize: config.minDifficultyWindowSize } : {}),
      ...(config?.difficultySampleRate !== undefined ? { difficultySampleRate: config.difficultySampleRate } : {})
    });

    const automine = config?.automine ?? true;
    this.rpc = new SimulatorRpcClient(
      this.ledger,
      this.mempool,
      this.dag,
      this.accounts.miner,
      this.networkId,
      automine
    );

    this.snapshots = new SnapshotManager(this.ledger, this.mempool, this.dag);
    this.baseSnapshotId = this.snapshots.snapshot();
    if (config?.bootstrapDevAccounts) {
      this.bootstrapDevAccounts();
    }
  }

  public getDevAccounts(): DevAccount[] {
    return Object.values(this.accounts);
  }

  private faucetCounter = 0;

  /**
   * Instantly funds an address or dev account with Sompi.
   */
  public fund(addressOrDevAccount: string | DevAccount, amountSompi: bigint): string {
    const targetAddress = typeof addressOrDevAccount === "string" ? addressOrDevAccount : addressOrDevAccount.address;

    if (typeof amountSompi !== "bigint" || amountSompi <= 0n) {
      throw simulatorError("SIMULATOR_FUND_AMOUNT_INVALID", `fund amount must be a positive bigint of sompi, got ${String(amountSompi)}`);
    }
    // SIM-15: the script the address really pays to (P2PK Schnorr, P2PK ECDSA or P2SH), or a refusal
    const targetSpk =
      typeof addressOrDevAccount !== "string"
        ? addressOrDevAccount.scriptPublicKey
        : scriptPublicKeyForAddress(targetAddress, this.networkId);

    const daa = this.dag.getVirtualDaaScore();
    this.faucetCounter += 1;
    const h = new KaspaHasher("TransactionID");
    h.u64(BigInt(this.faucetCounter)).u64(daa).u64(amountSompi);
    const faucetTxId = bytesToHex(h.digest());

    this.ledger.addUtxo({
      transactionId: faucetTxId,
      index: 0,
      address: targetAddress,
      amountSompi,
      scriptPublicKey: targetSpk,
      blockDaaScore: daa,
      isCoinbase: false
    });

    return faucetTxId;
  }

  /**
   * Pre-funds standard dev accounts (Alice, Bob, Carol, Dave, Erin) with 1000 KAS each.
   */
  public bootstrapDevAccounts(amountKas: bigint = 1000n): void {
    const amountSompi = amountKas * SOMPI_PER_KAS;
    this.fund(this.accounts.alice, amountSompi);
    this.fund(this.accounts.bob, amountSompi);
    this.fund(this.accounts.carol, amountSompi);
    this.fund(this.accounts.dave, amountSompi);
    this.fund(this.accounts.erin, amountSompi);
    this.baseSnapshotId = this.snapshots.snapshot();
  }

  private minerTimer: NodeJS.Timeout | null = null;

  /**
   * Mines a given number of blocks manually.
   */
  public mine(count: number = 1, minerAddress?: string, minerSpk?: string, explicitParents?: string[]): SimulatorBlock[] {
    const addr = minerAddress ?? this.accounts.miner.address;
    const spk = minerSpk ?? this.accounts.miner.scriptPublicKey;
    const blocks: SimulatorBlock[] = [];

    for (let i = 0; i < count; i++) {
      const b = this.dag.mineBlock(addr, spk, this.mempool, this.ledger, explicitParents);
      blocks.push(b);
      this.rpc.notifyBlockMined(b);
    }
    return blocks;
  }

  /**
   * Adds a block whose transactions the caller chooses (a miner's own block: the node's submitBlock), validated as the
   * node validates a submitted block (DagChain.submitBlock). Its coinbase is built for the miner (the dev miner by
   * default) unless the transactions start with one. Transactions invalid in UTXO context are kept in the block, not
   * accepted, and disqualify it from the chain, as on the node.
   */
  public submitBlock(params: {
    transactions: ReadonlyArray<KaspaRpcTransaction>;
    parents?: ReadonlyArray<string>;
    minerAddress?: string;
    minerScriptPublicKey?: string;
  }): SimulatorBlock {
    const block: SubmittedBlock = {
      parents: params.parents ?? this.dag.getVirtualParents(),
      transactions: params.transactions,
      minerAddress: params.minerAddress ?? this.accounts.miner.address,
      minerScriptPublicKey: params.minerScriptPublicKey ?? this.accounts.miner.scriptPublicKey
    };
    const b = this.dag.submitBlock(block, this.ledger);
    // mining/src/mempool/handle_new_block_transactions.rs
    this.mempool.handleNewBlockTransactions(b.transactions, b.header.daaScore, {
      ledger: this.ledger,
      virtualDaaScore: this.dag.getVirtualDaaScore(),
      pastMedianTimeMs: this.dag.getPastMedianTimeMs(),
      seqCommit: this.dag.seqCommitAccessor(this.dag.getSink())
    });
    this.rpc.notifyBlockMined(b);
    return b;
  }

  public startMiner(intervalMs: number = 25): void {
    if (this.minerTimer) return;
    this.minerTimer = setInterval(() => {
      try {
        this.mine(1);
      } catch {
        // ignore
      }
    }, intervalMs);
  }

  public stopMiner(): void {
    if (this.minerTimer) {
      clearInterval(this.minerTimer);
      this.minerTimer = null;
    }
  }

  public isMinerRunning(): boolean {
    return this.minerTimer !== null;
  }

  public close(): void {
    this.stopMiner();
    this.rpc.close();
  }

  public snapshot(): string {
    return this.snapshots.snapshot();
  }

  public revert(snapshotId: string): boolean {
    return this.snapshots.revert(snapshotId);
  }

  /**
   * Test convenience: makes the simulator behave as a node that knows only past(target) ∪ {target} (see
   * DagChain.reorganizeToTip); the sink is still chosen by the node's rule over the known blocks, and the ledger becomes
   * that virtual's UTXO set. Transactions of blocks off that past are reverted; transactions of blocks the target merges
   * stay accepted (a double spend keeps the node's winner), and UTXOs funded outside the DAG (`fund`) are kept. The
   * mempool is cleared. `_baseSnapshotId` is no longer needed (the DAG undoes its own diffs) and is ignored.
   */
  public reorganizeToTip(targetTipHash: string, _baseSnapshotId?: string): boolean {
    if (!this.dag.getBlock(targetTipHash)) return false;
    this.mempool.clear();
    const done = this.dag.reorganizeToTip(targetTipHash, this.ledger);
    // that node never saw the transactions of the blocks it does not know: they can be submitted again
    const hidden = new Set(this.dag.captureAcceptanceState().hidden ?? []);
    const known = new Set<string>();
    for (const b of this.dag.getAllBlocks()) {
      if (!hidden.has(b.header.hash)) for (const id of (b.transactionIds ?? []).slice(1)) known.add(id.toLowerCase());
    }
    this.mempool.retainAcceptedTransactions((id) => known.has(id));
    return done;
  }

  public setAutomine(enabled: boolean): void {
    this.rpc.setAutomine(enabled);
  }

  /**
   * Helper to build, sign, and submit a payment from a DevAccount.
   */
  public async transfer(params: {
    from: DevAccount;
    to: string | DevAccount;
    amountSompi: bigint;
    feeSompi?: bigint;
  }): Promise<{ transactionId: string; feeSompi: bigint }> {
    // SIM-15: the destination's real script (an unknown address used to receive a burn script)
    const toSpk = typeof params.to === "string" ? scriptPublicKeyForAddress(params.to, this.networkId) : params.to.scriptPublicKey;

    // SIM-08: by default the node's minimum relay fee for this very transaction (it was a fixed 40 000 sompi, below the
    // 100 sompi/gram floor of rusty-kaspad 2.1.0), measured on a candidate with a P2PK signature per input.
    const utxos = this.ledger.getUtxosByAddress(params.from.address, this.dag.getVirtualDaaScore());
    const SIG_SCRIPT_PLACEHOLDER = "41" + "00".repeat(65);
    const feeFor = (inputs: typeof utxos, withChange: boolean): bigint => {
      const candidate: KaspaRpcTransaction = {
        version: 0,
        inputs: inputs.map((u) => ({ previousOutpoint: { transactionId: u.transactionId, index: u.index }, signatureScript: SIG_SCRIPT_PLACEHOLDER, sequence: 0n, sigOpCount: 1 })),
        outputs: [
          { amount: params.amountSompi, scriptPublicKey: { version: 0, scriptPublicKey: toSpk } },
          ...(withChange ? [{ amount: 1n, scriptPublicKey: { version: 0, scriptPublicKey: params.from.scriptPublicKey } }] : [])
        ],
        lockTime: 0n,
        subnetworkId: "00".repeat(20),
        gas: 0n,
        payload: ""
      };
      return minimumRelayFee(measureTransactionMass(candidate, inputs).feeMass, this.mempool.getMinimumFeeRate());
    };

    let selectedSompi = 0n;
    const selectedUtxos: typeof utxos = [];
    let fee = params.feeSompi ?? 0n;
    for (const u of utxos) {
      selectedUtxos.push(u);
      selectedSompi += u.amountSompi;
      if (params.feeSompi === undefined) fee = feeFor(selectedUtxos, true);
      if (selectedSompi >= params.amountSompi + fee) break;
    }

    const needed = params.amountSompi + fee;
    if (selectedSompi < needed) {
      throw new Error(`Insufficient funds: ${params.from.name} has ${selectedSompi} sompi, needed ${needed} sompi`);
    }

    const change = selectedSompi - needed;

    const outputs: Array<{ amount: bigint; scriptPublicKey: { version: number; scriptPublicKey: string } }> = [
      {
        amount: params.amountSompi,
        scriptPublicKey: { version: 0, scriptPublicKey: toSpk }
      }
    ];

    if (change > 0n) {
      outputs.push({
        amount: change,
        scriptPublicKey: { version: 0, scriptPublicKey: params.from.scriptPublicKey }
      });
    }

    const unsignedTx: KaspaRpcTransaction = {
      version: 0,
      inputs: selectedUtxos.map((u) => ({
        previousOutpoint: { transactionId: u.transactionId, index: u.index },
        signatureScript: "",
        sequence: 0n,
        sigOpCount: 1
      })),
      outputs,
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: ""
    };

    // Sign each input
    const sighashTx = {
      version: 0,
      inputs: selectedUtxos.map((u) => ({
        transactionId: u.transactionId,
        index: u.index,
        sequence: 0n,
        sigOpCount: 1
      })),
      outputs: outputs.map((o) => ({
        value: o.amount,
        scriptPublicKey: { version: 0, script: o.scriptPublicKey.scriptPublicKey.replace(/^0000/, "") }
      })),
      lockTime: 0n,
      subnetworkId: "00".repeat(20),
      gas: 0n,
      payload: ""
    };

    const signedInputs = selectedUtxos.map((u, idx) => {
      const sigScript = signInputForAccount(params.from, sighashTx, idx, {
        amount: u.amountSompi,
        scriptPublicKey: { version: 0, script: u.scriptPublicKey.replace(/^0000/, "") }
      });
      return {
        previousOutpoint: { transactionId: u.transactionId, index: u.index },
        signatureScript: sigScript,
        sequence: 0n,
        sigOpCount: 1
      };
    });

    const signedTx: KaspaRpcTransaction = {
      ...unsignedTx,
      inputs: signedInputs
    };

    const res = await this.rpc.submitTransaction(signedTx);
    return { transactionId: res.transactionId, feeSompi: fee };
  }
}

/**
 * Creates and initializes a new Kaspa simulator instance.
 */
export function createKaspaSimulator(config?: SimulatorConfig): KaspaSimulatorNode {
  return new KaspaSimulatorNode(config);
}
