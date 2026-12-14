---
channel: hardkas-ide
sources:
  - README.md
  - docs/ide/index.md
  - docs/ide/install.md
  - docs/ide/projects-and-workbench.md
  - docs/ide/editor-and-compiler.md
  - docs/ide/deploy-and-run.md
  - docs/ide/local-node-and-accounts.md
  - docs/ide/artifacts-and-index.md
  - docs/ide/covenant-graph.md
  - docs/ide/tests-and-debugging.md
  - docs/ide/console-and-terminal.md
  - docs/ide/assistant.md
  - docs/ide/plugins-and-vsx.md
  - docs/ide/settings-and-updates.md
---
# 🖥️ HardKAS IDE — Workbench & Downloads
<!-- image: apps/docs/static/img/ide/workbench.png -->

**[HardKAS IDE]({{ideRepoUrl}})** is the cross-platform desktop workbench (Tauri + React + Monaco + local Hono server on `127.0.0.1:7421`) built directly on `@hardkas/cli` and `.hardkas/`.

🌐 **Overview & Docs:** {{ideSiteUrl}} · {{docsUrl}}/ide/ · 💻 [GitHub (`HardKasIDE`)]({{ideRepoUrl}})
📦 **Installers:** Windows (`HardKas-IDE-setup.exe`) · macOS (`.dmg`) · Linux (`.AppImage` / `.deb`) — requires Node.js `24.22.1` + `npm` on `PATH` (Docker Desktop for local simnet). Works offline.

**Workbench Highlights**
• **7-Step Getting Started Guide** in the empty editor area: check tools → start node → fund → compile → deploy → call → graph.
• **Two-Block Rail:** Workspace (`Explorer`, `Scripts`, `Tests`) + HardKAS (`Servers`, `Accounts`, `Compiler`, `Deploy & Run`, `Run History`, `Covenant Graph`, `Lineage`, `Index`, `Plugins`).
• **Environment Bar:** switch between **Simulator**, **Local node (simnet)**, and **Public testnet (`testnet-10`)**.

📖 [IDE Overview](repo:docs/ide/index.md) · [Install & First Start](repo:docs/ide/install.md)

<!-- embed -->
# 📁 Home, New Project Wizard & Folder Trust
<!-- image: apps/docs/static/img/ide/new-project.png -->

• **Home & Recents:** open any `hardkas.config.ts` folder or jump back into your last 12 projects.
• **New Project Wizard:** scaffold contracts/scripts/tests or a **full-stack `dapp/`** frontend (**React, Vue, Svelte, Next.js, or vanilla**), auto-install `@hardkas/cli`, `@hardkas/sdk`, `@hardkas/testing`, and pick a starter covenant blueprint (`1:1`, `1:N`, `Escrow 2-of-3`, `Timelock`, `Basic`).
• **Folder Trust & Secret Protection:** untrusted folders open in restricted mode; keystores, `accounts.real.json`, `.env`, and tokens are locked from deletion and AI/plugin reads.

📖 [Projects and Workbench](repo:docs/ide/projects-and-workbench.md) · [Web Docs]({{docsUrl}}/ide/projects-and-workbench/)

<!-- embed -->
# 🧩 Editor, Linters, Problems, Scripts & Compiler
<!-- image: apps/docs/static/img/ide/compiler.png -->

• **Monaco Editor:** SilverScript (`.sil`) syntax highlighting, snippets, Outline, breadcrumbs, and live `silverc` checks.
• **SilverScript & HardKAS Linters + Problems Panel** *(IDE 0.4 line)*: workspace-wide diagnostics aggregating SilverScript, `*.constructor-args.json` / HardKAS checks, TypeScript (with project IntelliSense), JSX, CSS, and HTML with quick fixes.
• **Scripts Panel:** discovers `package.json` scripts across monorepo packages with one-click Play/Stop, clickable `localhost` links, and automatic `vitest` routing.
• **Compiler Panel:** compile `.sil` → `silverCompile-*.json`, plus **Audit Contract**, **Preflight**, **Fuzz Inputs**, and **Silver Doctor**.

📖 [Editor and Compiler](repo:docs/ide/editor-and-compiler.md) · [Web Docs]({{docsUrl}}/ide/editor-and-compiler/)

<!-- embed -->
# 💸 Deploy & Run — Payments & Transaction Cards
<!-- image: apps/docs/static/img/ide/deploy-run.png -->

**Deploy & Run** opens as a 6-tab panel in the editor area driving real `hardkas <cmd> --json` commands:

• **Payments Tab:** run `Plan → Sign → Send` in one flow or step by step to inspect each JSON artifact before signing.
• **Transaction Cards:** built-in forms for `tx receipt`, `tx verify`, `tx profile`, `tx compare`, `tx status`, and PSKT checks.
• **No hidden prompts or key exposure:** reads and checks are labeled clearly; encrypted accounts refuse silent signing and show the exact terminal command.

📖 [Deploy & Run](repo:docs/ide/deploy-and-run.md) · [Web Docs]({{docsUrl}}/ide/deploy-and-run/)

<!-- embed -->
# 📜 Deploy & Run — SilverScript, Covenants, Escrow, KCC-20 & ZK
<!-- image: apps/docs/static/img/ide/deploy-run-contracts.png -->

The remaining 5 tabs of **Deploy & Run** cover Kaspa's full programmable stack:
• **SilverScript:** deploy contracts, call entries (`spend`), `silver inspect`/`verify`/`test`, `silver engine` & multisig drafts (`prepare`/`combine`/`finalize`), plus TypeScript bindings generation (`contracts/<Name>.ts`).
• **Covenants:** 1:1 genesis/transition + multi-shape **`silver covenant start` & `advance`** (`1:N`, `N:M`, termination) & on-node `inspect`.
• **Escrow:** full `hardkas escrow` v2 lifecycle (`create`, `fund`, `status`, `prepare`, `sign`, `release`, `reconcile`) on simnet.
• **KCC20:** `kcc20 deploy|transfer|balance` (experimental) + off-chain `encode-state`/`decode-state`/`check` & `kcc dispatch`/`template-hash`.
• **ZK:** `zk capabilities`, `zk toccata rules`, `zk proof inspect/verify/verify-math`, `zk corpus verify`, `build-scripts`, `verify-receipt`.

📖 [Deploy & Run](repo:docs/ide/deploy-and-run.md)

<!-- embed -->
# 🕸️ Covenant Graph — Visual Lineage & On-Node Checks
<!-- image: apps/docs/static/img/ide/covenant-graph.png -->

Visualizes the complete lifecycle of any compiled SilverScript contract from `.hardkas/artifacts/silver`:
• **Deploys** (left) → **P2SH Covenant** (center) → **Entries** → **Spends** (right).
• **Node Inspector:** click any node to inspect its address, locking script, constructor args, entries, and JSON record.
• **Check on Node:** queries the local `rusty-kaspad` node and badges every output as **`on chain`**, **`spent`**, **`spent on chain`**, or **`Without a record`** (dashed).

📖 [Covenant Graph](repo:docs/ide/covenant-graph.md) · [Web Docs]({{docsUrl}}/ide/covenant-graph/)

<!-- embed -->
# 🐳 Servers, Local Node, Auto-Mining & Live Explorer
<!-- image: apps/docs/static/img/ide/servers.png -->

• **Local Node (`rusty-kaspad v2.1.0`):** Start, Stop, Restart, and **Reset from scratch** (automatically backs up dev keys & `accounts.real.json` to `.hardkas/backups/`).
• **Auto-Mining:** mines a block burst automatically whenever a `--wait` command needs confirmation, plus manual **Mine blocks now / Keep mining / Stop miner** controls.
• **Live Explorer:** monitors **Chain** (DAA score, tips, sync), **Blocks** (`route is full` alerts), **Mempool**, **UTXOs**, **History tab** (`hardkas history`), and **Live UTXO Watch** (`hardkas watch <address>`).

📖 [Local Node & Accounts](repo:docs/ide/local-node-and-accounts.md) · [Web Docs]({{docsUrl}}/ide/local-node-and-accounts/)

<!-- embed -->
# 👥 Accounts, Balances & KasWare Helper
<!-- image: apps/docs/static/img/ide/accounts.png -->

• Manage dev accounts (`alice` … `erin`) and custom localnet accounts (`hardkas localnet account create`) with live balances and one-click **Fund 100 KAS** / **Fund all**.
• **Safe Defaults:** private keys stay hidden behind confirmation dialogs and are only accessible for local simnet dev keys (never testnet keys).
• **KasWare Card:** displays the exact network parameters (wRPC, gRPC, address prefix) to connect KasWare to your local simnet.

📖 [Local Node & Accounts](repo:docs/ide/local-node-and-accounts.md)

<!-- embed -->
# 🗂️ Run History & Artifacts Explorer
<!-- image: apps/docs/static/img/ide/artifacts.png -->

• **Run History:** readable timeline of every payment, deploy, and contract call with amounts, fees, change, and status.
• **Artifacts Panel:** browse every immutable artifact under `.hardkas/artifacts/` (plans, signed tx, receipts, submissions, SilverScript records), filter by kind, open raw JSON, and run **`Replay verify`** (via `hardkas dev`).

📖 [Artifacts, History & Index](repo:docs/ide/artifacts-and-index.md) · [Web Docs]({{docsUrl}}/ide/artifacts-and-index/)

<!-- embed -->
# 🧬 Artifact Lineage (Timeline & Flow)
<!-- image: apps/docs/static/img/ide/lineage.png -->

Trace the causal chain connecting every step (`plan → signed → receipt` / `submission`):
• **Timeline View:** row-by-row artifact progression with colored lanes.
• **Flow View:** interactive dependency graph with full JSON inspection and **`Replay verify`**.

📖 [Artifacts, History & Index](repo:docs/ide/artifacts-and-index.md)

<!-- embed -->
# 🔍 Index View — Read-Only SQL & Integrity Diagnostics
<!-- image: apps/docs/static/img/ide/index.png -->

Query HardKAS's SQLite projection (`.hardkas/store.db`) directly from the IDE:
• **Overview & Artifacts:** counts, charts, searchable artifact table, side-by-side artifact diff, **Sync** & **Rebuild**.
• **Transactions:** look up any `txId` (`hardkas explain --tx`) to inspect its plan, signature, receipt, and events.
• **SQL Tab:** run read-only `SELECT` queries (up to 500 rows, `Ctrl+Enter`).
• **Problems Tab:** one-click **Run all checks** (`doctor`, `verify`, broken lineage, replay diffs).

📖 [Artifacts, History & Index](repo:docs/ide/artifacts-and-index.md)

<!-- embed -->
# 🧪 Tests & Debugging (Vitest + SilverScript)
<!-- image: apps/docs/static/img/ide/tests.png -->

• **Live Vitest Runner:** watches tests stream live as they run; double-click any failure to jump to the line or click **Fix with AI**.
• **Node Test Debugger:** set breakpoints (`F9`), start/continue (`F5`), step over/into/out (`F10`/`F11`/`Shift+F11`), inspect call stacks, variables, and watch expressions.
• **SilverScript Source Debugger:** step line-by-line through contract entries (locals, stack, eval) using a local `cli-debugger` build.

📖 [Tests and Debugging](repo:docs/ide/tests-and-debugging.md) · [Web Docs]({{docsUrl}}/ide/tests-and-debugging/)

<!-- embed -->
# 💻 Console (`hardkas ›`) & PTY Terminals
<!-- image: apps/docs/static/img/ide/console.png -->

• **Console:** logs every `hardkas` CLI command the IDE executes with expandable JSON outputs and hover **Fix with AI** on errors, plus an interactive **`hardkas ›`** prompt.
• **Terminals:** real PTY shells inside your project folder (PowerShell on Windows, `$SHELL` on macOS/Linux, or `HARDKAS_IDE_SHELL`).

📖 [Console and Terminal](repo:docs/ide/console-and-terminal.md) · [Web Docs]({{docsUrl}}/ide/console-and-terminal/)

<!-- embed -->
# 🤖 Built-In Assistant & MCP Server
<!-- image: apps/docs/static/img/ide/assistant-consent.png -->

• **Chat & Agent Modes:** **OpenCode** (free hosted models, off until consented) or your own **Anthropic (Claude)** / **OpenAI-compatible** (e.g. Ollama) API key stored in your OS Credential Manager.
• **Approval & Secret Guard:** edits, shell commands, and non-read-only tools ask before running; keystores, `accounts.real.json`, tokens, and `.env` are always blocked.
• **MCP Server (`packages/mcp-server`):** exposes compile, node, funding, deploy, and query tools to Claude Code / Cursor without ever returning private keys.

📖 [Assistant](repo:docs/ide/assistant.md) · [Web Docs]({{docsUrl}}/ide/assistant/)

<!-- embed -->
# 🔌 Plugins, Open VSX Themes & Headless Dev Server
<!-- image: apps/docs/static/img/ide/plugins-vsx.png -->

• **Sandboxed IDE Plugins:** install from manifest URL, npm, or manual form with granular permission prompts.
• **Open VSX Extensions:** browse and apply VS Code color themes (including full-workbench recoloring), TextMate grammars, and snippets.
• **Update Checker:** checks `KasLabDevs/HardKasIDE` releases & `@hardkas/cli` npm tags automatically without overwriting anything silently.
• **Headless Dev Server (CLI):** `npx hardkas dev` (`:7420`), `npx hardkas dev --headless` (`/wallet-probe`), `npx hardkas up --json`.

📖 [Plugins & Extensions](repo:docs/ide/plugins-and-vsx.md) · [Settings & Updates](repo:docs/ide/settings-and-updates.md)
