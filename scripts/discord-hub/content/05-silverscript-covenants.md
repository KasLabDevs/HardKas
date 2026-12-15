---
channel: silverscript-covenants
sources:
  - docs/start/silverscript-covenants.md
  - docs/guides/silverscript-covenants/index.md
  - docs/reference/kcc.md
  - docs/guides/zk-l1-verification-and-settlement.md
---
# 🧩 SilverScript & Covenants on Kaspa L1

Toccata (active on Kaspa since June 30, 2026) added transaction v1, compute budgets, covenant introspection, covenant IDs, and `OpZkPrecompile` (`0xa6`). HardKAS integrates the official **`silverc v1.0.0`** compiler and Kaspa SDK, with **real-node evidence** on `simnet` (`fixtures/toccata-v2/silver`) for:
• ✅ **Compile & Reproduce** (`silver compile`, `silver verify`, `silver inspect`, `silver audit`)
• ✅ **Signed P2SH Contracts** (tx v0, or `--tx-version 1`): `deploy` → `spend`
• ✅ **Relative & Absolute Timelocks** (`--sequence` CSV, `--lock-time-daa` / `--lock-time-ms` CLTV)
• ✅ **Toccata 1:1 Auth-Bound Covenants** (tx v1): `covenant genesis` → `transition` → `inspect`

> ⚠️ Verified on **your simnet node**. Mainnet is refused (`SILVERSCRIPT_MAINNET_NOT_ENABLED`); general covenant support is not claimed.

**0️⃣ Install `silverc` and check readiness**
```bash
npx hardkas toolchain install silverc
npx hardkas silver doctor --network simnet
```
📖 [SilverScript on your simnet](repo:docs/start/silverscript-covenants.md) · [SilverScript & Covenants Guide](repo:docs/guides/silverscript-covenants/index.md)

<!-- embed -->
# ✍️ Part 1 · Signed Contract: Deploy & Spend

Save as `contracts/signed-release.sil`:
```text
pragma silverscript ^0.1.0;

contract SignedRelease(pubkey owner) {
    entry release(sig ownerSig) {
        require(checkSig(ownerSig, owner));
    }
}
```

**Compile & verify byte-for-byte reproducibility**
```bash
npx hardkas silver compile contracts/signed-release.sil --args contracts/owner.args.json --network simnet --out contracts/signed-release.compile.json
npx hardkas silver verify contracts/signed-release.compile.json --args contracts/owner.args.json
```

**Deploy & Spend on simnet**
```bash
npx hardkas silver deploy contracts/signed-release.compile.json --from alice --amount 1 --network simnet --password-env HARDKAS_PASSWORD --wait
npx hardkas silver spend .hardkas/artifacts/silver/silverDeploy-<id>.json --entry release --to <alice-address> --args contracts/release.args.json --password-env HARDKAS_PASSWORD --wait
```
with `contracts/release.args.json` = `[{ "kind": "signature", "account": "alice" }]`

💡 `owner` is a 32-byte x-only public key passed as a byte array (`{"kind": "bytes", "value": [...]}` — raw hex strings fail with `SILVER_VALUE_INVALID`). Add `--sequence <n>` for relative timelocks or `--lock-time-daa <n>` / `--lock-time-ms <t>` for CLTV.

<!-- embed -->
# 🔁 Part 2 · Toccata Covenant: Genesis & Transition

A covenant binds an output to a 32-byte **covenant id** across its UTXO lineage (`contracts/counter.sil`):
```text
pragma silverscript ^0.1.0;

contract Counter(int init_value) {
    int value = init_value;

    #[covenant(binding = auth, from = 1, to = 1, mode = transition)]
    function bump(State prev_state, int delta) : (State) {
        require(delta > 0);
        return(State { value: prev_state.value + delta });
    }
}
```

**Compile, Genesis (tx v1) & Transition (7 → 12)**
```bash
npx hardkas silver compile contracts/counter.sil --args contracts/counter.args.json --network simnet --out contracts/counter.compile.json
npx hardkas silver covenant genesis contracts/counter.compile.json --from alice --amount 10 --compute-budget 10 --fee 1000000 --network simnet --password-env HARDKAS_PASSWORD --wait
npx hardkas silver covenant transition .hardkas/artifacts/silver/silverCovenant-<id>.json --policy bump --constructor-args contracts/counter.args.json --state-map '{"value":0}' --next-state contracts/counter.next-state.json --args contracts/bump.args.json --compute-budget 0 --emit-args contracts/counter.next-args.json --password-env HARDKAS_PASSWORD --wait
```
🪟 On Windows PowerShell 5.1, quote `--state-map` as `'{\"value\":0}'` or pass a JSON file path.

**Inspect & Verify Lineage**
```bash
npx hardkas silver covenant inspect <covenantId> --network simnet
npx hardkas artifact verify .hardkas/artifacts/silver --recursive
```

<!-- embed -->
# ⚡ Experimental: 1:N/N:M, KCC-20, Node Tests & ZK

**Multi-shape Covenants & v1 Engine (`sdk.covenants`)**
• `npx hardkas silver covenant start` & `advance`: 1:N fan-out, N:M with delegates, and termination.
• `npx hardkas silver engine`: drive multi-party v1 drafts from CLI/SDK.

**KCC-1, KCC-2 & KCC-20 Tokens (`sdk.kcc20`)**
• `npx hardkas kcc dispatch|template-hash` and `npx hardkas kcc20 encode-state|decode-state|check|artifact` (off-chain ABI/state).
• `npx hardkas kcc20 deploy|transfer|balance` (experimental, v1 engine on simnet).

**Testing Contracts & ZK Locks**
• `npx hardkas silver test --on-node --network simnet` (experimental): runs reproducible cases as real transactions and records node verdicts (`CONSENSUS_SIMNET`).
• `npx hardkas silver test|debug|preflight`: local runner is `UNVERIFIED` (`SCRIPT_VM`, requires `--allow-unverified-runner`) — never node proof.
• `npx hardkas zk proof verify-math`, `zk toccata verify-receipt`, `zk toccata spend` (experimental RISC Zero Groth16 / BN254; requires optional `snarkjs@0.7.6` for math checks; HardKAS claims no on-chain ZK verification of its own).

📂 Examples: [08-covenant-core](repo:examples/08-covenant-core) · [09-silver-reference](repo:examples/09-silver-reference) · [10-covenant-dev-framework](repo:examples/10-covenant-dev-framework) · [11-kcc20-token](repo:examples/11-kcc20-token)
📖 [KCC Support](repo:docs/reference/kcc.md) · [ZK L1 Guide](repo:docs/guides/zk-l1-verification-and-settlement.md) · [Testing Covenants](repo:docs/guides/testing-kaspa-covenants.md)
