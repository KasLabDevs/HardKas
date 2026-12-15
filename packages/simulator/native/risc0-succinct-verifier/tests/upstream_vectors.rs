//! rusty-kaspa v2.1.0's own succinct receipt (crypto/txscript/src/zk_precompiles/tests/data, copied to
//! packages/simulator/test/fixtures/risc0-succinct) through this crate: the valid receipt verifies and a few
//! cases of upstream's verify_r0_succinct_direct_failure_matrix give upstream's texts.

use hardkas_risc0_succinct_verifier::verify;

fn load(name: &str) -> Vec<u8> {
    let dir = std::env::var("R0_FIXTURES")
        .unwrap_or_else(|_| format!("{}/../../test/fixtures/risc0-succinct", env!("CARGO_MANIFEST_DIR")));
    let path = format!("{dir}/succinct.{name}.hex");
    hex::decode(std::fs::read_to_string(path).unwrap().trim()).unwrap()
}

struct Fields {
    claim: Vec<u8>,
    control_index: Vec<u8>,
    control_digests: Vec<u8>,
    seal: Vec<u8>,
    journal: Vec<u8>,
    image_id: Vec<u8>,
    control_id: Vec<u8>,
    hashfn: Vec<u8>,
}

impl Fields {
    fn fixture() -> Self {
        Self {
            claim: load("claim"),
            control_index: load("control_index"),
            control_digests: load("control_digests"),
            seal: load("seal"),
            journal: load("journal"),
            image_id: load("image"),
            control_id: load("control_id"),
            hashfn: load("hashfn"),
        }
    }
    fn run(&self) -> Result<(), String> {
        verify([
            &self.claim,
            &self.control_index,
            &self.control_digests,
            &self.seal,
            &self.journal,
            &self.image_id,
            &self.control_id,
            &self.hashfn,
        ])
    }
}

#[test]
fn valid_receipt_verifies() {
    Fields::fixture().run().unwrap();
}

#[test]
fn failures_give_upstream_texts() {
    let mut f = Fields::fixture();
    f.claim[0] ^= 1;
    assert_eq!(f.run().unwrap_err(), "R0: journal digest mismatch detected");
    let mut f = Fields::fixture();
    f.image_id[0] ^= 1;
    assert_eq!(f.run().unwrap_err(), "Verification failed");
    let mut f = Fields::fixture();
    f.journal[0] ^= 1;
    assert_eq!(f.run().unwrap_err(), "Verification failed");
    let mut f = Fields::fixture();
    f.control_id[0] ^= 1;
    assert!(f.run().unwrap_err().starts_with("R0: control_id mismatch:"));
    let mut f = Fields::fixture();
    f.seal.clear();
    assert_eq!(f.run().unwrap_err(), "R0: invalid receipt format");
    let mut f = Fields::fixture();
    f.hashfn[0] = 0;
    assert_eq!(f.run().unwrap_err(), "Unsupported hash function: Blake2b");
    let mut f = Fields::fixture();
    f.control_digests.extend_from_slice(&[0; 32]);
    assert_eq!(f.run().unwrap_err(), "Control inclusion proof length 9 exceeds maximum 8");
}
