---
channel: welcome-and-rules
sources:
  - README.md
  - SECURITY.md
  - CONTRIBUTING.md
---
# 👋 Welcome to HardKAS Hub (v{{version}})

Welcome to the official developer community and interactive documentation hub for **HardKAS {{version}}** — the open-source, local-first development framework for **Kaspa L1** (CLI, TypeScript SDK, and Visual IDE).

🌐 **Website:** {{siteUrl}} · 📚 **Docs:** {{docsUrl}} · 💻 **GitHub:** {{repoUrl}}

**🧭 Where to Start**
• **📌 #what-is-hardkas** — What HardKAS solves, Hardhat/Foundry comparison, and release guarantees.
• **🚀 #quickstart** — Install `@hardkas/cli@{{version}}` & `@hardkas/sdk@{{version}}` and run your first transaction in 5 minutes.
• **🧪 #simnet-testnet** — Spin up a `rusty-kaspad` v2.1.0 simnet node, seed accounts, or opt into Testnet-10 & browser wallets.
• **🧩 #silverscript-covenants** — Compile (`silverc v1.0.0`), deploy & spend P2SH contracts, Toccata covenants, KCC-20, and ZK locks.
• **🔍 #verify-your-tx** — Artifacts, identifiers (`contentHash`, `artifactId`, `txId`), verification levels & offline replay.
• **🖥️ #hardkas-ide** — Desktop workbench with SilverScript editor, Covenant Graph, Deploy & Run & MCP server.
• **🤖 #build-with-ai** — `llms.txt`, Claude Code & Cursor guides, and verified agent workflows.
• **💻 #cli-commands** & **📚 #documentation** — Full CLI reference ({{cliCommandCount}} commands across {{cliGroupCount}} groups) & docs map.

<!-- embed -->
# 📜 Community Rules & Security Notice

**1. Build on Evidence, Not Hype**
HardKAS is an engineering community focused on Kaspa L1 development. Keep discussions technical, constructive, and grounded in reproducible artifacts.

**2. Use the Right Channel**
• Questions & general dev chat → **💬 #general**
• Instant AI & docs Q&A by language → **🤖 ASK AI** (**🇬🇧 #english**, **🇪🇸 #español**, **🇵🇹 #português**, **🇫🇷 #français**, **🇩🇪 #deutsch**, **🇨🇳 #中文**, **🇯🇵 #日本語**)
• Show what you are building → **🛠️ #showcase-and-labs**
• Reproducible bugs → **🐛 #bug-reports** (include `npx hardkas doctor` output and typed error codes)
• Feature proposals → **🗳️ #feature-requests** (must originate from a real application requirement)

**3. 🔐 Strict Security Rules**
• **NEVER** share private keys, BIP39 seed phrases, passwords, keystores, or `.hardkas/accounts.real.json`.
• **No team member or moderator will ever DM you first**, offer support via DMs, or ask you to run unverified binaries.
• HardKAS `{{version}}` has **mainnet locked down by policy** (`MAINNET_CONNECTION_DISABLED`, `MAINNET_SIGNING_DISABLED`, `MAINNET_BROADCAST_DISABLED`). Do not use HardKAS as a production mainnet wallet.
• Report security vulnerabilities privately following [SECURITY.md](repo:SECURITY.md) — never in public channels.
