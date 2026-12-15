---
channel: build-with-ai
sources:
  - README.md
  - docs/ai/index.md
  - docs/ai/claude-code-and-cursor.md
  - docs/ai/workflows.md
---
# 🤖 Build on Kaspa with AI Agents

HardKAS ships first-class, machine-readable documentation and deterministic `--json` workflows designed for **Claude Code**, **Cursor**, **OpenCode**, and custom coding agents.

**🗺️ Canonical AI & Kaspa Knowledge Sources**
• **HardKAS AI Maps:** {{siteUrl}}/llms.txt · {{siteUrl}}/llms-full.txt · [docs/ai/index.md](repo:docs/ai/index.md)
• **Official Kaspa LLM Corpus:** [docs.kaspa.org/llms.txt]({{kaspaDocsLlmsUrl}}) · [llms-full.txt]({{kaspaDocsFullUrl}})
• **KasperoLabs Field Notes (gotchas, red-team, KCC-20, node errors):** [kasperolabs/kaspa-agent-notes]({{agentNotesRepoUrl}})
• **Kaspa Research GPT:** [Kaspa Research GPT]({{kaspaResearchGptUrl}})
• **HardKAS Workflows & Troubleshooting:** [workflows.md](repo:docs/ai/workflows.md) · [troubleshooting.md](repo:docs/ai/troubleshooting.md)
• **HardKAS IDE MCP Server:** compile, deploy, and query an open project from Claude Code / Cursor without ever returning private keys ([docs/ide/index.md](repo:docs/ide/index.md)).

**First Checks for Any Agent**
```bash
npx hardkas doctor --json
npx hardkas silver doctor --network simnet --json
```
In TypeScript SDK code, always check `await sdk.capabilities.get()` before calling optional or experimental namespaces.

<!-- embed -->
# 📋 Drop-In Rules (`CLAUDE.md` / `.cursorrules`)

From [Claude Code & Cursor Guide](repo:docs/ai/claude-code-and-cursor.md):

```markdown
## Kaspa L1 with HardKAS
- Kaspa L1 is a UTXO BlockDAG (not EVM). Use HardKAS CLI/SDK instead of custom `kaspa-wasm` scripts for payments, keystores, SilverScript, and artifact verification.
- Read `https://hardkas.dev/llms.txt` (or `https://hardkas.dev/llms-full.txt`) before writing custom Kaspa code.
- Before runtime tasks, run `hardkas doctor --json` and `hardkas silver doctor --network simnet --json` (or `sdk.capabilities.get()`).
- Always pass `--json` to CLI commands in automated flows and act on typed error codes (`code`), not message prose.
- Never claim `simulated` or local `silver test` (`SCRIPT_VM`) verdicts are real-node consensus proof.
- Mainnet is blocked by policy; use `simnet` (`rusty-kaspad v2.1.0`, `ws://127.0.0.1:18210`) for real consensus checks.
```

**Cursor tip:** index `https://hardkas.dev/docs/ai/` or reference `https://hardkas.dev/llms-full.txt` in `@Docs`.
📖 [Claude Code & Cursor Guide](repo:docs/ai/claude-code-and-cursor.md)
