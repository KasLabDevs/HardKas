// Block header hash and hash merkle root as rusty-kaspa v2.1.0 computes them (consensus/core/src/hashing/header.rs,
// consensus/core/src/merkle.rs, crypto/merkle/src/lib.rs). Checked on blocks recorded from a real simnet node: from the
// node's own header fields they give the node's block hash, and from the node's transactions its hash merkle root (1306 /
// 1306 blocks of the recorded DAG; test/dag-acceptance-node-fixture.test.ts keeps a sample). Simulator blocks do not use
// it: their accepted id merkle root, UTXO commitment (MuHash), parents by level (PoW levels) and nonce are not computed.

import { KaspaHasher, bytesToHex } from "../crypto/kaspa-sighash.js";
import { transactionHash } from "../crypto/tx-hashing.js";
import type { KaspaRpcTransaction } from "../types.js";

const ZERO_HASH = "00".repeat(32);

function hex(s: string): Uint8Array {
  const clean = s.replace(/^0x/, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

/** The header fields header.rs hashes, as the node's RPC reports them (hashes as hex). */
export interface ConsensusHeaderFields {
  readonly version: number;
  /** Parents per level, expanded (level 0 = the direct parents). */
  readonly parentsByLevel: ReadonlyArray<ReadonlyArray<string>>;
  readonly hashMerkleRoot: string;
  readonly acceptedIdMerkleRoot: string;
  readonly utxoCommitment: string;
  readonly timestamp: bigint;
  readonly bits: number;
  readonly nonce: bigint;
  readonly daaScore: bigint;
  readonly blueScore: bigint;
  readonly blueWork: bigint;
  readonly pruningPoint: string;
}

/** hashing/mod.rs write_blue_work: big-endian bytes without leading zeros, length-prefixed. */
function blueWorkBytes(work: bigint): Uint8Array {
  if (work === 0n) return new Uint8Array(0);
  let h = work.toString(16);
  if (h.length % 2) h = "0" + h;
  return hex(h);
}

/** header.rs `hash`: blake2b keyed "BlockHash" over the header fields. */
export function blockHeaderHash(header: ConsensusHeaderFields): string {
  const h = new KaspaHasher("BlockHash");
  h.u16(header.version).u64(BigInt(header.parentsByLevel.length));
  for (const level of header.parentsByLevel) {
    h.u64(BigInt(level.length));
    for (const p of level) h.bytes(hex(p));
  }
  h.bytes(hex(header.hashMerkleRoot))
    .bytes(hex(header.acceptedIdMerkleRoot))
    .bytes(hex(header.utxoCommitment))
    .u64(header.timestamp)
    .u32(header.bits)
    .u64(header.nonce)
    .u64(header.daaScore)
    .u64(header.blueScore)
    .varBytes(blueWorkBytes(header.blueWork))
    .bytes(hex(header.pruningPoint));
  return bytesToHex(h.digest());
}

/** crypto/merkle calc_merkle_root with MerkleBranchHash: a lone leaf is the root; a missing right sibling is ZERO_HASH. */
export function merkleRoot(leaves: ReadonlyArray<string>): string {
  if (leaves.length === 0) return ZERO_HASH;
  if (leaves.length === 1) return leaves[0]!;
  let nextPot = 1;
  while (nextPot < leaves.length) nextPot *= 2;
  const merkles: Array<string | undefined> = new Array(2 * nextPot - 1).fill(undefined);
  leaves.forEach((l, i) => (merkles[i] = l));
  let offset = nextPot;
  for (let i = 0; i < merkles.length - 1; i += 2) {
    const left = merkles[i];
    merkles[offset] =
      left === undefined
        ? undefined
        : bytesToHex(new KaspaHasher("MerkleBranchHash").bytes(hex(left)).bytes(hex(merkles[i + 1] ?? ZERO_HASH)).digest());
    offset++;
  }
  return merkles[merkles.length - 1]!;
}

/** merkle.rs calc_hash_merkle_root: the merkle root of the transactions' hashes (coinbase first). */
export function hashMerkleRoot(transactions: ReadonlyArray<KaspaRpcTransaction>): string {
  return merkleRoot(transactions.map((tx) => transactionHash(tx)));
}
