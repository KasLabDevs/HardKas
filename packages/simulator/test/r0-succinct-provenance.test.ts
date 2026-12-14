import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

/*
 * Provenance of the RISC Zero succinct verifier (OpZkPrecompile 0x21): the Rust files copied from rusty-kaspa v2.1.0
 * and its test receipt are byte-identical to upstream (git blob ids at tag v2.1.0, commit 01b532e8b553), and the
 * shipped WebAssembly module is the one its provenance file describes.
 */

const pkg = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
/** `git hash-object` of a file as git stores it (line endings normalised to LF). */
const blobId = (file: string) => {
  const bytes = Buffer.from(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"), "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
};

// git rev-parse v2.1.0:crypto/txscript/src/zk_precompiles/{risc0,tests/data}/<file>
const UPSTREAM_SOURCES: Record<string, string> = {
  "rcpt.rs": "a10f23067b931f67d06867bd478b0d2d5bf27ea5",
  "merkle.rs": "23275973a11158e91b28d3ae9df6c45430896bc3",
  "receipt_claim.rs": "495292461d5c27490f602ecc3c4a80ed6769fdb7",
  "error.rs": "e34323877883fe3ef5e2f403cd13ba0f6cfed198"
};
const UPSTREAM_RECEIPT: Record<string, string> = {
  "succinct.claim.hex": "b09b9f12a70013d34a32900b69f0d3bc18d269e3",
  "succinct.control_digests.hex": "3f8e029a18abae7da4a32fa92601be0ce1173a19",
  "succinct.control_id.hex": "f52211db67ef6e2c9d92cbefb698913b09cc363f",
  "succinct.control_index.hex": "a87ac4537a3ed83a4dbd016f59b30dcdf6b0b899",
  "succinct.hashfn.hex": "a616ad491b179d212b8a78f2067b361980fffc54",
  "succinct.image.hex": "8c573e8fc418afe593768f20105675a4bef6be73",
  "succinct.journal.hex": "7f4014f8e1e1160cbf9ef8af956312ce5a8068d9",
  "succinct.seal.hex": "2e9a623ddfc596da016ec9d266c876a50f338e3c"
};

describe("RISC Zero succinct verifier provenance", () => {
  it("the verifier sources are rusty-kaspa v2.1.0's, byte for byte", () => {
    const dir = path.join(pkg, "native", "risc0-succinct-verifier", "src", "zk_precompiles", "risc0");
    for (const [file, id] of Object.entries(UPSTREAM_SOURCES)) expect(blobId(path.join(dir, file)), file).toBe(id);
  });

  it("the test receipt is rusty-kaspa v2.1.0's, byte for byte", () => {
    const dir = path.join(pkg, "test", "fixtures", "risc0-succinct");
    for (const [file, id] of Object.entries(UPSTREAM_RECEIPT)) expect(blobId(path.join(dir, file)), file).toBe(id);
  });

  it("the shipped module matches its provenance", () => {
    const wasm = fs.readFileSync(path.join(pkg, "wasm", "risc0-succinct-verifier.wasm"));
    const prov = JSON.parse(fs.readFileSync(path.join(pkg, "wasm", "risc0-succinct-verifier.provenance.json"), "utf8"));
    expect(wasm.length).toBe(prov.bytes);
    expect(createHash("sha256").update(wasm).digest("hex")).toBe(prov.sha256);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(wasm))).toEqual([]);
  });
});
