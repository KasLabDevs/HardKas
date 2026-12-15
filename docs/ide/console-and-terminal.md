---
title: Console and terminal
description: The HardKAS IDE bottom panel. The Console logs the IDE's hardkas commands, Problems lists what the checks found, and terminals and scripts run in the project.
---

# Console and terminal

The bottom panel has the **Console**, **Problems** and **Terminal** tabs. A **Search** tab appears there after a search. Show or hide the panel with **Ctrl+J** or **Ctrl+`**, or the rail button.

## Console

![The Console after a compile](../../apps/docs/static/img/ide/console.png)

The Console is the IDE's log. The `hardkas` commands the IDE runs appear there with their output, so you can see what a button really did. Some reads run quietly and are not logged: balances, node status, account lists and the like.

- Warnings and errors are colored. JSON results show as a line you click to expand.
- On an error line, **Fix with AI** (shown on hover) hands the error to the [assistant's agent](./assistant.md).
- The eraser button, `clear`, or **Terminal → Clear console** empties it.

### Running your own commands

At the **hardkas ›** prompt, type a HardKAS command without the word `hardkas`, for example `status --json` or `accounts list --json`, and press Enter. Up and Down go through the last 50 commands. Double or single quotes keep an argument with spaces together.

The Console only runs `hardkas` commands, from the project folder, and only in a folder you have trusted. For anything else, use a terminal.

## Problems

**Problems** lists what the checks found in the project: SilverScript (the IDE's checks and the compiler's), TypeScript and JavaScript, the HardKAS checks, and errors in open JSON, CSS or HTML files. See [Editor and compiler](./editor-and-compiler.md#the-editor) for where they come from. The tab shows the counts, for example **Problems (2E · 1W)**, and the counts in the status bar open it.

| Part | What it does |
| --- | --- |
| **All** and the error and warning buttons | Show every problem, or only errors, or only warnings. |
| **Workspace** / **Current file** | Every file, or only the open one. |
| Filter box | Keeps the rows that match a text, a file name or a code (`TS2304`, `checkSig`…). |
| A row | Opens the file at that line. |
| **Fix** | Applies the fix the check suggests, where there is one. |

**Watch out:** **Fix** writes the file to disk at once, with any unsaved edits in it.

## Terminals

![A terminal in the project folder, with the Terminals list on the right](../../apps/docs/static/img/ide/terminal.png)

The terminals are real shells, opened in the project folder, with the project's `node_modules/.bin` on the `PATH`:

- **Windows:** PowerShell, started with `-NoLogo -ExecutionPolicy Bypass`, so local scripts run in it.
- **macOS and Linux:** your `$SHELL`, or `/bin/bash`, as a login shell.
- Set the `HARDKAS_IDE_SHELL` environment variable to use another shell.

Open one with **Terminal → New terminal** (Ctrl+Shift+`) or the **+** button. A list on the right lets you switch, rename (double-click or F2) and close them. A shell's tab closes when the shell exits. Links printed in a terminal are clickable.

**Watch out:** terminals belong to the IDE. Closing the app ends them, and anything still running in them stops.

## Scripts

The **Scripts** view (in the rail, under the Explorer) lists the `scripts` of the project's `package.json` files: the root one and those in sub-folders such as `dapp/`. Each runs with the package manager its folder uses (npm, pnpm, yarn or bun).

- The play button runs `<manager> run <script>` in a terminal tab of its own, named after the script. While it runs, the tab has **Stop**; once it ends, it says how (`exited 0`, `exit 1`, `stopped`) and offers **Re-run**.
- Local addresses the script prints, such as `http://localhost:5173`, become `:5173` links that open in your browser.
- **Stop all** stops every running script. A script that is already running is not started twice: its tab comes to the front.
- A test script that runs vitest goes to the [Tests view](./tests-and-debugging.md) instead.
- The command palette lists every script as "Script: …".

Scripts only run in a folder you have trusted.
