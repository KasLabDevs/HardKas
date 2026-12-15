import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { assertTrustedConfigFile } from "./trust.js";

/**
 * WORKSPACE-AUTHORITY-1 (WA-I0) · the one rule that says which directory is a HardKAS workspace's root: the directory of
 * the nearest `hardkas.config.*` at or above the start directory; with none up the tree, the start directory itself.
 * The start is the explicitly supplied directory (`--workspace`) or, without one, the current directory. A `.hardkas/`
 * directory is never a marker for this walk: a stray one (a subdirectory's) would otherwise capture the project.
 * `loadHardkasConfig` and the SDK walk with this same list, so the CLI and the SDK agree on the root.
 *
 * MAINNET-PATH-AUDIT 2026-12-02 MA-03 (earlier SEC-02) · "up the tree" has bounds. The walk ends at the repository root
 * (a directory holding `.git`: a folder, or a worktree's file) or at the user's home folder, each still searched itself,
 * and it never climbs into a filesystem root (`/`, `D:\`), where other accounts may be able to write (Windows grants every
 * authenticated user Modify on a non-system drive's root by default): a config there ran for every HardKAS command
 * started anywhere below it. A walk that starts at a filesystem root still searches that root. The config it finds must
 * pass `assertTrustedConfigFile` (trust.ts) on POSIX, or the walk fails with CONFIG_UNTRUSTED: a config another account
 * wrote neither runs nor decides the workspace root.
 */
export const HARDKAS_CONFIG_FILENAMES = [
  "hardkas.config.ts",
  "hardkas.config.mts",
  "hardkas.config.js",
  "hardkas.config.mjs"
] as const;

function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

/** MA-03: the last directory the walk searches, searched itself: a repository root or the user's home folder. */
function isWalkBoundary(dir: string): boolean {
  if (fs.existsSync(path.join(dir, ".git"))) return true;
  try {
    return samePath(dir, os.homedir());
  } catch {
    return false;
  }
}

/**
 * The nearest `hardkas.config.*` at or above `startDir` within the walk's bounds (see above; stopping after `stopAt` when
 * given), or undefined. Throws CONFIG_UNTRUSTED (POSIX) for a config another account can have written.
 */
export function findHardkasConfigFile(startDir: string, stopAt?: string): string | undefined {
  let current = path.resolve(startDir);
  const stop = stopAt ? path.resolve(stopAt) : undefined;
  while (true) {
    for (const name of HARDKAS_CONFIG_FILENAMES) {
      const candidate = path.join(current, name);
      if (fs.existsSync(candidate)) {
        assertTrustedConfigFile(candidate);
        return candidate;
      }
    }
    if ((stop !== undefined && samePath(current, stop)) || isWalkBoundary(current)) return undefined;
    const parent = path.dirname(current);
    if (parent === current || parent === path.parse(parent).root) return undefined;
    current = parent;
  }
}

export interface WorkspaceRootResolution {
  /** The workspace root: the config's directory, or the start directory when no config is up the tree. */
  root: string;
  /** The `hardkas.config.*` that decided the root, when one did. */
  configPath?: string;
  /** Where the walk started: the explicit directory, or the current directory. */
  startDir: string;
  /** The `--workspace` value as given, when one was. */
  explicit?: string;
}

export function resolveWorkspaceRoot(options: { explicit?: string | undefined; startDir?: string | undefined } = {}): WorkspaceRootResolution {
  const startDir = path.resolve(options.explicit ?? options.startDir ?? process.cwd());
  // an explicit directory that does not exist is never walked past (a typo must not land in an enclosing project)
  const configPath =
    options.explicit !== undefined && !fs.existsSync(startDir) ? undefined : findHardkasConfigFile(startDir);
  return {
    root: configPath ? path.dirname(configPath) : startDir,
    ...(configPath ? { configPath } : {}),
    startDir,
    ...(options.explicit !== undefined ? { explicit: options.explicit } : {})
  };
}

/** Whether a workspace is there: the root has its `hardkas.config.*` or its own `.hardkas/` directory. */
export function workspaceExists(resolution: WorkspaceRootResolution): boolean {
  return resolution.configPath !== undefined || fs.existsSync(path.join(resolution.root, ".hardkas"));
}
