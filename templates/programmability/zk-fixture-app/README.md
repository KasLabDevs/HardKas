# ZK Fixture App Template

Use this as the smallest SDK-only starting point for local ZK corpus verification.

The ZK surface is experimental (`hardkas.experimental.zk`). The template verifies `fixtures/toccata-v2/zk` from the
HardKAS repository, which `hardkas create` does not ship, so run it from a HardKAS checkout:
`pnpm exec tsx templates/programmability/zk-fixture-app/main.ts`.
