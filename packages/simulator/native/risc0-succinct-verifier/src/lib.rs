//! rusty-kaspa v2.1.0's RISC Zero succinct receipt verification (OpZkPrecompile, tag 0x21) behind a minimal C ABI,
//! for @hardkas/simulator (src/script/r0-succinct.ts). No imports, no wasm-bindgen: the host copies the eight stack
//! items into module memory and reads back a status and, on failure, the Display text of upstream's `R0Error` (the
//! node reports it as `TxScriptError::ZkIntegrity(e.to_string())`).
//!
//! Input buffer: the eight items in pop_raw order (claim, control index, control digests, seal, journal, image id,
//! control id, hash function id), each as a u32 little-endian length followed by the bytes.

extern crate alloc;

pub mod zk_precompiles;

use std::cell::RefCell;

thread_local! {
    static MESSAGE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Splits the host's buffer into the eight items.
fn split_items(buf: &[u8]) -> Option<[&[u8]; 8]> {
    let mut items: [&[u8]; 8] = [&[]; 8];
    let mut rest = buf;
    for item in items.iter_mut() {
        if rest.len() < 4 {
            return None;
        }
        let len = u32::from_le_bytes(rest[..4].try_into().ok()?) as usize;
        rest = &rest[4..];
        if rest.len() < len {
            return None;
        }
        *item = &rest[..len];
        rest = &rest[len..];
    }
    rest.is_empty().then_some(items)
}

/// Verification on Rust values (tests and the C ABI).
pub fn verify(items: [&[u8]; 8]) -> Result<(), String> {
    zk_precompiles::risc0::verify_zk(items).map_err(|e| e.to_string())
}

/// Allocates `len` bytes in module memory for the host to write the input buffer into.
#[unsafe(no_mangle)]
pub extern "C" fn hk_alloc(len: u32) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len as usize);
    let ptr = v.as_mut_ptr();
    core::mem::forget(v);
    ptr
}

/// Frees a buffer from `hk_alloc`.
///
/// # Safety
/// `ptr` and `len` must come from one `hk_alloc` call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hk_free(ptr: *mut u8, len: u32) {
    drop(unsafe { Vec::from_raw_parts(ptr, 0, len as usize) });
}

/// Verifies the items in `ptr[..len]`: 0 = valid, 1 = rejected (the message holds the R0Error text), 2 = the buffer
/// is not eight length-prefixed items.
///
/// # Safety
/// `ptr[..len]` must be readable module memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hk_verify(ptr: *const u8, len: u32) -> u32 {
    let buf = unsafe { core::slice::from_raw_parts(ptr, len as usize) };
    let (status, message) = match split_items(buf) {
        None => (2, b"malformed input buffer".to_vec()),
        Some(items) => match verify(items) {
            Ok(()) => (0, Vec::new()),
            Err(text) => (1, text.into_bytes()),
        },
    };
    MESSAGE.with(|m| *m.borrow_mut() = message);
    status
}

/// The message of the last `hk_verify` call.
#[unsafe(no_mangle)]
pub extern "C" fn hk_message_ptr() -> *const u8 {
    MESSAGE.with(|m| m.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn hk_message_len() -> u32 {
    MESSAGE.with(|m| m.borrow().len() as u32)
}
