#!/usr/bin/env node
/*
 * Container build of the RISC Zero succinct verifier WebAssembly module, inside the official Rust image (nothing is
 * installed on the host). Not claimed to be reproducible: the image is named by tag, not by digest, the crates are
 * fetched from the network, and no second build has been compared with the shipped module. It runs the crate's tests (rusty-kaspa v2.1.0's own receipt) natively in the container, then
 * builds wasm32-unknown-unknown with --locked and copies the module to packages/simulator/wasm/, writing its
 * provenance (sha256, size, toolchain, image) next to it. Needs Docker. Usage: node scripts/build.mjs
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const IMAGE = "rust:1.91.0-slim";
const crate = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = resolve(crate, "..", "..");
const out = join(pkg, "wasm");
const name = "risc0-succinct-verifier.wasm";

const script = [
  "set -eu",
  "rustup target add wasm32-unknown-unknown >/dev/null",
  "cargo test --release --locked",
  "cargo build --release --locked --target wasm32-unknown-unknown",
  `cp target/wasm32-unknown-unknown/release/hardkas_risc0_succinct_verifier.wasm /out/${name}`,
  "rustc --version > /out/.toolchain"
].join(" && ");

mkdirSync(out, { recursive: true });
execFileSync(
  "docker",
  [
    "run", "--rm",
    "-v", `${pkg}:/pkg:ro`,
    "-v", `${out}:/out`,
    "-v", "hardkas-r0-verifier-cargo:/usr/local/cargo/registry",
    "-v", "hardkas-r0-verifier-target:/work/target",
    "-w", "/work",
    IMAGE,
    "bash", "-c",
    // The crate is copied out of the read-only mount so the build never writes into the repository.
    `mkdir -p /work && cp -r /pkg/native/risc0-succinct-verifier/. /work/ && export R0_FIXTURES=/pkg/test/fixtures/risc0-succinct && ${script}`
  ],
  { stdio: "inherit" }
);

const bytes = readFileSync(join(out, name));
const toolchain = readFileSync(join(out, ".toolchain"), "utf8").trim();
unlinkSync(join(out, ".toolchain"));
writeFileSync(
  join(out, "risc0-succinct-verifier.provenance.json"),
  JSON.stringify(
    {
      module: name,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
      source: "packages/simulator/native/risc0-succinct-verifier (rusty-kaspa v2.1.0 crypto/txscript/src/zk_precompiles/risc0)",
      target: "wasm32-unknown-unknown",
      toolchain,
      image: IMAGE,
      build: "node packages/simulator/native/risc0-succinct-verifier/scripts/build.mjs"
    },
    null,
    2
  ) + "\n"
);
console.log(`${name}: ${bytes.length} bytes`);
