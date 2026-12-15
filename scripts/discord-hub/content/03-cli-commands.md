---
channel: cli-commands
generated: cli-reference
sources:
  - docs/guides/cli.md
  - README.md
---
# 💻 HardKAS CLI — The Happy Path (v{{version}})

The HardKAS CLI (`hardkas` or `npx hardkas`) is the main developer interface. In `{{version}}`, the generated reference exposes **{{cliCommandCount}} commands** across **{{cliGroupCount}} groups**, while keeping the daily happy path small.

**🔁 Transaction Lifecycle**
```bash
# Shortcut flow (add --wait on real networks to wait for 100 blue-score confirmations)
npx hardkas tx send --from alice --to bob --amount 10 --network simulated --yes

# Explicit artifact flow
npx hardkas tx plan --from alice --to bob --amount 10 --network simulated --out tx-plan.json
npx hardkas artifact inspect tx-plan.json
npx hardkas artifact verify tx-plan.json --strict
npx hardkas tx sign tx-plan.json --account alice --out tx-signed.json
npx hardkas tx send tx-signed.json --network simulated --yes

# Multi-recipient single transaction & absolute CLTV lock time
npx hardkas tx plan --from alice --to bob=5 --to carol=3 --network simnet --lock-time-daa 5000 --out batch-plan.json
npx hardkas tx batch --one-transaction ...
```

**👥 Accounts & Funding**
```bash
npx hardkas accounts list
npx hardkas accounts balance alice --network simulated
npx hardkas simulator fund alice --amount 1000           # simulated ledger
npx hardkas localnet fund alice --profile toccata-v2   # real simnet mining
npx hardkas localnet seed --profile toccata-v2 --amount 100 --only-empty
```

📖 [CLI Guide](repo:docs/guides/cli.md) · [Web CLI Reference]({{docsUrl}}/reference/cli/)

<!-- embed -->
# 🧾 Artifacts, Queries, Live Node & Diagnostics

**Artifacts & Lineage**
```bash
npx hardkas artifact inspect tx-plan.json
npx hardkas artifact verify tx-plan.json --strict
npx hardkas artifact lineage tx-signed.json
npx hardkas why <artifactId>
npx hardkas explain <artifactId>
```

**Query Store** (rebuildable SQLite projection `.hardkas/store.db` — build/sync explicitly):
```bash
npx hardkas query store rebuild
npx hardkas query store sync
npx hardkas query store doctor
npx hardkas query artifacts list
npx hardkas query lineage chain <artifact_id>
```

**Live Address & Diagnostics**
```bash
npx hardkas watch <address>          # live UTXO stream (JSONL or text)
npx hardkas history <address>        # bounded selected-chain history
npx hardkas verify                   # workspace-level artifact & lineage integrity
npx hardkas replay verify <receipt>  # deterministic replay (simulated receipts only)
npx hardkas doctor --json            # Node.js, Docker, toolchains & node health
```

🏷️ Every command states its maturity at the end of `--help`: `stable`, `beta`, `preview`, `alpha`, `experimental`, `research`, or `internal`. Only **`stable`** commands enter the 1.0.0 stability guarantee (`node` and `pskt` are hidden/deprecated). Below is the **auto-generated** reference from `cli.generated.json`.
