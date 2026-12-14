// The coinbase transaction as rusty-kaspa v2.1.0 builds and checks it (consensus/src/processes/coinbase.rs
// CoinbaseManager: calc_block_subsidy, serialize/deserialize_coinbase_payload, expected_coinbase_transaction), with the
// per-network parameters of consensus/core/src/config/params.rs and the genesis coinbases of genesis.rs. Checked against
// coinbases recorded from a real simnet node (test/dag-parity-node-fixture.test.ts).

import { COINBASE_SUBNETWORK_ID, transactionIdV0, transactionIdV1 } from "../crypto/tx-hashing.js";
import type { GhostdagData } from "../ghostdag/ghostdag-types.js";
import type { KaspaRpcTransaction, NetworkId } from "../types.js";

/** constants.rs TX_VERSION_TOCCATA: the version of every coinbase the node builds after Toccata. */
const COINBASE_TX_VERSION = 1;

/** coinbase.rs: a month is 365.25 / 12 days. */
const SECONDS_PER_MONTH = 2_629_800n;

/**
 * coinbase.rs SUBSIDY_BY_MONTH_TABLE: the reward per second (= per block at 1 BPS) of each month of the deflationary
 * phase, in sompi.
 */
// prettier-ignore
const SUBSIDY_BY_MONTH_TABLE: ReadonlyArray<bigint> = [
  44000000000, 41530469757, 39199543598, 36999442271, 34922823143, 32962755691, 31112698372, 29366476791, 27718263097, 26162556530, 24694165062, 23308188075, 22000000000, 20765234878, 19599771799, 18499721135, 17461411571, 16481377845, 15556349186, 14683238395, 13859131548, 13081278265, 12347082531, 11654094037, 11000000000,
  10382617439, 9799885899, 9249860567, 8730705785, 8240688922, 7778174593, 7341619197, 6929565774, 6540639132, 6173541265, 5827047018, 5500000000, 5191308719, 4899942949, 4624930283, 4365352892, 4120344461, 3889087296, 3670809598, 3464782887, 3270319566, 3086770632, 2913523509, 2750000000, 2595654359,
  2449971474, 2312465141, 2182676446, 2060172230, 1944543648, 1835404799, 1732391443, 1635159783, 1543385316, 1456761754, 1375000000, 1297827179, 1224985737, 1156232570, 1091338223, 1030086115, 972271824, 917702399, 866195721, 817579891, 771692658, 728380877, 687500000, 648913589, 612492868,
  578116285, 545669111, 515043057, 486135912, 458851199, 433097860, 408789945, 385846329, 364190438, 343750000, 324456794, 306246434, 289058142, 272834555, 257521528, 243067956, 229425599, 216548930, 204394972, 192923164, 182095219, 171875000, 162228397, 153123217, 144529071,
  136417277, 128760764, 121533978, 114712799, 108274465, 102197486, 96461582, 91047609, 85937500, 81114198, 76561608, 72264535, 68208638, 64380382, 60766989, 57356399, 54137232, 51098743, 48230791, 45523804, 42968750, 40557099, 38280804, 36132267, 34104319,
  32190191, 30383494, 28678199, 27068616, 25549371, 24115395, 22761902, 21484375, 20278549, 19140402, 18066133, 17052159, 16095095, 15191747, 14339099, 13534308, 12774685, 12057697, 11380951, 10742187, 10139274, 9570201, 9033066, 8526079, 8047547,
  7595873, 7169549, 6767154, 6387342, 6028848, 5690475, 5371093, 5069637, 4785100, 4516533, 4263039, 4023773, 3797936, 3584774, 3383577, 3193671, 3014424, 2845237, 2685546, 2534818, 2392550, 2258266, 2131519, 2011886, 1898968,
  1792387, 1691788, 1596835, 1507212, 1422618, 1342773, 1267409, 1196275, 1129133, 1065759, 1005943, 949484, 896193, 845894, 798417, 753606, 711309, 671386, 633704, 598137, 564566, 532879, 502971, 474742, 448096,
  422947, 399208, 376803, 355654, 335693, 316852, 299068, 282283, 266439, 251485, 237371, 224048, 211473, 199604, 188401, 177827, 167846, 158426, 149534, 141141, 133219, 125742, 118685, 112024, 105736,
  99802, 94200, 88913, 83923, 79213, 74767, 70570, 66609, 62871, 59342, 56012, 52868, 49901, 47100, 44456, 41961, 39606, 37383, 35285, 33304, 31435, 29671, 28006, 26434, 24950,
  23550, 22228, 20980, 19803, 18691, 17642, 16652, 15717, 14835, 14003, 13217, 12475, 11775, 11114, 10490, 9901, 9345, 8821, 8326, 7858, 7417, 7001, 6608, 6237, 5887,
  5557, 5245, 4950, 4672, 4410, 4163, 3929, 3708, 3500, 3304, 3118, 2943, 2778, 2622, 2475, 2336, 2205, 2081, 1964, 1854, 1750, 1652, 1559, 1471, 1389,
  1311, 1237, 1168, 1102, 1040, 982, 927, 875, 826, 779, 735, 694, 655, 618, 584, 551, 520, 491, 463, 437, 413, 389, 367, 347, 327,
  309, 292, 275, 260, 245, 231, 218, 206, 194, 183, 173, 163, 154, 146, 137, 130, 122, 115, 109, 103, 97, 91, 86, 81, 77,
  73, 68, 65, 61, 57, 54, 51, 48, 45, 43, 40, 38, 36, 34, 32, 30, 28, 27, 25, 24, 22, 21, 20, 19, 18,
  17, 16, 15, 14, 13, 12, 12, 11, 10, 10, 9, 9, 8, 8, 7, 7, 6, 6, 6, 5, 5, 5, 4, 4, 4,
  4, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  0
].map(BigInt);

/** The coinbase parameters of one network (params.rs TESTNET/SIMNET/DEVNET_PARAMS). */
export interface CoinbaseParams {
  readonly deflationaryPhaseDaaScore: bigint;
  readonly preDeflationaryPhaseBaseSubsidy: bigint;
  /** bps_history(): blocks per second before and after Crescendo, and the Crescendo activation DAA score. */
  readonly bpsBefore: bigint;
  readonly bpsAfter: bigint;
  readonly crescendoActivationDaaScore: bigint;
  /** coinbase_payload_script_public_key_max_len / max_coinbase_payload_len. */
  readonly scriptPublicKeyMaxLen: number;
  readonly maxPayloadLen: number;
  /** genesis.rs: the extra data of the genesis coinbase payload ("kaspa-<network>"). */
  readonly genesisExtraData: string;
}

/** bps.rs TenBps: pre_deflationary_phase_base_subsidy = 50e9 / 10; deflationary_phase_daa_score = 10 × (15 778 800 − 259 200). */
const TEN_BPS_PRE_DEFLATIONARY_SUBSIDY = 5_000_000_000n;
const TEN_BPS_DEFLATIONARY_PHASE_DAA_SCORE = 10n * (15_778_800n - 259_200n);

export function coinbaseParams(networkId: NetworkId): CoinbaseParams {
  const common = { scriptPublicKeyMaxLen: 150, maxPayloadLen: 204 };
  switch (networkId) {
    case "mainnet":
      // the simulator never runs as mainnet (SIM-16, KaspaSimulatorNode)
      throw coinbaseError("SIMULATOR_MAINNET_REFUSED", "the simulator does not run as mainnet");
    case "testnet-10":
    case "testnet-11":
      return {
        ...common,
        deflationaryPhaseDaaScore: 15_778_800n - 259_200n,
        preDeflationaryPhaseBaseSubsidy: 50_000_000_000n,
        bpsBefore: 1n,
        bpsAfter: 10n,
        crescendoActivationDaaScore: 88_657_000n,
        genesisExtraData: "kaspa-testnet"
      };
    case "devnet":
      return {
        ...common,
        deflationaryPhaseDaaScore: 0n,
        preDeflationaryPhaseBaseSubsidy: TEN_BPS_PRE_DEFLATIONARY_SUBSIDY,
        bpsBefore: 10n,
        bpsAfter: 10n,
        crescendoActivationDaaScore: 0n,
        genesisExtraData: "kaspa-devnet"
      };
    case "simnet":
    default:
      return {
        ...common,
        deflationaryPhaseDaaScore: TEN_BPS_DEFLATIONARY_PHASE_DAA_SCORE,
        preDeflationaryPhaseBaseSubsidy: TEN_BPS_PRE_DEFLATIONARY_SUBSIDY,
        bpsBefore: 10n,
        bpsAfter: 10n,
        crescendoActivationDaaScore: 0n,
        genesisExtraData: "kaspa-simnet"
      };
  }
}

const divCeil = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** coinbase.rs calc_block_subsidy (with subsidy_month and the BPS-adjusted tables, rounded up). */
export function calcBlockSubsidy(params: CoinbaseParams, daaScore: bigint): bigint {
  if (daaScore < params.deflationaryPhaseDaaScore) return params.preDeflationaryPhaseBaseSubsidy;
  const crescendo = params.crescendoActivationDaaScore;
  const active = daaScore >= crescendo;
  let seconds: bigint;
  if (crescendo < params.deflationaryPhaseDaaScore) seconds = (daaScore - params.deflationaryPhaseDaaScore) / params.bpsAfter;
  else if (daaScore < crescendo) seconds = (daaScore - params.deflationaryPhaseDaaScore) / params.bpsBefore;
  else seconds = (crescendo - params.deflationaryPhaseDaaScore) / params.bpsBefore + (daaScore - crescendo) / params.bpsAfter;
  const month = Number(seconds / SECONDS_PER_MONTH);
  const index = Math.min(month, SUBSIDY_BY_MONTH_TABLE.length - 1);
  return divCeil(SUBSIDY_BY_MONTH_TABLE[index]!, active ? params.bpsAfter : params.bpsBefore);
}

/** The miner data of a coinbase payload (coinbase.rs MinerData): the script it pays to and free extra data. */
export interface CoinbaseMinerData {
  readonly scriptPublicKeyVersion: number;
  /** Bare script hex. */
  readonly scriptPublicKey: string;
  /** Hex. */
  readonly extraData: string;
}

export interface CoinbaseData {
  readonly blueScore: bigint;
  readonly subsidy: bigint;
  readonly minerData: CoinbaseMinerData;
}

function u64le(n: bigint): string {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, n), true);
  return Buffer.from(b).toString("hex");
}

function coinbaseError(code: string, message: string): Error {
  const err = new Error(`${code}: ${message}`);
  (err as any).code = code;
  return err;
}

/** coinbase.rs serialize_coinbase_payload: blue score u64 ‖ subsidy u64 ‖ spk version u16 ‖ spk length u8 ‖ spk ‖ extra data. */
export function serializeCoinbasePayload(params: CoinbaseParams, data: CoinbaseData): string {
  const script = data.minerData.scriptPublicKey.toLowerCase();
  const len = script.length / 2;
  if (len > params.scriptPublicKeyMaxLen) {
    throw coinbaseError("COINBASE_PAYLOAD_SCRIPT_PUBLIC_KEY_LEN_ABOVE_MAX", `script public key length ${len} is above the max ${params.scriptPublicKeyMaxLen}`);
  }
  const version = Buffer.alloc(2);
  version.writeUInt16LE(data.minerData.scriptPublicKeyVersion);
  return u64le(data.blueScore) + u64le(data.subsidy) + version.toString("hex") + len.toString(16).padStart(2, "0") + script + data.minerData.extraData.toLowerCase();
}

/** coinbase.rs deserialize_coinbase_payload (the node's length checks included). */
export function deserializeCoinbasePayload(params: CoinbaseParams, payloadHex: string): CoinbaseData {
  const p = Buffer.from(payloadHex, "hex");
  const minLen = 8 + 8 + 2 + 1;
  if (p.length < minLen) throw coinbaseError("COINBASE_PAYLOAD_LEN_BELOW_MIN", `payload length ${p.length} is below ${minLen}`);
  if (p.length > params.maxPayloadLen) throw coinbaseError("COINBASE_PAYLOAD_LEN_ABOVE_MAX", `payload length ${p.length} is above ${params.maxPayloadLen}`);
  const blueScore = p.readBigUInt64LE(0);
  const subsidy = p.readBigUInt64LE(8);
  const scriptPublicKeyVersion = p.readUInt16LE(16);
  const len = p.readUInt8(18);
  if (len > params.scriptPublicKeyMaxLen) {
    throw coinbaseError("COINBASE_PAYLOAD_SCRIPT_PUBLIC_KEY_LEN_ABOVE_MAX", `script public key length ${len} is above the max ${params.scriptPublicKeyMaxLen}`);
  }
  if (p.length - minLen < len) throw coinbaseError("COINBASE_PAYLOAD_CANT_CONTAIN_SCRIPT_PUBLIC_KEY", `payload length ${p.length} cannot hold a ${len}-byte script`);
  return {
    blueScore,
    subsidy,
    minerData: {
      scriptPublicKeyVersion,
      scriptPublicKey: p.subarray(minLen, minLen + len).toString("hex"),
      extraData: p.subarray(minLen + len).toString("hex")
    }
  };
}

/** One merged block's reward (coinbase.rs BlockRewardData): its subsidy, the fees of its accepted transactions, its miner's script. */
export interface BlockRewardData {
  readonly subsidy: bigint;
  readonly totalFees: bigint;
  readonly scriptPublicKeyVersion: number;
  readonly scriptPublicKey: string;
}

/** A coinbase output, with the merged block it rewards (undefined for the red reward, paid to the merging miner). */
export interface CoinbaseOutputOrigin {
  readonly rewardedBlock?: string;
}

/**
 * coinbase.rs expected_coinbase_transaction: one output per mergeset blue outside the non-DAA set whose subsidy + fees is
 * positive, paying its own miner's script; then one output to the current miner with every red's reward (fees only for a
 * non-DAA red); the payload carries the current block's blue score, its subsidy (calc_block_subsidy of its DAA score) and
 * the current miner data. Version 1, coinbase subnetwork, lock time 0, gas 0, no inputs.
 */
export function expectedCoinbaseTransaction(
  params: CoinbaseParams,
  daaScore: bigint,
  minerData: CoinbaseMinerData,
  gd: GhostdagData,
  mergesetRewards: ReadonlyMap<string, BlockRewardData>,
  mergesetNonDaa: ReadonlySet<string>
): { transaction: KaspaRpcTransaction; transactionId: string; origins: CoinbaseOutputOrigin[] } {
  const outputs: Array<{ amount: bigint; scriptPublicKey: { version: number; scriptPublicKey: string } }> = [];
  const origins: CoinbaseOutputOrigin[] = [];
  for (const blue of gd.mergesetBlues) {
    if (mergesetNonDaa.has(blue)) continue;
    const r = mergesetRewards.get(blue);
    if (!r) throw coinbaseError("COINBASE_MISSING_REWARD_DATA", `no reward data for merged blue ${blue}`);
    if (r.subsidy + r.totalFees > 0n) {
      outputs.push({ amount: r.subsidy + r.totalFees, scriptPublicKey: { version: r.scriptPublicKeyVersion, scriptPublicKey: r.scriptPublicKey } });
      origins.push({ rewardedBlock: blue });
    }
  }
  let redReward = 0n;
  for (const red of gd.mergesetReds) {
    const r = mergesetRewards.get(red);
    if (!r) throw coinbaseError("COINBASE_MISSING_REWARD_DATA", `no reward data for merged red ${red}`);
    redReward += mergesetNonDaa.has(red) ? r.totalFees : r.subsidy + r.totalFees;
  }
  if (redReward > 0n) {
    outputs.push({ amount: redReward, scriptPublicKey: { version: minerData.scriptPublicKeyVersion, scriptPublicKey: minerData.scriptPublicKey } });
    origins.push({});
  }
  const payload = serializeCoinbasePayload(params, { blueScore: BigInt(gd.blueScore), subsidy: calcBlockSubsidy(params, daaScore), minerData });
  const transaction: KaspaRpcTransaction = {
    version: COINBASE_TX_VERSION,
    inputs: [],
    outputs,
    lockTime: 0n,
    subnetworkId: COINBASE_SUBNETWORK_ID,
    gas: 0n,
    payload,
    mass: 0n
  };
  return { transaction, transactionId: transactionIdV1(transaction), origins };
}

/**
 * genesis.rs: the genesis block's only transaction, a version 0 coinbase with no outputs whose payload is blue score 0,
 * subsidy 1e8, script OP_FALSE and the network's name. It is accepted (with no outputs) by the first chain block.
 */
export function genesisCoinbaseTransaction(params: CoinbaseParams): { transaction: KaspaRpcTransaction; transactionId: string } {
  const payload = u64le(0n) + u64le(100_000_000n) + "0000" + "01" + "00" + Buffer.from(params.genesisExtraData, "ascii").toString("hex");
  const transaction: KaspaRpcTransaction = {
    version: 0,
    inputs: [],
    outputs: [],
    lockTime: 0n,
    subnetworkId: COINBASE_SUBNETWORK_ID,
    gas: 0n,
    payload
  };
  return { transaction, transactionId: transactionIdV0(transaction) };
}
