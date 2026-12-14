// KIP-21 sequencing commitment (the header's `accepted_id_merkle_root`) as rusty-kaspa v2.1.0 computes it:
// consensus/seq-commit/src/hashing.rs (hashes), crypto/hashes/src/hashers.rs (BLAKE3 keyed with the domain name),
// crypto/merkle/src/lib.rs (calc_merkle_root_with_hasher), crypto/smt/src/tree.rs (256-bit sparse Merkle tree with
// collapsed single-leaf subtrees) and consensus/src/pipeline/virtual_processor/utxo_validation.rs (recompute_seq_commit:
// lanes, expiry over the finality depth, inactivity shortcut, miner payloads, mergeset context).
//
//   SeqCommit(B) = H_seq(SeqCommit(selected parent), H_seq(activity_root, H_seq(context_hash, payload_root)))
//   activity_root = H_activity_root(inactivity_shortcut, SMT root over the lanes active at B)

import { blake3 } from "@noble/hashes/blake3.js";

export type Bytes = Uint8Array;
export const ZERO_HASH_HEX = "00".repeat(32);

export function hexToBytes(hex: string): Bytes {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  return out;
}
export function bytesToHex(b: Bytes): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

/** blake3_hasher!: BLAKE3 keyed with the domain name, zero-padded to 32 bytes. */
function keyedBlake3(domain: string): (...parts: Bytes[]) => Bytes {
  const key = new Uint8Array(32);
  key.set(new TextEncoder().encode(domain));
  return (...parts: Bytes[]) => {
    const h = blake3.create({ key });
    for (const p of parts) h.update(p);
    return h.digest();
  };
}

const H = {
  merkleBranch: keyedBlake3("SeqCommitmentMerkleBranchHash"),
  payloadDigest: keyedBlake3("PayloadDigest"),
  laneKey: keyedBlake3("SeqCommitLaneKey"),
  laneTip: keyedBlake3("SeqCommitLaneTip"),
  activityLeaf: keyedBlake3("SeqCommitActivityLeaf"),
  mergesetContext: keyedBlake3("SeqCommitMergesetContext"),
  minerPayloadLeaf: keyedBlake3("SeqCommitMinerPayloadLeaf"),
  activityRoot: keyedBlake3("SeqCommitActivityRoot"),
  activeLeaf: keyedBlake3("SeqCommitActiveLeaf"),
  activeNode: keyedBlake3("SeqCommitActiveNode"),
  activeCollapsedNode: keyedBlake3("SeqCommitActiveCollapsedNode")
};

const le = (value: bigint, bytes: number): Bytes => {
  const out = new Uint8Array(bytes);
  let v = value;
  for (let i = 0; i < bytes; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

/** kaspa_merkle calc_merkle_root_with_hasher with H_seq: zero hash for none, the leaf for one, odd nodes paired with zero. */
export function seqMerkleRoot(leaves: ReadonlyArray<Bytes>): Bytes {
  if (leaves.length === 0) return new Uint8Array(32);
  if (leaves.length === 1) return leaves[0]!;
  let level: Array<Bytes | undefined> = [...leaves];
  let size = 1;
  while (size < leaves.length) size *= 2;
  while (level.length < size) level.push(undefined);
  while (level.length > 1) {
    const next: Array<Bytes | undefined> = [];
    for (let i = 0; i < level.length; i += 2) {
      const l = level[i];
      next.push(l === undefined ? undefined : H.merkleBranch(l, level[i + 1] ?? new Uint8Array(32)));
    }
    level = next;
  }
  return level[0]!;
}

/** hashing.rs lane_key: H_lane_key(lane_id), the lane id being the 20-byte subnetwork id. */
export const laneKey = (laneId: Bytes): Bytes => H.laneKey(laneId);
/** hashing.rs activity_leaf: H_activity_leaf(tx_id || le_u16(version) || le_u32(merge_idx)). */
export const activityLeaf = (txId: Bytes, version: number, mergeIdx: number): Bytes =>
  H.activityLeaf(txId, le(BigInt(version), 2), le(BigInt(mergeIdx), 4));
/** hashing.rs lane_tip_next: H_lane_tip(parent_ref || lane_key || activity_digest || context_hash). */
export const laneTipNext = (parentRef: Bytes, lk: Bytes, activityDigest: Bytes, contextHash: Bytes): Bytes =>
  H.laneTip(parentRef, lk, activityDigest, contextHash);
/** hashing.rs mergeset_context_hash: le_u64(timestamp) || le_u64(daa_score) || le_u64(blue_score). */
export const mergesetContextHash = (timestampMs: bigint, daaScore: bigint, blueScore: bigint): Bytes =>
  H.mergesetContext(le(timestampMs, 8), le(daaScore, 8), le(blueScore, 8));
export const activityRootHash = (inactivityShortcut: Bytes, lanesRoot: Bytes): Bytes => H.activityRoot(inactivityShortcut, lanesRoot);
export const minerPayloadHash = (payload: Bytes): Bytes => H.payloadDigest(payload);
/** hashing.rs miner_payload_leaf: block_hash || le_u64(len) || blue work big-endian without leading zeros || H(payload). */
export function minerPayloadLeaf(blockHash: Bytes, blueWork: bigint, payload: Bytes): Bytes {
  const hex = blueWork === 0n ? "" : blueWork.toString(16);
  const stripped = hexToBytes(hex.length % 2 ? `0${hex}` : hex);
  return H.minerPayloadLeaf(blockHash, le(BigInt(stripped.length), 8), stripped, minerPayloadHash(payload));
}
/** hashing.rs smt_leaf_hash: H_active_leaf(lane_tip || le_u64(blue_score)). */
export const smtLeafHash = (laneTip: Bytes, blueScore: bigint): Bytes => H.activeLeaf(laneTip, le(blueScore, 8));
export const payloadAndContextDigest = (contextHash: Bytes, payloadRoot: Bytes): Bytes => H.merkleBranch(contextHash, payloadRoot);
export const seqStateRoot = (activityRoot: Bytes, payloadAndCtxDigest: Bytes): Bytes => H.merkleBranch(activityRoot, payloadAndCtxDigest);
export const seqCommit = (parentSeqCommit: Bytes, stateRoot: Bytes): Bytes => H.merkleBranch(parentSeqCommit, stateRoot);

/** smt/src/lib.rs EMPTY_HASHES: [0] = zero, [i] = H_node(empty[i−1], empty[i−1]); [256] is the empty tree's root. */
const EMPTY_HASHES: Bytes[] = (() => {
  const out: Bytes[] = [new Uint8Array(32)];
  for (let i = 1; i <= 256; i++) out.push(H.activeNode(out[i - 1]!, out[i - 1]!));
  return out;
})();
export const EMPTY_LANES_ROOT_HEX = bytesToHex(EMPTY_HASHES[256]!);

const bitAt = (key: Bytes, d: number) => (key[d >> 3]! & (0x80 >> (d & 7))) !== 0;

type SmtNode = { kind: "empty" } | { kind: "collapsed"; key: Bytes; leaf: Bytes } | { kind: "internal"; hash: Bytes };

/**
 * tree.rs compute_root_update over a whole leaf set: a one-leaf subtree is collapsed (H_collapsed(key, leaf)) and
 * promoted past empty siblings; an empty child hashes as EMPTY_HASHES[255 − depth].
 */
export function smtRoot(leaves: ReadonlyArray<{ key: Bytes; leaf: Bytes }>): Bytes {
  const nodeHash = (n: SmtNode, parentDepth: number): Bytes =>
    n.kind === "empty" ? EMPTY_HASHES[255 - parentDepth]! : n.kind === "collapsed" ? H.activeCollapsedNode(n.key, n.leaf) : n.hash;
  const sub = (items: ReadonlyArray<{ key: Bytes; leaf: Bytes }>, depth: number): SmtNode => {
    if (items.length === 0) return { kind: "empty" };
    if (items.length === 1) return { kind: "collapsed", key: items[0]!.key, leaf: items[0]!.leaf };
    const left = sub(items.filter((x) => !bitAt(x.key, depth)), depth + 1);
    const right = sub(items.filter((x) => bitAt(x.key, depth)), depth + 1);
    if (left.kind === "empty" && right.kind === "empty") return left;
    if (left.kind === "collapsed" && right.kind === "empty") return left;
    if (left.kind === "empty" && right.kind === "collapsed") return right;
    return { kind: "internal", hash: H.activeNode(nodeHash(left, depth), nodeHash(right, depth)) };
  };
  const root = sub(leaves.filter((x) => x.leaf.some((b) => b !== 0)), 0);
  return root.kind === "empty" ? EMPTY_HASHES[256]! : root.kind === "collapsed" ? H.activeCollapsedNode(root.key, root.leaf) : root.hash;
}

/** A lane's latest version: its tip and the blue score of the chain block that wrote it. */
export interface LaneVersion {
  readonly tip: string;
  readonly blueScore: number;
}

/** What a block's commitment reads about one merged block (mergeset order, the selected parent first). */
export interface MergedBlockSeqData {
  readonly hash: string;
  readonly blueWork: bigint;
  /** The merged block's coinbase payload (hex). */
  readonly coinbasePayload: string;
  /** The accepted transactions in acceptance order (the selected parent's coinbase first). */
  readonly accepted: ReadonlyArray<{ readonly txId: string; readonly version: number; readonly subnetworkId: string }>;
}

export interface SeqCommitInputs {
  readonly parentSeqCommit: string;
  /** The lanes active from the selected parent's point of view. */
  readonly parentLanes: ReadonlyMap<string, LaneVersion>;
  readonly parentTimestampMs: number;
  readonly daaScore: bigint;
  readonly blueScore: number;
  /** blockrate.finality_depth: a lane untouched for more than this many blue scores is inactive. */
  readonly finalityDepth: number;
  /** The seq commitment of the inactivity shortcut block (zero for the genesis itself). */
  readonly inactivityShortcut: string;
  readonly mergeset: ReadonlyArray<MergedBlockSeqData>;
}

/** recompute_seq_commit / build_seq_commit for one block: its commitment and the lanes active from its point of view. */
export function computeSeqCommit(i: SeqCommitInputs): { commit: string; lanes: Map<string, LaneVersion> } {
  const contextHash = mergesetContextHash(BigInt(i.parentTimestampMs), i.daaScore, BigInt(i.blueScore));
  // collect_mergeset_seq_data
  const activities = new Map<string, Bytes[]>();
  const payloadLeaves: Bytes[] = [];
  let mergeIdx = 0;
  for (const m of i.mergeset) {
    payloadLeaves.push(minerPayloadLeaf(hexToBytes(m.hash), m.blueWork, hexToBytes(m.coinbasePayload)));
    for (const a of m.accepted) {
      const lane = a.subnetworkId.toLowerCase();
      if (!activities.has(lane)) activities.set(lane, []);
      activities.get(lane)!.push(activityLeaf(hexToBytes(a.txId), a.version, mergeIdx));
      mergeIdx += 1;
    }
  }
  // lanes still active from this block's point of view: [blue score − F, parent]
  const activeMin = i.blueScore - i.finalityDepth;
  const lanes = new Map<string, LaneVersion>();
  for (const [k, v] of i.parentLanes) if (v.blueScore >= activeMin) lanes.set(k, v);
  // resolve_lane_updates: a lane without an active version (new or expired) anchors on the parent's commitment
  for (const [laneId, leaves] of activities) {
    const lk = laneKey(hexToBytes(laneId));
    const lkHex = bytesToHex(lk);
    const existing = lanes.get(lkHex);
    const parentRef = hexToBytes(existing ? existing.tip : i.parentSeqCommit);
    const tip = laneTipNext(parentRef, lk, seqMerkleRoot(leaves), contextHash);
    lanes.set(lkHex, { tip: bytesToHex(tip), blueScore: i.blueScore });
  }
  const lanesRoot = smtRoot([...lanes].map(([k, v]) => ({ key: hexToBytes(k), leaf: smtLeafHash(hexToBytes(v.tip), BigInt(v.blueScore)) })));
  const pd = payloadAndContextDigest(contextHash, seqMerkleRoot(payloadLeaves));
  const activityRoot = activityRootHash(hexToBytes(i.inactivityShortcut), lanesRoot);
  const commit = seqCommit(hexToBytes(i.parentSeqCommit), seqStateRoot(activityRoot, pd));
  return { commit: bytesToHex(commit), lanes };
}

/** seq_commit_accessor.rs seq_commit_within_threshold: low + threshold > high. */
export function seqCommitWithinThreshold(highBlueScore: number, lowBlueScore: number, threshold: number): boolean {
  return lowBlueScore + threshold > highBlueScore;
}
