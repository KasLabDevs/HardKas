---
channel: bug-reports
sources:
  - docs/start/common-errors.md
  - docs/reference/errors.md
---
# 🐛 How to Report a Bug

Open **one post per bug** with a concise title (e.g., `tx send fails with ARTIFACT_HASH_MISMATCH on simnet`) and fill in this template:

```md
**HardKAS Version:** (npx hardkas --version — e.g. 1.0.0)
**Node.js Version:** (node --version — must be 24.22.1)
**OS:** Windows / macOS / Linux
**Surface:** CLI / SDK / HardKAS IDE / Dev Server
**Execution World:** simulator / localnet (simnet) / rpc (testnet-10)

**What you were trying to do:**

**Exact command (or SDK snippet):**

**Expected behavior:**

**Actual behavior (include typed error code):**

**Output of `npx hardkas doctor --json`:**

**Relevant artifacts** (tx-plan.json, signed.json, receipt… NEVER include private keys or passwords!):
```

✅ Before posting, check [Common errors and recovery](repo:docs/start/common-errors.md) and the [Error Reference](repo:docs/reference/errors.md) ({{docsUrl}}/reference/errors/) — many typed codes (`NODE_NOT_SYNCED`, `NODE_NETWORK_UNKNOWN`, `ADDRESS_NETWORK_MISMATCH`, `ARTIFACT_NETWORK_MISMATCH`, …) have documented fixes.

🔐 **Never share** private keys, BIP39 recovery phrases, passwords, keystores, or `.hardkas/accounts.real.json`. To report a security vulnerability, follow [SECURITY.md](repo:SECURITY.md) instead of posting publicly.
