---
title: Editor and compiler
description: The HardKAS IDE editor, its SilverScript, TypeScript and HardKAS checks as you type, and the compiler panel that runs hardkas silver compile.
---

# Editor and compiler

## The editor

The editor is Monaco, the editor of VS Code, on the real files of your project. **Ctrl+S** saves; there is no auto-save, except that **Auto-compile on save** (below) saves the `.sil` file it compiles.

For `.sil` files you get:

- highlighting, comments, bracket matching and folding;
- snippets (`contract`, `entry`, `require`, `checkSig`…) and completion of the contract's own parameters, entries and locals;
- hover help on the language and on your own names;
- the **Outline** (right) and breadcrumbs with the contract and its entries;
- **checks as you type**: the IDE's own SilverScript checks mark mistakes at once (a typo in a keyword, an undefined name, a missing `;`, an entry with no `require`, an unknown `tx.` field…), and when you stop typing or save, the real compiler checks the file too;
- **quick fixes**: where a check knows the fix, the light bulb (or **Ctrl+.**) applies it.

TypeScript and JavaScript files are checked against the project's own files, its `tsconfig.json` and the types of its installed packages (`@hardkas/sdk` and the rest). The IDE also checks a few HardKAS links between files: a `<name>.constructor-args.json` against its contract's parameters, a `{ contract, entry }` pair in your code against that contract's entries, and `allowPublic: true` in `hardkas.config.ts`.

JSON, Markdown, YAML, TOML, shell, HTML, CSS and SQL files get highlighting too. SilverScript has no go to definition, rename or formatter.

Everything the checks find, in open and closed files, is listed in **Problems** in the bottom panel (see [Console and terminal](./console-and-terminal.md#problems)) and counted on the file's tab, in the Explorer and in the status bar.

In the editor, right-click a `.sil` file for **Compile SilverScript** (Ctrl+Enter), **Compile & Deploy…**, **Open Compiler panel** and **Visualize in Covenant Graph**.

## <img src="../../apps/docs/static/img/ide/icons/compiler.png" alt="" width="24" height="24" /> The compiler panel

<img src="../../apps/docs/static/img/ide/compiler.png" alt="The compiler panel" width="352" />

| Part | What it does |
| --- | --- |
| **Contract (.sil)** | The file to compile. While a `.sil` tab is active, it compiles that one. |
| **Constructor arguments (JSON array)** | One value per constructor parameter, kept in `<name>.constructor-args.json` next to the source. |
| **Auto-compile on save** | Saves and compiles again shortly after you stop typing. |
| **Compile** `<name>.sil` | Saves, then runs `hardkas silver compile <file> --json`, with `--args` when there are constructor values. |
| **SilverScript QA & Verification** | **Audit Contract**, **Preflight**, **Fuzz Inputs** and **Silver Doctor**: the matching `hardkas silver` checks. |
| **Contract summary** | Entries, `require(…)` and signature checks counted from the source, the conditions on `tx.outputs`, and the locking script silverc produced once you compile. |
| **SilverScript debugger** | Runs one entry on the Kaspa script engine, line by line, with breakpoints in the `.sil` file. |

A successful compile writes the compile record (`.hardkas/artifacts/silver/silverCompile-*.json`), which Deploy & Run and the Covenant graph use. Errors appear in the panel, in the editor and in **Problems**; click one to jump to it. When silverc is not installed, the panel offers **Install silverc** (`hardkas toolchain install silverc`).

With the box empty, a compile uses `<name>.constructor-args.json`, or else `<name>.ctor.json` when the project keeps its values there. With neither, a contract whose parameters are all `pubkey` gets the dev accounts' public keys (the first parameter alice's, the second bob's…), once the accounts are loaded. Those values are written to `<name>.constructor-args.json` and the Console says which were used. Any other parameter type has no default: the compile stops and says which values are missing.

The SilverScript debugger needs `cli-debugger` from kaspanet/silverscript v1.0.0, which has no published binary. Build it, put it in `~/.hardkas/toolchains/cli-debugger/1.0.0/` (or point `HARDKAS_SILVER_RUNNER` at it), and approve that exact file with **Approve this build**. See [docs/debugging.md](https://github.com/KasLabDevs/HardKasIDE/blob/main/docs/debugging.md#debugging-silverscript-contracts).

**Watch out:**

- Ctrl+Enter does not read the box: it compiles with what is saved in `<name>.constructor-args.json` (or `<name>.ctor.json`). Click **Compile** to use what you typed; that also saves it to `<name>.constructor-args.json`.
- The check as you type uses `<name>.constructor-args.json` or `<name>.ctor.json` when there is one, and placeholder values otherwise, so a file can show no errors and still fail **Compile**. Until you compile, the panel says **No errors found** and **not compiled yet**, not **Compiled cleanly**.
- **Contract summary** counts what the source text says; it runs nothing. The debugger runs an entry on a test transaction: it shows whether your `require`s pass, not whether a node accepts a real spend (fees, mass, real UTXOs). Deploy and call it on the local node for that.
- A deploy from Deploy & Run recompiles the contract with the constructor arguments entered there, when it has any, and overwrites `<name>.constructor-args.json`.
