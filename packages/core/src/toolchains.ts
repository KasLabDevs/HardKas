import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Single source of truth for the upstream toolchains HardKAS manages.
 *
 * HardKAS does not ship these; it installs the official release asset, checks
 * it against the digests below and loads nothing that does not match. Change a
 * pin only together with evidence of the new release (tag, asset digest as
 * published by GitHub, and the per-file digests of the extracted package).
 */
export interface ManagedToolchainFile {
  /** SHA-256 of the file as extracted from the release asset. */
  readonly sha256: string;
  readonly size: number;
}

export interface ManagedToolchainReference {
  readonly id: string;
  readonly version: string;
  readonly releaseTag: string;
  readonly assetName: string;
  readonly url: string;
  /** SHA-256 of the release asset, as published on the GitHub release. */
  readonly assetSha256: string;
  /**
   * Container format of the release asset. `binary` (L2-EXT stage 5: solc): the asset is the one pinned file itself,
   * so `files` has exactly one entry, whose digest is the asset digest.
   */
  readonly archive: "zip" | "tar.gz" | "binary";
  /** Directory inside the asset whose files are installed. */
  readonly assetSubdir: string;
  /** Module or program used from the install directory. */
  readonly entry: string;
  /** Pinned files installed as executables (mode 0755 on POSIX). */
  readonly executables?: readonly string[] | undefined;
  readonly files: Readonly<Record<string, ManagedToolchainFile>>;
}

/** Official rusty-kaspa WASM SDK, Node.js build, matching KASPAD_REFERENCE_VERSION. */
export const KASPA_WASM_REFERENCE: ManagedToolchainReference = {
  id: "kaspa-wasm",
  version: "2.1.0",
  releaseTag: "v2.1.0",
  assetName: "kaspa-wasm32-sdk-v2.1.0.zip",
  url: "https://github.com/kaspanet/rusty-kaspa/releases/download/v2.1.0/kaspa-wasm32-sdk-v2.1.0.zip",
  assetSha256: "ba674e109ff5dd8bedc4dc2ee8a5ecdf4b600b1178a541d77888ec58310b6124",
  archive: "zip",
  assetSubdir: "kaspa-wasm32-sdk/nodejs/kaspa/",
  entry: "kaspa.js",
  files: {
    "kaspa.js": { sha256: "6d92cb305d0cc2eb26de9e305b7f7a8c17daa130ad478f0b340b50490557dbcf", size: 560116 },
    "kaspa_bg.wasm": { sha256: "c9657568610ae1d305bc2e1cf85208ceba0d1a7893c4057b38caa8add2ffb0f5", size: 11463668 },
    "kaspa.d.ts": { sha256: "0034215eb938b5649baddeda2670889ca461ab3644d01943331151bc4dc0d3dc", size: 229011 },
    "package.json": { sha256: "8b61fefaba842c41b805291d95b2f9e81778ec590813a6c34eddcd316659b8d0", size: 372 },
    "LICENSE": { sha256: "fb06b99a835c4cdade7f2f180fd87c0198d552cf1e0cd14c34716411b009a92f", size: 749 }
  }
};

/**
 * Official SilverScript release HardKAS compiles with.
 *
 * `languageVersion` is what silverc writes as `compiler_version` and checks
 * `pragma silverscript` against; it is not the release tag. silverc has no
 * `--version`, so the compiler's identity is the pinned release asset below.
 */
export const SILVERSCRIPT_RELEASE = {
  repository: "kaspanet/silverscript",
  releaseTag: "v1.0.0",
  commit: "3ed973335b59269293564805cc2c58a14595ec03",
  languageVersion: "0.1.0",
  abiSchemaVersion: 1
} as const;

const SILVERC_DOWNLOAD = `https://github.com/${SILVERSCRIPT_RELEASE.repository}/releases/download/${SILVERSCRIPT_RELEASE.releaseTag}/`;

/**
 * Official silverc release assets, by `${process.platform}-${process.arch}`.
 * Only platforms whose extracted binary has been digested are pinned; on any
 * other platform the compiler is unavailable rather than unverified.
 */
export const SILVERC_REFERENCES: Readonly<Record<string, ManagedToolchainReference>> = {
  "win32-x64": {
    id: "silverc",
    version: "1.0.0",
    releaseTag: SILVERSCRIPT_RELEASE.releaseTag,
    assetName: "silverc-windows-x86_64.zip",
    url: `${SILVERC_DOWNLOAD}silverc-windows-x86_64.zip`,
    assetSha256: "3e0d660c15a9e7ac90f3960da24d348b076b1891481bfe758db18accc8a102e1",
    archive: "zip",
    assetSubdir: "",
    entry: "silverc.exe",
    executables: ["silverc.exe"],
    files: {
      "silverc.exe": { sha256: "ce1e0ef5f1f415f371d3d2426e788597a388635da8cbe93e72e95a4f754b29af", size: 6960128 }
    }
  },
  "linux-x64": {
    id: "silverc",
    version: "1.0.0",
    releaseTag: SILVERSCRIPT_RELEASE.releaseTag,
    assetName: "silverc-linux-x86_64.tar.gz",
    url: `${SILVERC_DOWNLOAD}silverc-linux-x86_64.tar.gz`,
    assetSha256: "058ffa17a390526f27280752f864b1bd680217cded14dfc5b7fd168d7e943fb5",
    archive: "tar.gz",
    assetSubdir: "",
    entry: "silverc",
    executables: ["silverc"],
    files: {
      silverc: { sha256: "4d205f9bb095ae6c9027cebdcf748f7ea472f8785b054e94d8124ee7bafb84cc", size: 8707424 }
    }
  },
  // 2026-11-29: the same release's macOS and Linux arm64 assets (archive digests equal to the ones GitHub publishes for
  // them; one `silverc` each: Mach-O arm64 with a code signature, Mach-O x86_64, ELF AArch64). Before, a Mac had no
  // compiler at all (SILVERC_PLATFORM_UNSUPPORTED).
  "darwin-arm64": {
    id: "silverc",
    version: "1.0.0",
    releaseTag: SILVERSCRIPT_RELEASE.releaseTag,
    assetName: "silverc-darwin-arm64.tar.gz",
    url: `${SILVERC_DOWNLOAD}silverc-darwin-arm64.tar.gz`,
    assetSha256: "49e699f7df23805b3948b487fb9688f3ab4022fdc467fbb12c80850359f7eaa8",
    archive: "tar.gz",
    assetSubdir: "",
    entry: "silverc",
    executables: ["silverc"],
    files: {
      silverc: { sha256: "7c2de56032076a8ee9af883c9df12a7703bf1c3daf3e6904b6eb8e48071126a5", size: 7491088 }
    }
  },
  "darwin-x64": {
    id: "silverc",
    version: "1.0.0",
    releaseTag: SILVERSCRIPT_RELEASE.releaseTag,
    assetName: "silverc-darwin-x86_64.tar.gz",
    url: `${SILVERC_DOWNLOAD}silverc-darwin-x86_64.tar.gz`,
    assetSha256: "c6e19c016070f65aa9a028d516ec1784695e9e3794c0a40f7d3d10d691aa419b",
    archive: "tar.gz",
    assetSubdir: "",
    entry: "silverc",
    executables: ["silverc"],
    files: {
      silverc: { sha256: "1aba34bf4fcc3c03817cf902582cd3e00856821a327f472cfaf2f9253d04a441", size: 7868216 }
    }
  },
  "linux-arm64": {
    id: "silverc",
    version: "1.0.0",
    releaseTag: SILVERSCRIPT_RELEASE.releaseTag,
    assetName: "silverc-linux-arm64.tar.gz",
    url: `${SILVERC_DOWNLOAD}silverc-linux-arm64.tar.gz`,
    assetSha256: "6f8cf9a1eaf2904fa75c1b1ff85a1803a4d4939325de00431b6b05e20854083f",
    archive: "tar.gz",
    assetSubdir: "",
    entry: "silverc",
    executables: ["silverc"],
    files: {
      silverc: { sha256: "4924a6a5fdb6ee1d41048ed092b5d6a751213f64e8034bb431a333760179b867", size: 8111664 }
    }
  }
};

/** The silverc pin for a platform (default: this process's). */
export function getSilvercReference(
  platform: string = process.platform,
  arch: string = process.arch
): ManagedToolchainReference {
  const ref = SILVERC_REFERENCES[`${platform}-${arch}`];
  if (!ref) {
    throw toolchainError(
      "SILVERC_PLATFORM_UNSUPPORTED",
      `no pinned silverc ${SILVERSCRIPT_RELEASE.releaseTag} asset for ${platform}-${arch} ` +
        `(pinned: ${Object.keys(SILVERC_REFERENCES).join(", ")})`
    );
  }
  return ref;
}

/** Schema of the provenance record written next to an installed toolchain. */
export const TOOLCHAIN_INSTALL_SCHEMA = "hardkas.toolchain.install.v1";
export const TOOLCHAIN_INSTALL_RECORD = "toolchain.json";

/** Root for user-level HardKAS state: `$HARDKAS_HOME`, else `~/.hardkas`. */
export function getHardkasHome(): string {
  const fromEnv = process.env.HARDKAS_HOME;
  return fromEnv && fromEnv.trim() !== "" ? path.resolve(fromEnv) : path.join(os.homedir(), ".hardkas");
}

/** Where a managed toolchain is installed: `<home>/toolchains/<id>/<version>`. */
export function getToolchainInstallDir(ref: ManagedToolchainReference, home: string = getHardkasHome()): string {
  return path.join(home, "toolchains", ref.id, ref.version);
}

export interface ToolchainInstallRecord {
  readonly schema: typeof TOOLCHAIN_INSTALL_SCHEMA;
  readonly id: string;
  readonly version: string;
  readonly releaseTag: string;
  readonly assetName: string;
  readonly assetSha256: string;
  readonly source: { readonly kind: "download" | "file"; readonly location: string };
  readonly files: Readonly<Record<string, ManagedToolchainFile>>;
  readonly installer: string;
  readonly installedAt: string;
}

export interface ToolchainVerification {
  readonly ok: boolean;
  readonly installed: boolean;
  readonly dir: string;
  readonly problems: readonly string[];
  readonly record?: ToolchainInstallRecord | undefined;
}

function toolchainError(code: string, message: string): Error {
  const err = new Error(`${code}: ${message}`);
  (err as any).code = code;
  return err;
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** SHA-256 of a file read in fixed-size chunks: constant memory, also for 100 MB binaries (L2-EXT stage 3). */
function sha256FileSync(file: string): string {
  const hash = createHash("sha256");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const fd = fsSync.openSync(file, "r");
  try {
    for (;;) {
      const n = fsSync.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fsSync.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * Checks an installed toolchain against its pin: every pinned file present
 * with the pinned size and digest, nothing else besides the install record,
 * and a record that names this exact release asset.
 */
export async function verifyManagedToolchain(
  ref: ManagedToolchainReference,
  dir: string = getToolchainInstallDir(ref)
): Promise<ToolchainVerification> {
  return verifyManagedToolchainSync(ref, dir);
}

/** Synchronous form of {@link verifyManagedToolchain}, for synchronous loaders. */
export function verifyManagedToolchainSync(
  ref: ManagedToolchainReference,
  dir: string = getToolchainInstallDir(ref)
): ToolchainVerification {
  let entries: string[];
  try {
    entries = fsSync.readdirSync(dir);
  } catch {
    return { ok: false, installed: false, dir, problems: [`not installed at ${dir}`] };
  }

  const problems: string[] = [];
  for (const [name, pin] of Object.entries(ref.files)) {
    const file = path.join(dir, name);
    let size: number;
    try {
      const st = fsSync.statSync(file);
      if (!st.isFile()) throw new Error("not a file");
      size = st.size;
    } catch {
      problems.push(`${name}: missing`);
      continue;
    }
    if (size !== pin.size) problems.push(`${name}: size ${size}, expected ${pin.size}`);
    else if (sha256FileSync(file) !== pin.sha256) problems.push(`${name}: sha256 does not match the pin`);
  }
  for (const name of entries) {
    if (name !== TOOLCHAIN_INSTALL_RECORD && !(name in ref.files)) problems.push(`${name}: not part of the pinned package`);
  }

  let record: ToolchainInstallRecord | undefined;
  try {
    record = JSON.parse(fsSync.readFileSync(path.join(dir, TOOLCHAIN_INSTALL_RECORD), "utf8"));
    if (record?.schema !== TOOLCHAIN_INSTALL_SCHEMA) problems.push(`${TOOLCHAIN_INSTALL_RECORD}: unknown schema`);
    else if (record.id !== ref.id || record.version !== ref.version || record.assetSha256 !== ref.assetSha256) {
      problems.push(`${TOOLCHAIN_INSTALL_RECORD}: records a different release asset`);
    }
  } catch {
    problems.push(`${TOOLCHAIN_INSTALL_RECORD}: missing or unreadable`);
  }

  return { ok: problems.length === 0, installed: true, dir, problems, record };
}

/**
 * Installs a toolchain from files already extracted from its release asset.
 *
 * Fails closed: the asset digest and every file must match the pin before
 * anything is written. Files are staged next to the target and swapped in with
 * renames, so an interrupted install never leaves a half-written toolchain
 * where the loader looks for it.
 */
export async function installManagedToolchain(
  ref: ManagedToolchainReference,
  input: {
    readonly assetSha256: string;
    readonly files: Readonly<Record<string, Uint8Array>>;
    readonly source: ToolchainInstallRecord["source"];
    readonly installer: string;
    readonly home?: string | undefined;
  }
): Promise<{ dir: string; record: ToolchainInstallRecord }> {
  if (input.assetSha256 !== ref.assetSha256) {
    throw toolchainError(
      "TOOLCHAIN_ASSET_DIGEST_MISMATCH",
      `${ref.assetName} has sha256 ${input.assetSha256}, expected ${ref.assetSha256}`
    );
  }
  const expected = Object.keys(ref.files).sort();
  const received = Object.keys(input.files).sort();
  if (expected.join("\n") !== received.join("\n")) {
    throw toolchainError(
      "TOOLCHAIN_CONTENT_MISMATCH",
      `expected files [${expected.join(", ")}], got [${received.join(", ")}]`
    );
  }
  for (const [name, pin] of Object.entries(ref.files)) {
    const data = input.files[name]!;
    if (data.length !== pin.size || sha256Hex(data) !== pin.sha256) {
      throw toolchainError("TOOLCHAIN_CONTENT_MISMATCH", `${name} does not match the pinned digest`);
    }
  }

  const staging = await createToolchainStaging(ref, input.home);
  try {
    for (const [name, data] of Object.entries(input.files)) await fs.writeFile(path.join(staging, name), data);
  } catch (e) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  return finalizeManagedToolchainInstall(ref, { ...input, stagingDir: staging });
}

/**
 * A fresh, empty staging directory next to where `ref` is installed (same volume, so the final swap is a rename).
 * Large toolchains (L2-EXT stage 3: Foundry) are extracted straight into it, file by file, instead of in memory.
 */
export async function createToolchainStaging(ref: ManagedToolchainReference, home?: string | undefined): Promise<string> {
  const parent = path.dirname(getToolchainInstallDir(ref, home));
  await fs.mkdir(parent, { recursive: true });
  const staging = path.join(parent, `.staging-${ref.version}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  await fs.mkdir(staging);
  return staging;
}

/**
 * Turns a staging directory holding the pinned files into the installed toolchain, or throws and removes it.
 *
 * Fails closed: the asset digest must be the pin's, and the staged directory must hold exactly the pinned files with
 * their pinned sizes and digests (checked after the provenance record is written, by the same verifier the loaders
 * use) before it is swapped in with renames.
 */
export async function finalizeManagedToolchainInstall(
  ref: ManagedToolchainReference,
  input: {
    readonly assetSha256: string;
    readonly stagingDir: string;
    readonly source: ToolchainInstallRecord["source"];
    readonly installer: string;
    readonly home?: string | undefined;
  }
): Promise<{ dir: string; record: ToolchainInstallRecord }> {
  const staging = input.stagingDir;
  const dir = getToolchainInstallDir(ref, input.home);
  const parent = path.dirname(dir);
  if (path.dirname(path.resolve(staging)) !== path.resolve(parent)) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw toolchainError("TOOLCHAIN_CONTENT_MISMATCH", `staging directory ${staging} is not next to ${dir}`);
  }
  if (input.assetSha256 !== ref.assetSha256) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw toolchainError(
      "TOOLCHAIN_ASSET_DIGEST_MISMATCH",
      `${ref.assetName} has sha256 ${input.assetSha256}, expected ${ref.assetSha256}`
    );
  }
  const nonce = `${process.pid}-${Date.now().toString(36)}`;
  const previous = path.join(parent, `.previous-${ref.version}-${nonce}`);

  const record: ToolchainInstallRecord = {
    schema: TOOLCHAIN_INSTALL_SCHEMA,
    id: ref.id,
    version: ref.version,
    releaseTag: ref.releaseTag,
    assetName: ref.assetName,
    assetSha256: ref.assetSha256,
    source: input.source,
    files: ref.files,
    installer: input.installer,
    installedAt: new Date().toISOString()
  };

  try {
    for (const name of Object.keys(ref.files)) {
      if (ref.executables?.includes(name)) await fs.chmod(path.join(staging, name), 0o755).catch(() => {});
    }
    await fs.writeFile(path.join(staging, TOOLCHAIN_INSTALL_RECORD), JSON.stringify(record, null, 2) + "\n");
    const staged = await verifyManagedToolchain(ref, staging);
    if (!staged.ok) {
      throw toolchainError("TOOLCHAIN_CONTENT_MISMATCH", `staged install failed verification: ${staged.problems.join("; ")}`);
    }

    let hadPrevious = false;
    try {
      await fs.rename(dir, previous);
      hadPrevious = true;
    } catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
    }
    try {
      await fs.rename(staging, dir);
    } catch (e) {
      if (hadPrevious) await fs.rename(previous, dir).catch(() => {});
      throw e;
    }
    if (hadPrevious) await fs.rm(previous, { recursive: true, force: true });
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }

  return { dir, record };
}
