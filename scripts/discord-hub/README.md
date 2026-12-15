# HardKAS Hub — Discord Sync & 3-Corpus Multilingual AI Assistant

Turns the HardKAS Discord server into an interactive documentation hub populated from **real repository sources** — plus a zero-cost multilingual Q&A assistant (`/ask`, `/cli`, `/error`, `/notes`, `/doctor`) grounded across **3 authoritative corpora**:

1. **HardKAS 1.0.0** (`README.md`, `docs/**/*.md`, `272` CLI commands, `200` typed errors)
2. **Official Kaspa LLM Docs** (`https://docs.kaspa.org/llms-full.txt`)
3. **KasperoLabs `kaspa-agent-notes`** (`https://github.com/kasperolabs/kaspa-agent-notes`)

## Files

- [`layout.mjs`](./layout.mjs): categories, channels, 7 `🤖 ASK AI` language channels (`EN`, `ES`, `PT`, `FR`, `DE`, `ZH`, `JA`), and server roles.
- [`content/*.md`](./content): channel content sourced from `docs/` (`repo:<path>` links and `<!-- image: <path> -->` screenshots validated offline).
- [`sync.mjs`](./sync.mjs): idempotent, non-destructive Discord synchronizer.
- [`build-kb.mjs`](./build-kb.mjs): generates [`kb.generated.json`](./kb.generated.json) from all 3 corpora (use `--refresh` to re-fetch external corpora).
- [`i18n.mjs`](./i18n.mjs), [`ai.mjs`](./ai.mjs), [`commands.mjs`](./commands.mjs): multilingual retrieval (`EN`/`ES`/`PT`/`FR`/`DE`/`ZH`/`JA`), cross-language synonyms, strict anti-hallucination RAG, free-tier LLM dispatch, and 0 € search fallback.
- [`bot.mjs`](./bot.mjs): zero-dependency Node.js 24 WebSocket Gateway bot.
- [`worker.mjs`](./worker.mjs) + [`wrangler.toml`](./wrangler.toml): serverless 0 €/month Cloudflare Workers Interactions Endpoint.

## 1. Sync Server Channels & Embeds

```bash
node scripts/discord-hub/sync.mjs --offline   # validate links, images & embeds offline
node scripts/discord-hub/sync.mjs             # plan (dry-run): preview changes
node scripts/discord-hub/sync.mjs --apply     # apply the plan
```

## 2. Build the 3-Corpus Knowledge Base & Run the Bot

```bash
node scripts/discord-hub/build-kb.mjs --refresh
node scripts/discord-hub/bot.mjs
```

Without any LLM key, `/ask`, `/cli`, `/error`, `/notes`, and `/doctor` run in **0 € instant 3-corpus search mode**. To enable synthesized AI answers, add **any one** of these to `.env`:

```env
GEMINI_API_KEY=...        # Google AI Studio free tier (gemini-2.5-flash)
GROQ_API_KEY=...          # Groq free tier (llama-3.3-70b-versatile)
OPENROUTER_API_KEY=...    # OpenRouter :free models
OLLAMA_BASE_URL=http://127.0.0.1:11434/v1   # Local Ollama (0 € unlimited)
```

Optional: set `DISCORD_ENABLE_MENTIONS=1` in `.env` after enabling **Message Content Intent** in the Discord Developer Portal to also answer `@HardKAS Hub` mentions.

## 3. Deploy 24/7 for 0 €/month on Cloudflare Workers

[`wrangler.toml`](./wrangler.toml) enables Cloudflare Workers AI (`env.AI`, `@cf/meta/llama-3.3-70b-instruct-fp8-fast` by default) out of the box, with automatic fallback to instant 3-corpus search (or optional external `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` secrets):

```bash
npx wrangler deploy --config scripts/discord-hub/wrangler.toml
npx wrangler secret put DISCORD_PUBLIC_KEY --config scripts/discord-hub/wrangler.toml
npx wrangler secret put GEMINI_API_KEY --config scripts/discord-hub/wrangler.toml   # optional override
node scripts/discord-hub/bot.mjs --register-only
```

Then set **General Information → Interactions Endpoint URL** in the Discord Developer Portal (or via `PATCH /applications/@me`) to the deployed Worker URL (`https://hardkas-discord-hub.<subdomain>.workers.dev`).
