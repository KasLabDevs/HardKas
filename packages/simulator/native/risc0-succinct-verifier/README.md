# risc0-succinct-verifier

rusty-kaspa v2.1.0's RISC Zero succinct receipt verification (`OpZkPrecompile`, tag `0x21`), compiled to a
WebAssembly module for `@hardkas/simulator` (`src/script/r0-succinct.ts`). The simulator charges the tag's cost, pops
the eight stack items with the node's stack discipline and hands them to this module; the verdict and the error text
are upstream's.

- `src/zk_precompiles/risc0/{rcpt,merkle,receipt_claim,error}.rs`: copies of rusty-kaspa v2.1.0
  `crypto/txscript/src/zk_precompiles/risc0/` (tag v2.1.0, commit `01b532e8b553`), unchanged. Their git blob ids are
  checked by `test/r0-succinct-provenance.test.ts`.
- `src/zk_precompiles/risc0/mod.rs`: upstream's `mod.rs` without the data stack (the parsers and the body of
  `R0SuccinctPrecompile::verify_zk`, line for line).
- `shim/kaspa-txscript-errors`: stands in for the node's crate, whose only use here is the `TxScriptError` name in
  `error.rs` (stack errors are raised by the simulator).
- `src/lib.rs`: a C ABI with no imports (`hk_alloc`, `hk_free`, `hk_verify`, `hk_message_ptr`, `hk_message_len`).
- Dependencies: risc0-zkp 3.0.4, risc0-circuit-recursion 4.0.4 (default features off), risc0-core 3.0.1,
  risc0-binfmt 3.0.4, as rusty-kaspa v2.1.0's workspace pins them; `Cargo.lock` started from rusty-kaspa v2.1.0's own
  lockfile, so every transitive version is the node's.
- `tests/upstream_vectors.rs`: rusty-kaspa's own receipt (`test/fixtures/risc0-succinct`) verifies, and failure cases
  of upstream's `verify_r0_succinct_direct_failure_matrix` give upstream's texts.

## Build

```
node packages/simulator/native/risc0-succinct-verifier/scripts/build.mjs
```

Needs Docker; nothing is installed on the host. Inside `rust:1.91.0-slim` it runs the crate's tests, builds
`wasm32-unknown-unknown` with `--locked`, and writes `packages/simulator/wasm/risc0-succinct-verifier.wasm` and its
provenance (sha256, size, toolchain). The repository's source tree is mounted read-only. Docker volumes
`hardkas-r0-verifier-cargo` and `hardkas-r0-verifier-target` cache the registry and the build.

The build is not claimed to be reproducible: the image is named by tag (not by digest), the crates come from the
network and no second build has been compared with the shipped module. What is checked
(`test/r0-succinct-provenance.test.ts`): the module's hash is the one in its provenance file, and it has no imports,
so it cannot reach the host.

## Licences

rusty-kaspa is ISC; the files carrying RISC Zero's header are Apache-2.0 OR MIT; the risc0 crates are Apache-2.0.
The notice shipped with the module, `packages/simulator/wasm/THIRD_PARTY_LICENSES.md`, holds the full texts and
copyright lines. It is written by `scripts/licenses.mjs` from the crates' published packages in the local cargo
registry and a rusty-kaspa v2.1.0 checkout (no network):

```
node packages/simulator/native/risc0-succinct-verifier/scripts/licenses.mjs <cargo registry src dir> <rusty-kaspa checkout> packages/simulator/wasm/THIRD_PARTY_LICENSES.md
```

Its crate list is kept by hand: update it when `Cargo.lock` changes. `ruint`'s published package carries no licence
file; the notice gives the `LICENSE` file of its repository at tag v1.17.2 (https://github.com/recmo/uint), kept in
`licenses/ruint-1.17.2.LICENSE`. A new `ruint` version needs that file fetched again.
