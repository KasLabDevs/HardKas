# Silver Policy App Template

The smallest SDK-only starting point for SilverScript v1: verifies the golden corpus
(`fixtures/toccata-v2/silver`) with the managed silverc v1.0.0. Install it first with
`hardkas toolchain install silverc`.

The SilverScript surface is experimental (`hardkas.experimental.silver`). The corpus is in the HardKAS repository and
`hardkas create` does not ship it, so run the template from a HardKAS checkout:
`pnpm exec tsx templates/programmability/silver-policy-app/main.ts`.
