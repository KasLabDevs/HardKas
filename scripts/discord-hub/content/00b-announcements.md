---
channel: announcements
sources:
  - README.md
  - CHANGELOG.md
  - docs/release/1.0.0-notes.md
  - docs/status/versioning.md
---
# 📣 HardKAS Hub — Official Announcements (v{{version}})

Welcome to **HardKAS Hub**! Documentation channels in this server stay synchronized with [HardKas]({{repoUrl}}) and [hardkas.dev/docs]({{docsUrl}}).

**Current Baseline: `{{version}}` (First Stable Release)**
• **npm:** [`@hardkas/cli@{{version}}`]({{npmCliUrl}}) & [`@hardkas/sdk@{{version}}`]({{npmSdkUrl}}) — 18 coordinated packages (`latest` & `next` tags).
• **Docs & Site:** {{siteUrl}} · {{docsUrl}}
• **Desktop Workbench:** [HardKAS IDE]({{ideRepoUrl}}) ({{ideSiteUrl}})
• **Mainnet Policy:** `BLOCKED_BY_POLICY` — mainnet stays locked down (no connection, no signing, no broadcast).

Check **📢 #releases** for detailed release notes and **🚀 #quickstart** to start building.

<!-- embed -->
# 🎉 HardKAS {{version}} is Out — First Stable Release!

**HardKAS {{version}}** is here: the first stable release of our open-source, local-first development framework for **Kaspa L1**!

**🚀 What's in `1.0.0`**
• **Stable Core Boundaries:** content-addressed artifact identity (`hashVersion: 5`), canonical hashing, `.hardkas/localnet.json` simulated ledger, `plan → inspect/verify → sign → send/simulate → receipt → replay`, and the Toccata v2 Docker simnet baseline (`rusty-kaspad v2.1.0` + `silverc v1.0.0`).
• **Streamlined Package Set (22 → 18 packages):** `@hardkas/escrow` folded into `@hardkas/sdk`, `@hardkas/jobs` into `@hardkas/toolkit`, `@hardkas/sessions` into `@hardkas/core`, and `@hardkas/node-orchestrator` into `@hardkas/node-runner`.
• **272 CLI Commands (`53` groups):** multi-recipient single-tx (`tx batch --one-transaction`, up to ~193 recipients), ECDSA spends (`--ecdsa`), CLTV absolute lock times (`--lock-time-daa` / `--lock-time-ms`), localnet treasury seeding (`localnet seed`), `tx send --wait`, `watch` & `history`.
• **HardKAS IDE & AI Workflows:** dedicated desktop workbench ([HardKasIDE]({{ideRepoUrl}}): SilverScript editor & linters, 6-tab Deploy & Run with Covenants/Escrow/KCC20/ZK, Covenant Graph, SQL Index, live Explorer/Watch, Test Debugger, OpenCode Assistant & MCP server) + official docs portal ([hardkas.dev]({{siteUrl}})) + AI maps ([llms.txt]({{siteUrl}}/llms.txt)).
• **Experimental Programmable L1 Suite:** Testnet-10 opt-in, browser wallets (`KasWare`, `Kastle`, `Kaspire`), BIP39 HD wallets (`wallet hd`), v2 escrows, 1:N / N:M covenants (`covenant start|advance`), KCC-20 tokens, `silver test --on-node`, and RISC Zero Groth16 ZK locks.
• **Hardened Security:** strict node network identification (`NODE_NETWORK_UNKNOWN`), pre-connect address checks (`ADDRESS_NETWORK_MISMATCH`), bounded Docker probes (`20s`), and permanent mainnet safeguards.

**⚡ Try `1.0.0` (Node.js 24.22.1)**
```bash
npx @hardkas/cli@1.0.0 init my-kaspa-app
cd my-kaspa-app && npm install && npx hardkas doctor
```
📄 [1.0.0 Release Notes](repo:docs/release/1.0.0-notes.md) · [Web Docs]({{docsUrl}}/release/1.0.0-notes/) · [GitHub]({{repoUrl}})
