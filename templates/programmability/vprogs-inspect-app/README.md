# vProgs Inspect App Template

Use this as the smallest SDK-only starting point for vProgs artifact inspection.

The vProgs surface is experimental (`hardkas.experimental.vprogs`). The template inspects
`fixtures/toccata-v2/vprogs/inspect-only-artifact.json` from the HardKAS repository, which `hardkas create` does not
ship, so run it from a HardKAS checkout: `pnpm exec tsx templates/programmability/vprogs-inspect-app/main.ts`.
