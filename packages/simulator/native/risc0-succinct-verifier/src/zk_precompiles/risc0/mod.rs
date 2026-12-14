// rusty-kaspa v2.1.0 crypto/txscript/src/zk_precompiles/risc0/mod.rs, with the data stack taken out: the parsers
// (parse_digest, parse_seal, parse_hashfn, parse_merkle_index, parse_digest_list), POSEIDON2_CONTROL_MERKLE_DEPTH,
// control_merkle_depth_for and the body of R0SuccinctPrecompile::verify_zk are upstream's, line for line; only
// `let [claim, ...] = dstack.pop_raw()?;` became the `items` argument (the simulator pops the eight items with the
// node's stack discipline before calling in) and the unused meter argument is gone.
use crate::zk_precompiles::risc0::{
    merkle::MerkleProof,
    rcpt::{HashFnId, SuccinctReceipt},
    receipt_claim::compute_assert_claim,
};
use risc0_zkp::core::digest::DIGEST_BYTES;
pub use risc0_zkp::core::digest::Digest;
mod error;
pub mod merkle;
pub mod rcpt;
pub mod receipt_claim;

pub use error::R0Error;

// Matches risc0-zkvm's ALLOWED_CODE_MERKLE_DEPTH for the Poseidon2 control root.
const POSEIDON2_CONTROL_MERKLE_DEPTH: usize = 8;

/// Returns the control Merkle tree depth for the supported RISC0 hash function.
fn control_merkle_depth_for(hashfn: HashFnId) -> usize {
    match hashfn {
        HashFnId::Poseidon2 => POSEIDON2_CONTROL_MERKLE_DEPTH,
        HashFnId::Blake2b | HashFnId::Sha256 => unreachable!("unsupported hashfn was checked above"),
    }
}

fn parse_digest(bytes: impl AsRef<[u8]>) -> Result<Digest, R0Error> {
    let bytes = bytes.as_ref();
    Digest::try_from(bytes).map_err(|_| R0Error::InvalidDigestLength(bytes.len()))
}

fn parse_seal(bytes: impl AsRef<[u8]>) -> Result<Vec<u32>, R0Error> {
    let bytes = bytes.as_ref();
    let (chunks, remaining) = bytes.as_chunks::<4>();
    if !remaining.is_empty() {
        // we require no remainder
        Err(R0Error::InvalidSealLength(bytes.len()))
    } else {
        Ok(chunks.iter().copied().map(u32::from_le_bytes).collect())
    }
}

fn parse_hashfn(bytes: impl AsRef<[u8]>) -> Result<HashFnId, R0Error> {
    let bytes = bytes.as_ref();
    if bytes.len() != 1 {
        return Err(R0Error::InvalidHashFnEncoding(bytes.len()));
    }

    HashFnId::try_from(bytes[0])
}

fn parse_merkle_index(bytes: impl AsRef<[u8]>) -> Result<u32, R0Error> {
    let bytes = bytes.as_ref();
    if bytes.len() != 4 {
        return Err(R0Error::InvalidMerkleIndexLength(bytes.len()));
    }

    Ok(u32::from_le_bytes(bytes.try_into().expect("index is 4 bytes")))
}

fn parse_digest_list(bytes: impl AsRef<[u8]>) -> Result<Vec<Digest>, R0Error> {
    let bytes = bytes.as_ref();
    let (chunks, remaining) = bytes.as_chunks::<DIGEST_BYTES>();
    if !remaining.is_empty() {
        // we require no remainder
        Err(R0Error::InvalidDigestListLength(bytes.len()))
    } else {
        Ok(chunks.iter().copied().map(Digest::from).collect())
    }
}

/// R0SuccinctPrecompile::verify_zk after `dstack.pop_raw::<8>()`: `items` are the eight stack items in pop_raw order
/// (deepest first): claim, control index, control inclusion proof digests, seal, journal, image id, control id, hash
/// function id.
pub fn verify_zk(items: [&[u8]; 8]) -> Result<(), R0Error> {
    let [claim, control_index, control_digests, seal, journal, image_id, control_id, hashfn] = items;

    let control_id = parse_digest(control_id)?;
    let seal = parse_seal(seal)?;
    let claim = parse_digest(claim)?;
    let hashfn = parse_hashfn(hashfn)?;

    // For now we only support the poseidon2 hashfn.
    // See usage of poseidon2's ALLOWED_CONTROL_ROOT within verify_integrity::check_code
    if hashfn != HashFnId::Poseidon2 {
        return Err(R0Error::UnsupportedHashFn(hashfn));
    }

    let control_index = parse_merkle_index(control_index)?;
    let control_digests = parse_digest_list(control_digests)?;

    let max_control_proof_len = control_merkle_depth_for(hashfn);
    if control_digests.len() > max_control_proof_len {
        return Err(R0Error::ControlInclusionProofTooLong { actual: control_digests.len(), max: max_control_proof_len });
    }

    let control_inclusion_proof = MerkleProof { index: control_index, digests: control_digests };
    let rcpt = SuccinctReceipt::new(seal, control_id, claim, hashfn, control_inclusion_proof);

    // Convert image_id and journal to Digest, i.e. a hash
    let image_id: Digest = parse_digest(image_id)?;
    let journal: Digest = parse_digest(journal)?;

    // We ensure that the proof itself is valid. This checks the internal consistency of the proof.
    // Due to the binding below, we are assured that the proof corresponds to the claimed image id and journal.
    rcpt.verify_integrity()?;

    // Verify that the claim that comes from the SuccinctReceipt matches the computed claim
    // and then verify the integrity of the receipt. (See upstream mod.rs for the full rationale.)
    compute_assert_claim(rcpt.claim(), image_id, journal)?;

    Ok(())
}
