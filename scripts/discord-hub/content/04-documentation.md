---
channel: documentation
sources:
  - docs/README.md
  - apps/docs/sidebars.ts
---
# 📚 Documentation Map (v{{version}})

Synced with [`docs/`](repo:docs/README.md) and published live at **[hardkas.dev/docs]({{docsUrl}})**.

**🟢 Install & Start**
• [Installation](repo:docs/start/installation.md) · [Install and Init](repo:docs/start/install-and-init.md) · [Configuration](repo:docs/start/configuration.md)
• [5-Minute Quickstart](repo:docs/start/quickstart.md) · [Your First Transaction](repo:docs/start/first-transaction.md) · [First Scenario](repo:docs/start/first-scenario.md)
• [Testnet-10 (experimental)](repo:docs/start/testnet-10.md) · [Browser Wallets (experimental)](repo:docs/start/browser-wallets.md)

**🛤️ The Real-Node Path, in Order**
[Build on your own simnet](repo:docs/start/build-on-simnet.md) → [Run your own simnet node](repo:docs/start/simnet-node.md) → [Quickstart: a real transaction](repo:docs/start/quickstart-simnet.md) → [SilverScript and covenants](repo:docs/start/silverscript-covenants.md) → [Reading receipts and verification levels](repo:docs/start/receipts-and-levels.md) → [What works in this release](repo:docs/start/what-works.md) → [Common errors and recovery](repo:docs/start/common-errors.md)

**🤖 AI & 🖥️ IDE**
• [Build on Kaspa with AI](repo:docs/ai/index.md) ([workflows](repo:docs/ai/workflows.md) · [Claude Code & Cursor](repo:docs/ai/claude-code-and-cursor.md) · [AI Troubleshooting](repo:docs/ai/troubleshooting.md))
• [HardKAS IDE](repo:docs/ide/index.md) ([install](repo:docs/ide/install.md) · [workbench](repo:docs/ide/projects-and-workbench.md) · [editor & compiler](repo:docs/ide/editor-and-compiler.md) · [deploy & run](repo:docs/ide/deploy-and-run.md) · [node & accounts](repo:docs/ide/local-node-and-accounts.md) · [artifacts & SQL](repo:docs/ide/artifacts-and-index.md) · [covenant graph](repo:docs/ide/covenant-graph.md) · [tests & debugger](repo:docs/ide/tests-and-debugging.md) · [assistant](repo:docs/ide/assistant.md) · [plugins & VSX](repo:docs/ide/plugins-and-vsx.md))

<!-- embed -->
# 🧠 Core Concepts & Execution Contract

• [Why HardKAS](repo:docs/concepts/why-hardkas.md) · [HardKAS vs kaspa-wasm](repo:docs/concepts/hardkas-vs-kaspa-wasm.md) · [Kaspa L1 Framework](repo:docs/concepts/kaspa-l1-development-framework.md)
• [Transaction Lifecycle](repo:docs/concepts/transaction-lifecycle.md) · [Execution Worlds](repo:docs/concepts/execution-worlds.md) · [Artifact Lifecycle](repo:docs/concepts/artifact-lifecycle.md)
• [Artifacts and Evidence](repo:docs/concepts/artifacts-and-evidence.md) · [Correct vs Incorrect Flows](repo:docs/concepts/correct-vs-incorrect-flows.md)
• [Security Model](repo:docs/concepts/security-model.md) · [Accounts & Wallets](repo:docs/concepts/accounts.md) · [Toolkit Layer](repo:docs/concepts/toolkit-layer.md)
• [Kaspa Node](repo:docs/concepts/kaspa-node.md) · [Localnet and Boundaries](repo:docs/concepts/localnet-and-boundaries.md) · [Kaspa Tools & Ecosystem](repo:docs/concepts/kaspa-developer-tools-and-ecosystem.md)
• **Layer 2, vProgs & PSKT:** [L2 Boundaries](repo:docs/concepts/layer-2/boundaries.md) · [What is vProgs?](repo:docs/concepts/vprogs/what-is-vprogs.md) · [vProgs Architecture](repo:docs/concepts/vprogs/architecture.md) · [PSKT (not in build)](repo:docs/concepts/pskt/index.md)

**The Execution Contract** `(mode, domain, network)`:
```ts
{ mode: "simulator", domain: "kaspa-l1", network: "simulated" } // in-memory simulated ledger
{ mode: "localnet",  domain: "kaspa-l1", network: "simnet" }    // real rusty-kaspad in Docker
{ mode: "rpc",       domain: "kaspa-l1", network: "testnet-10" }// explicit opt-in RPC target
```
HardKAS never infers execution mode from an account name or network string; `artifact.execution`, `account`, and `receipt.execution` must agree with `target.execution`.

<!-- embed -->
# 🛠️ Guides & Tutorials

• **CLI & SDK:** [CLI Guide](repo:docs/guides/cli.md) · [SDK Guide](repo:docs/guides/sdk.md) · [SDK README](repo:packages/sdk/README.md) · [Hardhat for Kaspa](repo:docs/guides/hardhat-for-kaspa.md)
• **Accounts & Tx:** [Accounts](repo:docs/guides/accounts.md) · [Plan, Sign & Send](repo:docs/guides/transactions/plan-sign-send.md) · [Fees & Mass](repo:docs/guides/transactions/fees-and-mass.md) · [Consolidation](repo:docs/guides/large-wallet-consolidation.md) · [Wallet UTXOs](repo:docs/guides/wallet-utxos.md) · [SDK Wallet](repo:docs/guides/sdk-wallet.md)
• **SilverScript & ZK:** [Covenants Index](repo:docs/guides/silverscript-covenants/index.md) · [Compile & Verify](repo:docs/guides/silverscript-covenants/compile-and-verify.md) · [Covenant Model](repo:docs/guides/silverscript-covenants/covenant-model.md) · [Tx v1 & Compute Budget](repo:docs/guides/silverscript-covenants/tx-v1-and-compute-budget.md) · [Genesis & Transition](repo:docs/guides/silverscript-covenants/covenant-genesis-and-transition.md) · [ZK L1 Verification](repo:docs/guides/zk-l1-verification-and-settlement.md)
• **Testing & Evidence:** [Your First Test](repo:docs/guides/your-first-test.md) · [Testing Covenants](repo:docs/guides/testing-kaspa-covenants.md) · [Tasks](repo:docs/guides/tasks.md) · [Plugins](repo:docs/guides/plugins.md) · [Artifact Auditing](repo:docs/guides/artifact-auditing.md) · [Replay Verification](repo:docs/guides/replay-verification.md) · [Query Store](repo:docs/guides/query-store.md)
• **Ops & Debug:** [Debugging](repo:docs/guides/debugging.md) · [Runtime & Docker](repo:docs/guides/runtime-docker.md) · [Operator Commands](repo:docs/guides/operator-commands.md) · [Telemetry](repo:docs/guides/telemetry.md) · [Snapshot & Time Travel](repo:docs/guides/snapshot-time-travel.md) · [Chaos Engine](repo:docs/guides/chaos-engine.md) · [DAG Simulation](repo:docs/guides/dag-simulation.md)
• **Builder Lab Tutorials:** [Wallet App](repo:docs/tutorials/wallet-app.md) · [Merchant Checkout](repo:docs/tutorials/merchant-checkout.md) · [Payment Service](repo:docs/tutorials/payment-service.md) · [Full Stack Demo](repo:docs/tutorials/full-stack-demo.md)

<!-- embed -->
# 📖 Reference, Status & Help

• **Reference:** [CLI Reference](repo:docs/reference/cli.md) · [Web CLI]({{docsUrl}}/reference/cli/) · [Web SDK]({{docsUrl}}/reference/sdk/generated/) · [Artifact Schema](repo:docs/reference/artifact-schema.md) · [Errors](repo:docs/reference/errors.md) · [KCC-1/2/20](repo:docs/reference/kcc.md)
• **Status & Claims:** [Release Claims (generated)](repo:docs/status/claims.generated.md) · [Version Guarantees](repo:docs/status/versioning.md) · [Capability Matrix](repo:docs/status/capability-matrix.md) · [Covenants Status](repo:docs/status/covenants-status.md) · [Tx v1 Status](repo:docs/status/tx-v1-status.md) · [Limitations](repo:docs/status/limitations.md)
• **Help & Releases:** [FAQ](repo:docs/help/faq.md) · [Troubleshooting](repo:docs/guides/troubleshooting.md) · [1.0.0 Release Notes](repo:docs/release/1.0.0-notes.md) · [Migrating 0.12 → 0.13](repo:docs/migrations/0.12-to-0.13.md)
