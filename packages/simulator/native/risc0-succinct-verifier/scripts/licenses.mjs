// Writes packages/simulator/wasm/THIRD_PARTY_LICENSES.md from local sources only: the cargo registry's crate
// packages and the rusty-kaspa v2.1.0 reference checkout. No network.
// Usage: node licenses.mjs <cargo registry src dir> <rusty-kaspa checkout> <output file>
// The crate list below is kept by hand (cargo tree -e normal --target wasm32-unknown-unknown): update it with Cargo.lock.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [registry, upstream, outFile] = process.argv.slice(2);
if (!registry || !upstream || !outFile) throw new Error("usage: licenses.mjs <registry> <rusty-kaspa> <out>");

// name, version, declared licence, the licence it is used under
const CRATES = [
  ["risc0-binfmt", "3.0.4", "Apache-2.0", "Apache-2.0"],
  ["risc0-circuit-recursion", "4.0.4", "Apache-2.0", "Apache-2.0"],
  ["risc0-core", "3.0.1", "Apache-2.0", "Apache-2.0"],
  ["risc0-zkp", "3.0.4", "Apache-2.0", "Apache-2.0"],
  ["risc0-zkvm-platform", "2.2.2", "Apache-2.0", "Apache-2.0"],
  ["anyhow", "1.0.97", "MIT OR Apache-2.0", "MIT"],
  ["blake2", "0.10.6", "MIT OR Apache-2.0", "MIT"],
  ["block-buffer", "0.10.4", "MIT OR Apache-2.0", "MIT"],
  ["borsh", "1.5.1", "MIT OR Apache-2.0", "Apache-2.0"],
  ["bytemuck", "1.24.0", "Zlib OR Apache-2.0 OR MIT", "MIT"],
  ["cfg-if", "1.0.0", "MIT/Apache-2.0", "MIT"],
  ["cobs", "0.3.0", "MIT OR Apache-2.0", "MIT"],
  ["const-oid", "0.9.6", "Apache-2.0 OR MIT", "MIT"],
  ["crypto-common", "0.1.6", "MIT OR Apache-2.0", "MIT"],
  ["derive_more", "2.1.1", "MIT", "MIT"],
  ["digest", "0.10.7", "MIT OR Apache-2.0", "MIT"],
  ["elf", "0.7.4", "MIT/Apache-2.0", "MIT"],
  ["equivalent", "1.0.1", "Apache-2.0 OR MIT", "MIT"],
  ["generic-array", "0.14.7", "MIT", "MIT"],
  ["hashbrown", "0.17.0", "MIT OR Apache-2.0", "MIT"],
  ["hex-literal", "0.4.1", "MIT OR Apache-2.0", "MIT"],
  ["indexmap", "2.14.0", "Apache-2.0 OR MIT", "MIT"],
  ["lazy_static", "1.5.0", "MIT OR Apache-2.0", "MIT"],
  ["log", "0.4.22", "MIT OR Apache-2.0", "MIT"],
  ["num_enum", "0.7.5", "BSD-3-Clause OR MIT OR Apache-2.0", "MIT"],
  ["once_cell", "1.21.4", "MIT OR Apache-2.0", "MIT"],
  ["pin-project-lite", "0.2.14", "Apache-2.0 OR MIT", "MIT"],
  ["postcard", "1.1.3", "MIT OR Apache-2.0", "MIT"],
  ["rand_core", "0.9.3", "MIT OR Apache-2.0", "MIT"],
  ["ruint", "1.17.2", "MIT", "MIT"],
  ["semver", "1.0.28", "MIT OR Apache-2.0", "MIT"],
  ["serde", "1.0.228", "MIT OR Apache-2.0", "MIT"],
  ["serde_core", "1.0.228", "MIT OR Apache-2.0", "MIT"],
  ["sha2", "0.10.8", "MIT OR Apache-2.0", "MIT"],
  ["spin", "0.9.8", "MIT", "MIT"],
  ["subtle", "2.6.1", "BSD-3-Clause", "BSD-3-Clause"],
  ["thiserror", "2.0.18", "MIT OR Apache-2.0", "MIT"],
  ["tracing", "0.1.44", "MIT", "MIT"],
  ["tracing-core", "0.1.36", "MIT", "MIT"],
  ["typenum", "1.17.0", "MIT OR Apache-2.0", "MIT"]
];

const norm = (s) => s.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").trim();
const read = (p) => norm(readFileSync(p, "utf8"));
const fence = (s) => {
  if (s.includes("```")) throw new Error("licence text contains a code fence");
  return "```text\n" + s + "\n```";
};
const dirOf = (name, version) => {
  const d = join(registry, `${name}-${version}`);
  if (!existsSync(d)) throw new Error(`crate package not found locally: ${name}-${version}`);
  return d;
};

const notes = [];
const mitGroups = new Map(); // sha -> { text, crates: [] }
const noFile = [];
const copyrightFiles = [];
let bsd = null;
let apache = null;

for (const [name, version, , used] of CRATES) {
  const d = dirOf(name, version);
  const files = readdirSync(d);
  if (files.includes("NOTICE") || files.some((f) => /^NOTICE/i.test(f))) notes.push(`${name} ${version} ships a NOTICE file: add it by hand`);
  if (files.includes("COPYRIGHT")) copyrightFiles.push({ label: `${name} ${version}`, text: read(join(d, "COPYRIGHT")) });
  if (!apache && files.includes("LICENSE-APACHE")) {
    const t = read(join(d, "LICENSE-APACHE"));
    if (/Apache License\s+Version 2\.0, January 2004/.test(t) && t.includes("END OF TERMS AND CONDITIONS")) apache = { from: `${name} ${version}`, text: t };
  }
  if (used === "MIT") {
    const f = files.includes("LICENSE-MIT") ? "LICENSE-MIT" : files.includes("LICENSE") ? "LICENSE" : null;
    if (!f) {
      noFile.push([name, version]);
      continue;
    }
    const t = read(join(d, f));
    if (!/Permission is hereby granted, free of charge/.test(t)) throw new Error(`${name}-${version}/${f} is not an MIT text`);
    const key = createHash("sha256").update(t).digest("hex");
    if (!mitGroups.has(key)) mitGroups.set(key, { text: t, crates: [] });
    mitGroups.get(key).crates.push(`${name} ${version}`);
  } else if (used === "BSD-3-Clause") {
    const t = read(join(d, "LICENSE"));
    if (!/Redistributions in binary form must reproduce/.test(t)) throw new Error(`${name}: not a BSD text`);
    bsd = { label: `${name} ${version}`, text: t };
  }
}
if (!apache) throw new Error("no complete Apache-2.0 text found locally");
if (!bsd) throw new Error("no BSD-3-Clause text found");

const isc = read(join(upstream, "LICENSE"));
if (!/^ISC License/.test(isc)) throw new Error("upstream LICENSE is not ISC");

// the one MIT-only crate whose package carries no licence file: its repository's own LICENSE at the release's tag is
// kept in ../licenses (fetched once, 2026-12-12), so this script still reads local files only
const HERE = dirname(fileURLToPath(import.meta.url));
const UPSTREAM_LICENSES = {
  "ruint 1.17.2": { file: "ruint-1.17.2.LICENSE", source: "https://github.com/recmo/uint, tag v1.17.2" }
};
const manifestAuthors = (name, version) => {
  const m = /^authors = \[(.*?)\]/ms.exec(readFileSync(join(dirOf(name, version), "Cargo.toml"), "utf8"));
  return m ? m[1].replace(/"/g, "").replace(/\s*<[^>]*>/g, "").trim() : "";
};
const MIT_BODY = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const out = [];
out.push("# risc0-succinct-verifier.wasm: third-party code");
out.push("");
out.push(
  [
    "`risc0-succinct-verifier.wasm` is compiled from `packages/simulator/native/risc0-succinct-verifier` (see its README):",
    "code from rusty-kaspa v2.1.0 (ISC; three of its files carry RISC Zero, Inc.'s Apache-2.0 OR MIT header) and the Rust",
    "crates below, linked for `wasm32-unknown-unknown` (`cargo tree -e normal --target wasm32-unknown-unknown`, build-time",
    "procedural macros left out). Every licence is permissive. Where a crate offers a choice it is used under MIT when its",
    "published package carries the MIT text, otherwise under the Apache License 2.0. The Rust standard library (`core`,",
    "`alloc`; MIT OR Apache-2.0, The Rust Project Contributors) is linked too and is used under the Apache License 2.0.",
    "The licence texts and copyright notices follow the table, as each licence asks of a copy in binary form."
  ].join("\n")
);
out.push("");
out.push("| Crate | Version | Declared licence | Used under |");
out.push("|---|---|---|---|");
for (const [name, version, declared, used] of CRATES) out.push(`| ${name} | ${version} | ${declared} | ${used} |`);
out.push("");
out.push("## ISC License: rusty-kaspa v2.1.0");
out.push("");
out.push(
  "The verifier's Rust sources under `src/zk_precompiles/risc0/` come from rusty-kaspa v2.1.0\n(`crypto/txscript/src/zk_precompiles/risc0/`, https://github.com/kaspanet/rusty-kaspa)."
);
out.push("");
out.push(fence(isc));
out.push("");
out.push("## RISC Zero, Inc. notice in rusty-kaspa's files");
out.push("");
out.push(
  "`rcpt.rs`, `merkle.rs` and `receipt_claim.rs` carry this header (Apache-2.0 OR MIT); they are used under the Apache\nLicense 2.0, whose text is at the end of this file."
);
out.push("");
out.push(fence("Copyright 2025 RISC Zero, Inc.\n\nSPDX-License-Identifier: Apache-2.0 OR MIT"));
out.push("");
out.push("## MIT License");
out.push("");
out.push("Each text below is the one shipped in the named crates' published packages.");
for (const g of [...mitGroups.values()].sort((a, b) => a.crates[0].localeCompare(b.crates[0]))) {
  out.push("");
  out.push(`### ${g.crates.join(", ")}`);
  out.push("");
  out.push(fence(g.text));
}
for (const [name, version] of noFile) {
  const authors = manifestAuthors(name, version);
  out.push("");
  out.push(`### ${name} ${version}`);
  out.push("");
  const kept = UPSTREAM_LICENSES[`${name} ${version}`];
  if (kept) {
    // the licence file of the crate's own repository at the release's tag, kept beside this script (../licenses)
    const text = read(join(HERE, "..", "licenses", kept.file));
    if (!/Permission is hereby granted, free of charge/.test(text)) throw new Error(`licenses/${kept.file} is not an MIT text`);
    out.push(
      `The published package of ${name} ${version} carries no licence file. Its manifest declares the MIT licence; the text below\nis the \`LICENSE\` file of its repository at that release (${kept.source}):`
    );
    out.push("");
    out.push(fence(text));
    continue;
  }
  out.push(
    `The published package of ${name} ${version} carries no licence file. Its manifest declares the MIT licence and names\n${authors || "no author"} as author; the MIT terms are:`
  );
  out.push("");
  out.push(fence(`Copyright (c) ${authors || `the ${name} authors`}\n\n${MIT_BODY}`));
}
if (copyrightFiles.length) {
  out.push("");
  out.push("## Copyright files shipped with crates used under MIT");
  for (const c of copyrightFiles) {
    out.push("");
    out.push(`### ${c.label}`);
    out.push("");
    out.push(fence(c.text));
  }
}
out.push("");
out.push(`## BSD 3-Clause License: ${bsd.label}`);
out.push("");
out.push(fence(bsd.text));
out.push("");
out.push("## Apache License 2.0");
out.push("");
out.push(
  `Applies to: ${CRATES.filter((c) => c[3] === "Apache-2.0").map((c) => `${c[0]} ${c[1]}`).join(", ")}, the RISC Zero, Inc. files named above and the\nRust standard library. None of these packages ships a NOTICE file.`
);
out.push("");
out.push(fence(apache.text));
out.push("");

writeFileSync(outFile, out.join("\n"), "utf8");
console.log(`written ${outFile}: ${out.join("\n").length} chars; MIT groups ${mitGroups.size}; no licence file: ${noFile.map((c) => c.join(" ")).join(", ") || "none"}; copyright files: ${copyrightFiles.map((c) => c.label).join(", ")}; Apache text from ${apache.from}`);
for (const n of notes) console.log("NOTE: " + n);
