---
title: Projects and workbench
description: Create or open a HardKAS project from the Home screen, follow the getting-started guide, and find your way around the workbench, command palette and search.
---

# Projects and workbench

## Home

![The Home screen](../../apps/docs/static/img/ide/home.png)

- **New project…** opens the wizard below.
- **Open folder:** paste the folder's absolute path and press **Open** (or Enter). There is no folder picker yet.
- **Recent projects:** the last 12 you opened.

A HardKAS project is a folder with `hardkas.config.ts`. To come back to Home, click the logo at the top left. **File → Exit** also goes Home; close the window to quit.

A folder you have not trusted yet opens in **Restricted mode**: you can read and edit its files, but it runs no HardKAS CLI, npm scripts, tests, debugger or agent until you click **Trust this folder** in the banner at the top. Trust only folders you know. A project made with **New project…** is trusted already.

**Watch out:** your home folder, a drive root, `~/.hardkas` and `~/.hardkas-ide` do not open as projects. Open or create a project inside your home folder instead.

## New project

![The new-project wizard, Blueprint step](../../apps/docs/static/img/ide/new-project.png)

The wizard has three steps: **Location**, **Blueprint** and **Setup**. **Next >** and **< Back** move between them. **Finish** works from any step; what you did not change keeps its default.

| Step | What you set |
| --- | --- |
| **Location** | **Project name** (letters, digits, `.`, `_` and `-`) and **Location**. With **Use default workspace location** on, the project goes in `hardkas-projects` in your user folder. **Create a minimal workspace (skip blueprint selection)** skips the next step: `contracts/`, `test/`, `hardkas.config.ts` and `package.json`, with no starter contract or frontend. |
| **Blueprint** | The starter contract: Covenant 1:N (with a **Ratio** from 1:2 to 1:5), Covenant 1:1, Escrow 2-of-3, Timelock, a basic SilverScript contract, or none. **Contract name** names its file in `contracts/`. Double-click a row to go straight to **Setup**. |
| **Setup** | **Contracts & SDK only**, or **Full-stack Web dApp** with a frontend in `dapp/` (React, Vue, Svelte, Next.js, vanilla TypeScript or vanilla JavaScript). **Install npm packages on finish** (`@hardkas/cli`, `@hardkas/sdk`, `@hardkas/testing`) is on by default. |

**Finish** runs `hardkas init`, writes the files, runs `npm install` (in `dapp/` too, for a frontend that needs it) and installs the SilverScript compiler. A progress view shows each step and the log; then the project opens. With **Install npm packages on finish** off, nothing is installed, the compiler included: install it later from [Getting started](#getting-started) or the [compiler panel](./editor-and-compiler.md).

**Watch out:**

- The first step downloads the HardKAS CLI with `npx`, so it needs internet the first time.
- With **Use default workspace location** off, **Location** is the parent folder: the project folder is made inside it, named after the project.
- The default `hardkas-projects` folder is created for you. Any other folder that does not exist stops **Finish**, which then offers **Create this folder and continue**.
- If `hardkas init` fails, the half-made folder is removed and you can try again with the same name. If a later step fails (an `npm install`, say), the folder stays: delete it or pick another name before trying again ("Destination already exists").

## Getting started

With no file open, the editor area shows **Getting started**: seven steps from an empty project to a contract on the chain, one button each. The ticks come from the real state of your tools, the node, the accounts and the records, not from what you clicked.

| Step | Button |
| --- | --- |
| 1. **Check the tools**: Node.js, the HardKAS CLI, silverc and kaspa-wasm, and Docker for the local node. A missing one gets a fix, such as **Install silverc**, **Get Docker** or **Use the Simulator**. | **Check again** (it checks by itself when the guide opens) |
| 2. **Start the local node**, or **Connect this project to the local node** when another project started it. The simulator has nothing to start. | **Start node** or **Connect** |
| 3. **Give the dev accounts some KAS**. The public testnet has no faucet in the IDE. | **Fund accounts** |
| 4. **Compile a SilverScript contract** | **Compile**, or **Create a contract** when the project has none |
| 5. **Deploy it on the chain** | **Open Deploy & Run** |
| 6. **Call one of its entries** | **Open Deploy & Run** |
| 7. **See it in the Covenant graph** | **Open graph** |

In a folder you have not trusted yet, step 1 waits: checking the CLI, silverc and kaspa-wasm runs the project's CLI.

The X hides the guide; the empty editor area then shows a few shortcuts and a **Show the getting-started guide** link. **Help → Getting started guide** brings it back too, and closes the open files to make room (it asks about unsaved ones).

## The workbench

![The workbench](../../apps/docs/static/img/ide/workbench.png)

| Area | What is there |
| --- | --- |
| **Title bar** (top) | Logo (Home), menus, Quick Open box, **Update** button when a release is out. |
| **Icon rail** (left) | One icon per view, in two blocks: your workspace (Explorer, Scripts, Tests), then HardKAS (Servers, Accounts, SilverScript compiler, Deploy & Run, Run history, Covenant Graph, Lineage, Index, Plugins). The bottom icons show or hide the Assistant, side bar, Outline, console and Settings. |
| **Side panel** | The view picked in the rail: Explorer, Scripts, Tests, Servers, Accounts, compiler… |
| **Editor** (centre) | File tabs and the wide views: Deploy & Run, Run history, Covenant Graph, Lineage, Index. With no file open, Getting started. |
| **Right dock** | The **Assistant**, and the **Outline** of the open file when you show it: for a `.sil` file its constructor, entries and address; for TypeScript, JavaScript, Markdown and JSON its symbols. The Outline starts hidden while the Assistant is in this column. |
| **Bottom panel** | Console, Problems, terminals and script runs: see [Console and terminal](./console-and-terminal.md). |
| **Status bar** | Project, error and warning counts, file, cursor, environment and node state, accounts, silverc, IDE and CLI versions. |

A lit rail icon is marked on its left edge when its view is in a side column, and on its right edge when it is open as a tab.

In the status bar, the environment (`simulator`, `simnet` or `testnet-10`, with a dot for the node's state) opens **Servers**, where you switch environment and start the node. The accounts (`5 accts`) open **Accounts**; hover them for the total balance. The error and warning counts open **Problems**.

### Explorer

- The header buttons: **New (Ctrl+N)…**, **New folder…**, **Refresh Explorer**, **Collapse Folders in Explorer**, and the eye, **Show hidden folders**: `node_modules`, `dist`, `coverage` and `.turbo`, read one level at a time when you open them.
- The project's own files come first; `.hardkas` and other dot-folders last. Each known folder under `.hardkas` has a short label (**artifacts**, **planned, unsigned**, **signed**, **run history**, **locks**…) and a tooltip that says what HardKAS keeps there.
- Key stores (`.hardkas/dev-accounts`, `.hardkas/backups`, `accounts.real.json`, `dev-server-token`) are listed with a lock and never opened. Copy a dev account's key from the **Accounts** view.
- A file or folder with problems shows its error or warning count.

### Moving views

Each view's header, except the Explorer's, has four buttons: **Dock left**, **Dock below the Explorer**, **Dock right (under Outline)** and **Open as a tab**. Deploy & Run opens as a tab by default; these buttons move it to a side column. The X hides a view; its rail icon brings it back. If the layout gets messy: **View → Layout → Reset panel layout**.

Right-click a tab to close others or **Detach** it into its own window. Use **Dock back** to return it.

## Command palette and search

| Keys | Opens |
| --- | --- |
| Ctrl+P | Files (type `file:line` to jump to a line) |
| Ctrl+Shift+P or Ctrl+K | Commands, including every `hardkas` command as "CLI: hardkas …" and every `package.json` script as "Script: …" |
| Ctrl+Shift+O | Symbols in the file |
| Ctrl+G | Go to line |
| Ctrl+H | Search in files (text, SilverScript or TypeScript symbols) |

With nothing typed after the `>`, the palette lists every IDE command, with the keys of those that have one.

**Watch out:** **Replace All** in the search dialog writes to disk at once, with no confirmation.

## Shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+S / Ctrl+Shift+S | Save (editor focused) / save all |
| Ctrl+Enter | Compile the open `.sil` file |
| Ctrl+B | Side bar |
| Ctrl+J or Ctrl+` | Console and terminal panel |
| Ctrl+Shift+` | New terminal |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in / out / reset |
| F5, F9, F10, F11 | [Debug tests](./tests-and-debugging.md) |

F5 only debugs when a test file is open; elsewhere the window may reload, so save first.

**File → New** (Ctrl+N) creates files from templates (contract, covenant, test suite…). It overwrites a file with the same name without asking.
