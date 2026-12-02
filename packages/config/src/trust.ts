import fs from "node:fs";
import path from "node:path";

/** What the check reads from the system; tests pass their own to exercise the POSIX rules on any OS. */
export interface ConfigTrustEnv {
  platform: NodeJS.Platform;
  /** The process's user id; undefined where the platform has none (Windows). */
  uid: number | undefined;
  /** The process's primary group id. */
  gid: number | undefined;
  /** The invoking user's id when running as root through sudo (SUDO_UID). */
  sudoUid: number | undefined;
  stat: (p: string) => { uid: number; gid: number; mode: number };
  realpath: (p: string) => string;
}

function currentTrustEnv(): ConfigTrustEnv {
  const sudo = process.env.SUDO_UID;
  return {
    platform: process.platform,
    uid: typeof process.getuid === "function" ? process.getuid() : undefined,
    gid: typeof process.getgid === "function" ? process.getgid() : undefined,
    sudoUid: sudo !== undefined && /^\d+$/.test(sudo) ? Number(sudo) : undefined,
    stat: (p) => fs.statSync(p),
    realpath: (p) => fs.realpathSync.native(p)
  };
}

/**
 * MAINNET-PATH-AUDIT 2026-12-02 MA-03 (earlier SEC-02) · a `hardkas.config.*` is code: loading one runs it with the
 * user's rights, where it sees every environment variable (a --password-env value), the keystore registry and the
 * kaspa-wasm registry. On POSIX a config is accepted only when no other account can have written it:
 *  - the file, and the directory holding it, are owned by the current user or by root (running as root through sudo,
 *    also by the invoking user, as git accepts);
 *  - neither is writable by every user, nor by a group other than the user's own primary group (the user-private group
 *    of most Linux systems); a directory with the sticky bit (/tmp) is not refused for being writable, since others
 *    cannot replace a file in it.
 * A link is judged at both ends: the directory it sits in, and the file and directory it resolves to.
 * Anything else is CONFIG_UNTRUSTED, thrown before the file is read. Node cannot read Windows ACLs, so on Windows the
 * walk's bounds (workspace-root.ts) and the CLI's notice of a config found above the current directory are the guard.
 */
export function assertTrustedConfigFile(filePath: string, env: ConfigTrustEnv = currentTrustEnv()): void {
  if (env.platform === "win32" || env.uid === undefined) return;
  const trustedOwners = new Set<number>([env.uid, 0]);
  if (env.uid === 0 && env.sudoUid !== undefined) trustedOwners.add(env.sudoUid);

  const problems: string[] = [];
  const inspect = (p: string, kind: "file" | "directory") => {
    const st = env.stat(p);
    if (!trustedOwners.has(st.uid)) problems.push(`the ${kind} ${p} is owned by uid ${st.uid}, not by you (uid ${env.uid}) or root`);
    if (kind === "directory" && (st.mode & 0o1000) !== 0) return;
    if ((st.mode & 0o002) !== 0) problems.push(`the ${kind} ${p} is writable by every user`);
    else if ((st.mode & 0o020) !== 0 && st.gid !== env.gid) problems.push(`the ${kind} ${p} is writable by group ${st.gid}`);
  };

  const real = env.realpath(filePath);
  inspect(real, "file");
  inspect(path.dirname(real), "directory");
  if (path.dirname(path.resolve(filePath)) !== path.dirname(real)) inspect(path.dirname(path.resolve(filePath)), "directory");

  if (problems.length === 0) return;
  const err = new Error(
    `CONFIG_UNTRUSTED: HardKAS did not load ${filePath}: ${problems.join("; ")}. A HardKAS config is code that runs with ` +
      `your rights, so HardKAS loads only one that no other account can have written. If the file is yours, make it and ` +
      `its directory owned by you and writable only by you (chown; chmod go-w), or run HardKAS as its owner. If it is ` +
      `not, remove it.`
  );
  (err as any).code = "CONFIG_UNTRUSTED";
  throw err;
}
