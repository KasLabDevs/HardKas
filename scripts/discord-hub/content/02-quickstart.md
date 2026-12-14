---
channel: quickstart
sources:
  - docs/start/quickstart.md
  - docs/start/installation.md
  - README.md
---
# 🚀 5-Minute Quickstart (v{{version}})

**Prerequisites**
• **Node.js 24.22.1 exact** (`hardkas doctor` passes on `24.22.1`, warns on another `24.x`, and fails on any other major line).
• npm (or pnpm/yarn).
• Docker **only** for running a real local simnet node (not needed for this simulated quickstart).

**1️⃣ Create & Initialize a Workspace**
```bash
npx @hardkas/cli@{{version}} init my-kaspa-app
cd my-kaspa-app
npm install
```
Or install into an existing ES-module project (`"type": "module"` in `package.json`):
```bash
npm install @hardkas/sdk@{{version}}
npm install --save-dev @hardkas/cli@{{version}} @types/node@24
npx hardkas init .
```
`init` creates `hardkas.config.ts`, `.hardkas/` with five funded simulated accounts (`alice` … `erin`, 1000 synthetic KAS each), `vitest.config.ts`, `test/payment.test.ts`, and installs the pinned **`kaspa-wasm 2.1.0`** SDK into `~/.hardkas/toolchains/` (SHA-256 verified). Verify with `npx hardkas doctor`.

📖 [Install HardKAS](repo:docs/start/installation.md) · [5-Minute Quickstart](repo:docs/start/quickstart.md)

<!-- embed -->
# ⚡ Your First Transaction (Simulated Ledger)

**Shortcut mode** — plan, sign, and execute in one step:
```bash
npx hardkas tx send --from alice --to bob --amount 10 --network simulated --yes
```

**Explicit artifact mode** — the recommended step-by-step audit flow:
```bash
npx hardkas tx plan --from alice --to bob --amount 10 --network simulated --out tx-plan.json
npx hardkas artifact inspect tx-plan.json
npx hardkas artifact verify tx-plan.json --strict
npx hardkas tx sign tx-plan.json --account alice --out tx-signed.json
npx hardkas tx send tx-signed.json --network simulated --yes
```
Each step writes a content-hashed JSON artifact (**plan → signed → receipt**) under `.hardkas/artifacts/`.

**Check integrity, lineage & deterministic replay:**
```bash
npx hardkas verify
npx hardkas why <receipt-path-or-artifactId>
npx hardkas replay verify <receipt-path-or-artifactId>
```
ℹ️ `replay verify` covers simulated receipts only; a real node send records a `TxSubmission` checked via `tx status` and `artifact verify --network`.

<!-- embed -->
# 🧑‍💻 30-Second SDK Example (TypeScript)

`@hardkas/sdk` is published as ES modules (`"type": "module"` or `.mjs`). Amounts given as strings are read as **KAS**.

```ts
import { Hardkas } from "@hardkas/sdk";

// Without `network` or `target`, the workspace's default execution target decides.
const sdk = await Hardkas.create({ network: "simulated", autoBootstrap: true });

const plan = await sdk.tx.plan({ from: "alice", to: "bob", amount: "10" });
const signed = await sdk.tx.sign(plan, { account: "alice" });
const { receipt } = await sdk.tx.simulate(signed);

// Replay is addressed by the receipt's artifactId (its contentHash), not by its txId.
const replay = await sdk.replay.verify(receipt.contentHash);
console.log(receipt.txId, replay.passed); // synthetic-<64 hex> true
```

**Next steps:**
• Move to a real `rusty-kaspad` v2.1.0 node → 🧪 **#simnet-testnet** or [Build on your own simnet](repo:docs/start/build-on-simnet.md)
• Prefer a visual UI? → 🖥️ **#hardkas-ide** ([hardkas.dev/ide]({{ideSiteUrl}}))
• Building with Claude Code / Cursor? → 🤖 **#build-with-ai** ([llms.txt]({{siteUrl}}/llms.txt))
