---
title: "hardkas repair command"
sidebar_label: "hardkas repair"
description: "Reference for the hardkas repair command, with its arguments, options and defaults."
---

# `hardkas repair`

## `hardkas repair`

### Synopsis (Generated)

**Purpose:** Report an outdated workspace, stale lock files (.hardkas/locks and .hardkas), torn JSONL tails and a corrupt query store; --force repairs them stable

#### Options

- `--json` (Default: `false`): Output results as stable JSON schema
- `--force` (Default: `false`): Apply the repairs (without it, repair only reports). A lock file is removed only when its process is gone on this host; a held, remote or unreadable lock is reported and left

---

