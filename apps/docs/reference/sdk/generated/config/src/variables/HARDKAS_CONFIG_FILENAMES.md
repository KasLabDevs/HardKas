[**HardKAS SDK**](../../../README.md)

***

[HardKAS SDK](../../../README.md) / [config/src](../README.md) / HARDKAS\_CONFIG\_FILENAMES

# Variable: HARDKAS\_CONFIG\_FILENAMES

> `const` **HARDKAS\_CONFIG\_FILENAMES**: readonly \[`"hardkas.config.ts"`, `"hardkas.config.mts"`, `"hardkas.config.js"`, `"hardkas.config.mjs"`\]

Defined in: packages/config/src/workspace-root.ts:21

WORKSPACE-AUTHORITY-1 (WA-I0) · the one rule that says which directory is a HardKAS workspace's root: the directory of
the nearest `hardkas.config.*` at or above the start directory; with none up the tree, the start directory itself.
The start is the explicitly supplied directory (`--workspace`) or, without one, the current directory. A `.hardkas/`
directory is never a marker for this walk: a stray one (a subdirectory's) would otherwise capture the project.
`loadHardkasConfig` and the SDK walk with this same list, so the CLI and the SDK agree on the root.

MAINNET-PATH-AUDIT 2026-12-02 MA-03 (earlier SEC-02) · "up the tree" has bounds. The walk ends at the repository root
(a directory holding `.git`: a folder, or a worktree's file) or at the user's home folder, each still searched itself,
and it never climbs into a filesystem root (`/`, `D:\`), where other accounts may be able to write (Windows grants every
authenticated user Modify on a non-system drive's root by default): a config there ran for every HardKAS command
started anywhere below it. A walk that starts at a filesystem root still searches that root. The config it finds must
pass `assertTrustedConfigFile` (trust.ts) on POSIX, or the walk fails with CONFIG_UNTRUSTED: a config another account
wrote neither runs nor decides the workspace root.
