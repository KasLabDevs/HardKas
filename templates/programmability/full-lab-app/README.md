# Full Programmability Lab App Template

Use this as the smallest SDK-only starting point for SilverScript, ZK corpus, and vProgs inspect surfaces together.

These surfaces are experimental: the SDK serves them under `hardkas.experimental` (`programmability`, `silver`, `zk`,
`vprogs`). The template reads the corpus in the HardKAS repository's `fixtures/toccata-v2`, which `hardkas create` does
not ship, so run it from a HardKAS checkout: `pnpm exec tsx templates/programmability/full-lab-app/main.ts`. The
SilverScript part of the corpus needs the managed silverc (`hardkas toolchain install silverc`).
