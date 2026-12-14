---
channel: releases
generated: latest-release
sources:
  - CHANGELOG.md
  - docs/release/1.0.0-notes.md
  - docs/status/versioning.md
---
# 📢 HardKAS Releases

New releases published on [GitHub Releases]({{repoUrl}}/releases) and [npm (`@hardkas/cli`)]({{npmCliUrl}}) are tracked here.

🌐 **Docs:** {{docsUrl}}/help/ · 📜 **Full Changelog:** [CHANGELOG.md](repo:CHANGELOG.md)

<!-- embed -->
# 📦 Release Line Summary (0.13 → {{version}})

Between the `0.13.0` release candidates and **`1.0.0`**, HardKAS matured into a stable local-first Kaspa L1 release:
• **0.13.0-rc.1:** Execution Contract `(mode, domain, network)`, Toccata v2 localnet baseline, SilverScript P2SH & 1:1 covenants, mainnet total lockdown.
• **0.13.0-rc.2:** Localnet treasury seeding (`localnet seed`), digest-pinned `kaspad` enforcement, bounded `localnet fund`, non-expiring evidence, RISC Zero verifier parameter pinning.
• **0.13.0-rc.3:** Multi-recipient single-tx (`--one-transaction`), ECDSA spends (`--ecdsa`), CLTV lock times, BIP39 HD wallets (`wallet hd`), v2 escrows (`escrow`), 1:N/N:M covenants, KCC-20 tokens, browser wallets (`KasWare`/`Kastle`/`Kaspire`), `watch`/`history`, `silver test --on-node`, `zk toccata spend`.
• **{{version}} (Stable):** Consolidated from **22 → 18** published npm packages, strict pre-connect network/address guards, bounded 20s Docker probes, line-by-line docs parity, and `hardkas up --json`.

📖 [Version Guarantees](repo:docs/status/versioning.md) · [1.0.0 Notes](repo:docs/release/1.0.0-notes.md) · [0.13.0-rc.3 Notes](repo:docs/release/0.13.0-rc.3-notes.md)
