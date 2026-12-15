---
channel: feature-requests
sources:
  - CONTRIBUTING.md
---
# 🗳️ How to Propose a Feature

In HardKAS, **applications define the SDK — the SDK never defines applications.** Every new SDK helper, plugin, template, IDE tool, or CLI feature must originate from an actual application requirement:

```txt
Application -> Real developer friction -> Missing capability -> SDK helper / Plugin / Template -> Tests -> Documentation -> Evidence
```

Open a post using this template:

```md
**What application are you building?**
(Wallet Backend, Merchant Checkout, Local Indexer, Payment Service, Explorer, Custody Service, Oracle, Batch Engine…)

**What developer friction did you hit?**
(what required manual workarounds, repeated boilerplate, or was impossible to express)

**What capability is missing?** SDK helper / Plugin / Template / CLI command / IDE feature

**Proposed API or command shape (optional):**

**What artifacts or evidence should it produce?**

**Priority for your application:** Blocking / Important / Nice to have
```

👍 Upvote proposals you also need. Speculative APIs are not implemented — the more concrete your application use case, the faster it moves onto the roadmap.

📖 [CONTRIBUTING.md](repo:CONTRIBUTING.md)
