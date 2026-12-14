// Strict 3-corpus RAG + multi-provider AI engine + zero-cost offline fallback.
// Corpora: HardKAS 1.0.0 docs/CLI/errors + docs.kaspa.org + kasperolabs/kaspa-agent-notes.
// Pure ESM + Web-standard fetch: runs identically on Node.js 24 and Cloudflare Workers.
import { EMBED_COLOR } from "./layout.mjs";
import { LANGUAGES, UI, detectLanguage, expandQueryTerms } from "./i18n.mjs";

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "you", "how", "what", "why",
  "where", "when", "can", "will", "not", "use", "using", "into", "does", "make", "create",
  "write", "build", "configure", "in", "on", "at", "by", "of", "to", "is", "it", "be", "do",
  "or", "an", "as", "so", "if",
  "que", "con", "para", "como", "cómo", "por", "una", "uno", "unos", "unas", "los", "las",
  "del", "sobre", "de", "en", "el", "la", "lo", "al", "es", "su", "se", "si", "sí", "no",
  "ya", "mas", "más", "pero", "va", "voy", "hacer", "haz", "hazme", "escribe", "escríbeme",
  "cuanto", "cuánto", "cual", "cuál", "puedo",
  "comment", "avec", "pour", "une", "dans", "les", "des", "au", "du", "et", "ou", "est",
  "qui", "sur", "le", "faire",
  "wie", "und", "mit", "ein", "eine", "der", "die", "das", "zur", "zum", "auf", "bei",
  "von", "ist", "sind", "oder", "was", "kann",
  "com", "em", "na", "os", "ao", "da", "do", "dos", "das", "um", "uma", "quais", "são",
]);

const DOMAIN_SHORT = new Set(["tx", "zk", "l1", "l2", "ui", "ai", "hd", "db", "id", "v1"]);

const PRIMARY_DOMAIN_RE =
  /\b(hardkas|kaspa|silverscript|silverc|silver|simnet|localnet|simulated|testnet-?10|tn10|toccata|ghostdag|dagknight|blockdag|sompi|kaspad|rusty-kaspa|rusty-kaspad|kasware|kastle|kaspire|kasplex|kcc-?20|vprogs|kaspa-wasm|kaspa-agent-notes|covenants?|storage mass|compute budget|compute_budget|blue score|daa score|utxo|pskt|query-store|artifacts?|dev-server|open vsx|ollama|workbench|covenant graph|index view)\b|\b[A-Z]{2,}(?:_[A-Z0-9]+){1,}\b/i;

const FINANCIAL_SPECULATION_RE =
  /\b(price prediction|predicci[oó]n|previs[aã]o|preisprognose|pr[eé]diction|to the moon|when moon|bull ?run|bear ?market|financial advice|should i (?:buy|sell|invest)|compro kas|comprar kas|invertir en kaspa|vender kaspa|subir[aá]? kaspa|cu[aá]nto va a (?:subir|valer|bajar|costar)|how high will kaspa|market cap|target price|exchange listing|binance|mexc|kucoin|bybit)\b/i;

const PRICE_GENERIC_RE = /\b(price|precio|pre[cç]o|prix|preis)\b/i;
const TECH_PRICING_EXEMPT_RE = /\b(script|fee|mass|compute|budget|gas|sompi|storage|tx|utxo|covenant|sdk|cli)\b/i;

const UNRELATED_STACK_RE =
  /\b(solidity|erc-?20|erc-?721|erc-?1155|vyper|truffle|ganache|remix ide|anchor|solana|aptos|move|sui|cardano|plutus|aiken|polkadot|substrate|cosmos|cosmwasm|minecraft|roblox|fortnite|receta|tortilla|hor[oó]scop[eo]|chiste)\b/i;

const COMPARE_MIGRATE_RE =
  /\b(vs|versus|compare|compar\w*|diferencia|difference|migrat\w*|equivalen\w*|evm|hardhat|foundry|@hardkas)\b/i;

const TECH_SYSTEMS_RE =
  /\b(programaci[oó]n|programming|code|c[oó]digo|debug\w*|depur\w*|stack ?trace|traceback|exception|excepci[oó]n|segfault|oom|enomem|timeout|deadlock|race ?condition|concurrenc\w*|async|await|thread|hilo|process|subprocess|pty|stdout|stderr|typescript|javascript|node\.?js|pnpm|npm|yarn|esm|commonjs|tsconfig|vite|webpack|esbuild|rust|cargo|python|golang|sql|sqlite|sqlite_busy|wal|postgres|postgresql|mysql|redis|mongodb|webhook|rest ?api|graphql|json|toml|yaml|dotenv|env|network\w*|redes|rpc|wrpc|grpc|borsh|https?|tls|ssl|certificad[oa]|certificate|cors|websocket|wss?|tcp|udp|dns|ipv[46]|localhost|127\.0\.0\.1|0\.0\.0\.0|loopback|puerto|port|socket|nginx|caddy|haproxy|reverse ?proxy|proxy|load ?balanc\w*|rate ?limit|econnrefused|econnreset|etimedout|eaddrinuse|ehostunreach|epipe|enotfound|eperm|eacces|enoent|emfile|latency|latencia|packet|firewall|cortafuegos|ufw|iptables|linux|ubuntu|debian|windows|powershell|macos|wsl2?|docker|dockerfile|container|contenedor|compose|kubernetes|k8s|systemd|daemon|servidor|server|backend|frontend|indexer|permis[oa]s?|ssh|hmac|sha256|ed25519|aes|jwt|oauth|ci\/cd|github actions|ulimit|reorg|mempool|react|next\.?js|vue|electron|playwright|vitest|base de datos|database|arquitectura|microservicio|cola|queue|cach[eé]|réseau|serveur|base de données|netzwerk|datenbank)\b|\b[45]\d{2}\b|网络|系统|端口|数据库|服务器|ネットワーク|システム|ポート|データベース|サーバー/i;

function tokenize(text) {
  return [...new Set(
    text
      .replace(/([A-Za-z0-9_.-]+)/g, " $1 ")
      .toLowerCase()
      .replace(/[`'"()[\]{},:;!?¿¡]/g, " ")
      .split(/\s+/)
      .filter((t) => {
        if (STOPWORDS.has(t)) return false;
        if (/^[a-z0-9._-]+$/.test(t)) return t.length >= 3 || DOMAIN_SHORT.has(t);
        return t.length >= 2;
      })
  )];
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileMatcher(term) {
  if (/^[a-z0-9_-]+$/.test(term)) {
    if (term.length <= 4) {
      const re = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(term)}s?(?:$|[^a-z0-9_])`);
      return (text) => re.test(text);
    }
    if (term.length <= 7) {
      const re = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(term)}`);
      return (text) => re.test(text);
    }
  }
  return (text) => text.includes(term);
}

/** Rejects clear non-dev / financial speculation / off-chain questions before calling the LLM. */
export function isOffTopicQuery(rawQuery) {
  const q = (rawQuery ?? "").trim();
  if (!q) return true;
  if (FINANCIAL_SPECULATION_RE.test(q)) return true;
  if (PRICE_GENERIC_RE.test(q) && !TECH_PRICING_EXEMPT_RE.test(q)) return true;
  if (UNRELATED_STACK_RE.test(q)) {
    const allowsKas = /\b(hardkas|kaspa|@hardkas|silverscript|kcc-?20|simnet|kaspa-wasm)\b/i.test(q);
    if (!allowsKas) return true;
    const mentionsOtherChain = /\b(solidity|erc-?20|erc-?721|vyper|truffle|ganache|anchor|solana|aptos|sui|cardano|polkadot|cosmos)\b/i.test(q);
    if (mentionsOtherChain && !COMPARE_MIGRATE_RE.test(q)) return true;
  }
  return false;
}

/** Retrieves matching chunks across HardKAS, docs.kaspa.org, and kaspa-agent-notes. */
export function retrieveContext(kb, rawQuery, scope = "all") {
  const expanded = expandQueryTerms(rawQuery);
  const rawTokenSet = new Set(tokenize(rawQuery));
  const terms = tokenize(expanded).map((t) => ({
    term: t,
    weight: rawTokenSet.has(t) ? 2 : 1,
    match: compileMatcher(t),
  }));
  const exactErrorTokens = rawQuery.match(/\b[A-Z][A-Z0-9_]{3,}\b/g) ?? [];
  const rawLow = rawQuery.toLowerCase();

  const wantsIde = /\b(ide|workbench|covenant graph|index view|sql|ollama|lm studio|assistant|linter|problems|pty|open vsx|vsx|kasware|run history|lineage|dev-server)\b/i.test(rawQuery);
  const wantsHardkas = /\b(hardkas|localnet|simulator|simulated|artifact|doctor|replay|vitest|query store|dev-server)\b/i.test(rawQuery);
  const wantsAgentNotes = /\b(redteam|red-team|gotcha|gotchas|checklist|failures|cookbook|agent-notes|kasperolabs|hot wallet|launcher)\b/i.test(rawQuery);
  const wantsKaspaDocs = /\b(toccata|ghostdag|script pricing|argent|inline zk|based app|vprogs|payload|kip-)\b/i.test(rawQuery);

  // 1. Score doc chunks across selected scope
  const rankedChunks = [];
  for (const ch of kb.chunks) {
    if (scope !== "all" && ch.corpus !== scope) continue;
    const titleLow = `${ch.docTitle} ${ch.heading}`.toLowerCase();
    const pathLow = ch.path.toLowerCase();
    const bodyLow = ch.text.toLowerCase();
    let score = 0;
    for (const { weight, match } of terms) {
      if (match(titleLow)) score += 6 * weight;
      if (match(pathLow)) score += 4 * weight;
      if (match(bodyLow)) score += 2 * weight;
    }
    if (rawLow.length >= 6 && (titleLow.includes(rawLow) || bodyLow.includes(rawLow))) score += 10;
    if (ch.corpus === "hardkas") {
      if (ch.path.startsWith("docs/ide/") && wantsIde) score *= 1.45;
      else if (ch.path.startsWith("docs/start/")) score *= 1.15;
      if (wantsHardkas) score *= 1.25;
    } else if (ch.corpus === "kaspa-agent-notes" && wantsAgentNotes) {
      score *= 1.3;
    } else if (ch.corpus === "kaspa-docs" && wantsKaspaDocs) {
      score *= 1.2;
    }
    if (score >= 6) rankedChunks.push({ score, chunk: ch });
  }
  rankedChunks.sort((a, b) => b.score - a.score);
  const bestChunkScore = rankedChunks[0]?.score ?? 0;

  // Deduplicate by file path (max 2 per file, top 6 overall so all relevant corpora show up)
  const topChunks = [];
  const perFile = new Map();
  for (const item of rankedChunks) {
    const key = `${item.chunk.corpus}:${item.chunk.path}`;
    const count = perFile.get(key) ?? 0;
    if (count >= 2) continue;
    perFile.set(key, count + 1);
    topChunks.push(item.chunk);
    if (topChunks.length >= 6) break;
  }

  // 2. Score CLI commands (when scope allows HardKAS)
  const topCommands = [];
  if (scope === "all" || scope === "hardkas") {
    const rankedCmds = [];
    for (const c of kb.commands) {
      const cmdLow = c.path.toLowerCase();
      const descLow = `${c.usage} ${c.description}`.toLowerCase();
      const shortCmd = cmdLow.replace(/^hardkas\s+/, "");
      let score = 0;
      if (shortCmd.length >= 3 || rawLow.includes("hardkas ")) {
        const phraseRe = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(shortCmd)}(?:$|[^a-z0-9_-])`);
        if (phraseRe.test(rawLow)) score += 18;
      }
      for (const { match } of terms) {
        if (match(cmdLow)) score += 7;
        else if (match(descLow)) score += 2;
      }
      if (c.maturity === "stable") score += 1;
      if (score >= 8) rankedCmds.push({ score, cmd: c });
    }
    rankedCmds.sort((a, b) => b.score - a.score);
    topCommands.push(...rankedCmds.slice(0, 4).map((r) => r.cmd));
  }

  // 3. Score errors (HardKAS typed codes + Kaspa node refusal messages)
  const rankedErrors = [];
  for (const e of kb.errors) {
    if (scope === "hardkas" && e.source !== "hardkas") continue;
    if (scope === "kaspa-agent-notes" && e.source !== "kaspa-agent-notes") continue;
    const codeLow = e.code.toLowerCase();
    let score = 0;
    if (exactErrorTokens.includes(e.code) || (codeLow.length >= 6 && rawLow.includes(codeLow))) score += 30;
    else {
      const hay = `${codeLow} ${e.cause} ${e.solution}`.toLowerCase();
      for (const { match } of terms) {
        if (match(codeLow)) score += 6;
        else if (match(hay)) score += 1.5;
      }
    }
    if (score >= 8) rankedErrors.push({ score, err: e });
  }
  rankedErrors.sort((a, b) => b.score - a.score);
  const topErrors = rankedErrors.slice(0, 3).map((r) => r.err);

  return {
    topChunks,
    topCommands,
    topErrors,
    bestChunkScore,
    hasDomainTerm: PRIMARY_DOMAIN_RE.test(rawQuery) || PRIMARY_DOMAIN_RE.test(expanded) || exactErrorTokens.length > 0,
  };
}

// Per-user sliding-window rate limit for LLM calls (6 per 5 minutes).
const llmHits = new Map();
function allowLlmCall(userId, now = Date.now()) {
  if (!userId) return true;
  const windowMs = 5 * 60_000;
  const recent = (llmHits.get(userId) ?? []).filter((ts) => now - ts < windowMs);
  if (recent.length >= 6) {
    llmHits.set(userId, recent);
    return false;
  }
  recent.push(now);
  llmHits.set(userId, recent);
  return true;
}

export function resolveProvider(env = {}) {
  if (env.GEMINI_API_KEY) {
    return {
      kind: "gemini",
      label: `Gemini (${env.GEMINI_MODEL || "gemini-2.5-flash"})`,
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || "gemini-2.5-flash",
    };
  }
  if (env.GROQ_API_KEY) {
    return {
      kind: "openai",
      label: `Groq (${env.GROQ_MODEL || "llama-3.3-70b-versatile"})`,
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || "llama-3.3-70b-versatile",
    };
  }
  if (env.OPENROUTER_API_KEY) {
    return {
      kind: "openai",
      label: `OpenRouter (${env.OPENROUTER_MODEL || "meta-llama/llama-3.3-70b-instruct:free"})`,
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL || "meta-llama/llama-3.3-70b-instruct:free",
    };
  }
  if (env.OLLAMA_BASE_URL) {
    return {
      kind: "openai",
      label: `Ollama (${env.OLLAMA_MODEL || "qwen2.5:7b"})`,
      baseUrl: env.OLLAMA_BASE_URL.replace(/\/+$/, ""),
      apiKey: env.OLLAMA_API_KEY || "ollama",
      model: env.OLLAMA_MODEL || "qwen2.5:7b",
    };
  }
  if (env.AI_BASE_URL && env.AI_MODEL) {
    return {
      kind: "openai",
      label: env.AI_LABEL || env.AI_MODEL,
      baseUrl: env.AI_BASE_URL.replace(/\/+$/, ""),
      apiKey: env.AI_API_KEY || "none",
      model: env.AI_MODEL,
    };
  }
  if (env.AI?.run) {
    const model = env.CF_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    return {
      kind: "cf-ai",
      label: `Cloudflare AI (${model.split("/").pop()})`,
      binding: env.AI,
      model,
    };
  }
  return null;
}

function buildSystemPrompt(langCode, version) {
  const langName = LANGUAGES[langCode]?.name ?? "English";
  return [
    `You are HardKAS Hub, a dual specialist: (A) official technical assistant for HardKAS v${version}, HardKAS IDE, and Kaspa L1 (grounded in HardKAS 1.0.0 docs/CLI/IDE/errors, docs.kaspa.org, and kaspa-agent-notes), AND (B) senior computer science, systems, OS, networking, database, Docker, security, and full-stack debugging engineer for everything that can break when building, running, or deploying real applications.`,
    `STRICT RULES:`,
    `0. STRICT DOMAIN GUARDRAIL: Answer programming, computer science, networking, OS/systems, databases, Docker/containers, security, CI/CD, and application troubleshooting questions — especially for HardKAS, HardKAS IDE, and Kaspa L1 apps. Refuse ONLY clearly non-technical chat (recipes, jokes, sports, politics), KAS price/investment speculation, and smart contract requests for other blockchains (Solidity/ERC-20, Solana/Anchor) unless comparing to HardKAS/Kaspa.`,
    `1. Reply in **${langName}** (${langCode}). Keep exact CLI commands, flags, SDK identifiers, config keys, OS/network error codes, and UPPER_CASE HardKAS error codes verbatim.`,
    `2. NEVER invent HardKAS CLI commands, flags, SDK methods, ports, config keys, or Kaspa opcodes not present in the retrieved context below. When answering general systems/networking/OS/DB/backend failures around building an app, use solid engineering knowledge and clearly separate retrieved HardKAS/Kaspa facts from general systems/networking diagnosis.`,
    `3. Respect HardKAS boundaries: Kaspa L1 is a UTXO BlockDAG (NOT an EVM); "simulated" is synthetic and never consensus proof; use "simnet" (rusty-kaspad v2.1.0) for local real-node checks; Node.js 24.22.1 is required; HardKAS blocks mainnet (MAINNET_CONNECTION_DISABLED / SIGNING / BROADCAST). Note when a kaspa-agent-notes pattern applies to general kaspa-wasm/mainnet code vs HardKAS CLI/SDK.`,
    `4. Be concise, practical, and diagnostic-first for Discord (under 1,800 chars): state root cause, exact fix/commands, and what to check next.`,
  ].join("\n");
}

function formatContextForPrompt(ctx) {
  const parts = [];
  for (const c of ctx.topChunks) {
    parts.push(`[${c.corpus.toUpperCase()}: ${c.path} | ${c.heading} | ${c.webUrl}]\n${c.text}`);
  }
  for (const cmd of ctx.topCommands) {
    const opts = cmd.options?.slice(0, 6).map((o) => `  ${o.flags}: ${o.description}`).join("\n") ?? "";
    parts.push(`[HARDKAS CLI: ${cmd.usage} (${cmd.maturity})]\n${cmd.description}\n${opts}`);
  }
  for (const err of ctx.topErrors) {
    parts.push(`[ERROR (${err.source}): ${err.code}]\nCause: ${err.cause}\nSolution: ${err.solution}`);
  }
  return parts.join("\n\n---\n\n");
}

async function callLlm(provider, systemPrompt, userPrompt) {
  if (provider.kind === "cf-ai") {
    const out = await provider.binding.run(provider.model, {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.15,
      max_tokens: 900,
    });
    const text = (out?.response ?? out?.choices?.[0]?.message?.content ?? "").trim();
    if (!text) throw new Error("Workers AI empty response");
    return text;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    if (provider.kind === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(provider.apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.15, maxOutputTokens: 900 },
        }),
      });
      if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
      const data = await res.json();
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("").trim();
      if (!text) throw new Error("Gemini empty response");
      return text;
    }

    const res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.apiKey}`,
      },
      signal: ctrl.signal,
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.15,
        max_tokens: 900,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`${provider.label} HTTP ${res.status}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error(`${provider.label} empty response`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function uniqueSourceLinks(ctx) {
  const seen = new Set();
  const links = [];
  for (const c of ctx.topChunks) {
    if (seen.has(c.webUrl)) continue;
    seen.add(c.webUrl);
    links.push(`[${c.docTitle}](${c.webUrl})`);
    if (links.length >= 4) break;
  }
  for (const e of ctx.topErrors) {
    if (links.length >= 5 || seen.has(e.webUrl)) continue;
    seen.add(e.webUrl);
    links.push(`[${e.code.slice(0, 40)}](${e.webUrl})`);
  }
  return links;
}

const CORPUS_BADGE = {
  hardkas: "HardKAS",
  "kaspa-docs": "docs.kaspa.org",
  "kaspa-agent-notes": "kaspa-agent-notes",
};

function formatFallbackEmbed(kb, question, ctx, langCode, banner) {
  const ui = UI[langCode] ?? UI.en;
  const flag = LANGUAGES[langCode]?.flag ?? "🤖";
  if (!ctx.topChunks.length && !ctx.topCommands.length && !ctx.topErrors.length) {
    return {
      title: `${flag} HardKAS Hub`,
      description: `${ui.noMatch}\n• [hardkas.dev/docs](https://hardkas.dev/docs/)\n• [docs.kaspa.org](https://docs.kaspa.org)\n• [kaspa-agent-notes](https://github.com/kasperolabs/kaspa-agent-notes)`,
      color: EMBED_COLOR,
      footer: { text: `HardKAS v${kb.version} · 0 € 3-Corpus Search` },
    };
  }

  const sections = [`> *${banner}*`, ""];
  if (ctx.topErrors.length) {
    const e = ctx.topErrors[0];
    sections.push(`**⚠️ \`${e.code}\`** *(${e.source})*`);
    sections.push(`${e.cause.slice(0, 320)}${e.cause.length > 320 ? "…" : ""}`);
    if (e.solution) sections.push(`**${ui.solution}:** ${e.solution.slice(0, 320)}${e.solution.length > 320 ? "…" : ""}`);
    sections.push("");
  }
  if (ctx.topCommands.length) {
    sections.push("**💻 CLI:**");
    for (const cmd of ctx.topCommands.slice(0, 2)) {
      sections.push(`• \`${cmd.usage}\` (\`${cmd.maturity}\`) — ${cmd.description}`);
    }
    sections.push("");
  }
  for (const ch of ctx.topChunks.slice(0, 3)) {
    const snippet = ch.text.slice(0, 520) + (ch.text.length > 520 ? "…" : "");
    sections.push(`**📄 ${ch.heading}** *(${CORPUS_BADGE[ch.corpus] ?? ch.corpus})*`);
    sections.push(snippet);
    sections.push("");
  }
  const links = uniqueSourceLinks(ctx);
  if (links.length) sections.push(`**${ui.sources}:** ${links.join(" · ")}`);

  return {
    title: `${flag} ${question.slice(0, 220)}`,
    description: sections.join("\n").slice(0, 4096),
    color: EMBED_COLOR,
    footer: { text: `HardKAS v${kb.version} · 3-Corpus Search (${langCode.toUpperCase()})` },
  };
}

function formatOffTopicEmbed(kb, langCode) {
  const ui = UI[langCode] ?? UI.en;
  const flag = LANGUAGES[langCode]?.flag ?? "🤖";
  return {
    title: `${flag} HardKAS Hub`,
    description: `${ui.offTopic}\n\n• [hardkas.dev/docs](https://hardkas.dev/docs/)\n• [HardKAS IDE](https://hardkas.dev/docs/ide/)\n• [docs.kaspa.org](https://docs.kaspa.org)\n• [kaspa-agent-notes](https://github.com/kasperolabs/kaspa-agent-notes)`,
    color: EMBED_COLOR,
    footer: { text: `HardKAS v${kb.version} · Scope Guardrail (${langCode.toUpperCase()})` },
  };
}

/** Answers a user question using strict 3-corpus RAG + optional LLM + 0 € fallback. */
export async function answerQuestion(kb, { question, channelLang, forcedLang, scope = "all", userId, env = {} }) {
  const lang = forcedLang && LANGUAGES[forcedLang] ? forcedLang : detectLanguage(question, channelLang);
  const ui = UI[lang] ?? UI.en;
  const flag = LANGUAGES[lang]?.flag ?? "🤖";

  if (isOffTopicQuery(question)) {
    return formatOffTopicEmbed(kb, lang);
  }

  const ctx = retrieveContext(kb, question, scope);
  const hasCorpusMatch =
    ctx.topCommands.length > 0 ||
    ctx.topErrors.length > 0 ||
    (ctx.topChunks.length > 0 && (ctx.hasDomainTerm || ctx.bestChunkScore >= 20));
  const isSystemsDev = TECH_SYSTEMS_RE.test(question);

  if (!hasCorpusMatch && !isSystemsDev) {
    return formatOffTopicEmbed(kb, lang);
  }

  const provider = resolveProvider(env);

  if (provider) {
    if (!allowLlmCall(userId)) {
      return hasCorpusMatch
        ? formatFallbackEmbed(kb, question, ctx, lang, ui.rateLimited)
        : formatOffTopicEmbed(kb, lang);
    }
    try {
      const systemPrompt = buildSystemPrompt(lang, kb.version);
      const effectiveCtx = hasCorpusMatch || ctx.bestChunkScore >= 12
        ? ctx
        : { topChunks: [], topCommands: [], topErrors: [] };
      const contextBlock =
        effectiveCtx.topChunks.length || effectiveCtx.topCommands.length || effectiveCtx.topErrors.length
          ? formatContextForPrompt(effectiveCtx)
          : "(No direct HardKAS/Kaspa doc snippets matched; answer using senior computer science, systems, networking, OS, and application troubleshooting expertise, and NEVER invent HardKAS CLI flags, SDK symbols, or Kaspa opcodes.)";
      const userPrompt = `QUESTION: ${question}\n\nCONTEXT:\n${contextBlock}`;
      const answer = await callLlm(provider, systemPrompt, userPrompt);
      const links = uniqueSourceLinks(effectiveCtx);
      const desc = links.length ? `${answer}\n\n**${ui.sources}:** ${links.join(" · ")}` : answer;
      return {
        title: `${flag} ${question.slice(0, 220)}`,
        description: desc.slice(0, 4096),
        color: EMBED_COLOR,
        footer: { text: `HardKAS v${kb.version} · ${provider.label} · ${lang.toUpperCase()}` },
      };
    } catch (err) {
      return formatFallbackEmbed(kb, question, ctx, lang, `${ui.fallbackBanner} (${err.message})`);
    }
  }

  return formatFallbackEmbed(kb, question, ctx, lang, ui.fallbackBanner);
}

/** Exact CLI lookup for `/cli`. */
export function lookupCli(kb, query, lang = "en") {
  const ui = UI[lang] ?? UI.en;
  const q = query.trim().toLowerCase().replace(/^hardkas\s+/, "");
  const full = `hardkas ${q}`;
  const exact = kb.commands.find((c) => c.path.toLowerCase() === full);
  const scored = exact
    ? [exact]
    : kb.commands
        .map((c) => {
          const p = c.path.toLowerCase();
          const d = c.description.toLowerCase();
          let s = 0;
          if (p === full) s += 50;
          if (p.includes(q)) s += 20;
          for (const tok of q.split(/\s+/).filter(Boolean)) {
            if (p.includes(tok)) s += 8;
            else if (d.includes(tok)) s += 2;
          }
          return { s, c };
        })
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 5)
        .map((x) => x.c);

  if (!scored.length) {
    return {
      title: `💻 /cli ${query.slice(0, 100)}`,
      description: `${ui.cliNotFound}\n• https://hardkas.dev/docs/reference/cli/`,
      color: EMBED_COLOR,
      footer: { text: `HardKAS v${kb.version} · ${kb.totalCommands} CLI commands` },
    };
  }

  const cmd = scored[0];
  const lines = [
    cmd.description || "_No description_",
    "",
    `**${ui.usage}:** \`${cmd.usage}\``,
    `**${ui.maturity}:** \`${cmd.maturity}\``,
  ];
  if (cmd.subcommands?.length) {
    lines.push(`**${ui.subcommands}:** ${cmd.subcommands.map((s) => `\`${s}\``).join(", ")}`);
  }
  if (cmd.arguments?.length) {
    lines.push(`**${ui.arguments}:**`, ...cmd.arguments.map((a) => `• \`${a.name}\` — ${a.description}`));
  }
  if (cmd.options?.length) {
    lines.push(`**${ui.options}:**`, ...cmd.options.slice(0, 8).map((o) => `• \`${o.flags}\` — ${o.description}`));
  }
  if (scored.length > 1) {
    lines.push("", `**See also:** ${scored.slice(1, 4).map((s) => `\`${s.path}\``).join(" · ")}`);
  }
  lines.push("", "📖 [CLI Reference](https://hardkas.dev/docs/reference/cli/)");

  return {
    title: `💻 ${cmd.path}`,
    description: lines.join("\n").slice(0, 4096),
    color: EMBED_COLOR,
    footer: { text: `HardKAS v${kb.version} · cli.generated.json` },
  };
}

/** Searches both HardKAS typed errors and Kaspa node refusal messages (`kaspa-agent-notes`). */
export function lookupError(kb, codeQuery, lang = "en") {
  const ui = UI[lang] ?? UI.en;
  const raw = codeQuery.trim();
  const qUp = raw.toUpperCase();
  const qLow = raw.toLowerCase();
  const exact = kb.errors.find((e) => e.code.toUpperCase() === qUp);
  const matches = exact
    ? [exact]
    : kb.errors
        .map((e) => {
          const c = e.code.toLowerCase();
          const body = `${e.cause} ${e.solution}`.toLowerCase();
          let s = 0;
          if (c.includes(qLow)) s += 20;
          for (const tok of qLow.split(/\s+/).filter((t) => t.length >= 2)) {
            if (c.includes(tok)) s += 8;
            else if (body.includes(tok)) s += 2;
          }
          return { s, e };
        })
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 3)
        .map((x) => x.e);

  if (!matches.length) {
    return {
      title: `⚠️ ${qUp.slice(0, 100)}`,
      description: `${ui.errorNotFound}\n• [HardKAS Errors](https://hardkas.dev/docs/reference/errors/)\n• [Kaspa Node Errors (agent-notes)](https://github.com/kasperolabs/kaspa-agent-notes/blob/main/13-node-error-messages.md)`,
      color: EMBED_COLOR,
      footer: { text: `HardKAS v${kb.version}` },
    };
  }

  const err = matches[0];
  const srcLabel = err.source === "kaspa-agent-notes" ? "Kaspa Node Refusal · kaspa-agent-notes" : "HardKAS Typed Error · errors.md";
  const lines = [
    `**${ui.cause}:** ${err.cause}`,
    ...(err.solution ? ["", `**${ui.solution}:** ${err.solution}`] : []),
    ...(err.aliases ? ["", `**Related codes:** ${err.aliases.map((c) => `\`${c}\``).join(", ")}`] : []),
    ...(matches.length > 1 ? ["", `**Other matches:** ${matches.slice(1).map((m) => `\`${m.code.slice(0, 60)}\``).join(" · ")}`] : []),
    "",
    `📖 [Open Reference](${err.webUrl}) · [Source](${err.githubUrl})`,
  ];
  return {
    title: `⚠️ ${err.code.slice(0, 240)}`,
    description: lines.join("\n").slice(0, 4096),
    color: EMBED_COLOR,
    footer: { text: `HardKAS v${kb.version} · ${srcLabel}` },
  };
}

/** Looks up any field guide from `kasperolabs/kaspa-agent-notes` for `/notes`. */
export function lookupNote(kb, query, lang = "en") {
  const ui = UI[lang] ?? UI.en;
  const notes = kb.notes ?? [];
  const q = query.trim().toLowerCase();
  const exact = notes.find((n) => n.id.toLowerCase() === q || n.file.toLowerCase() === q);
  const scored = exact
    ? [exact]
    : notes
        .map((n) => {
          const hay = `${n.id} ${n.title} ${n.headings.join(" ")} ${n.summary}`.toLowerCase();
          let s = 0;
          if (n.id.toLowerCase().includes(q)) s += 20;
          if (n.title.toLowerCase().includes(q)) s += 15;
          for (const tok of q.split(/[\s-]+/).filter((t) => t.length >= 2)) {
            if (n.id.toLowerCase().includes(tok) || n.title.toLowerCase().includes(tok)) s += 8;
            else if (hay.includes(tok)) s += 2;
          }
          return { s, n };
        })
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.n);

  if (!scored.length) {
    return {
      title: `📓 kaspa-agent-notes`,
      description: `${ui.notesNotFound}\n• https://github.com/kasperolabs/kaspa-agent-notes`,
      color: EMBED_COLOR,
      footer: { text: `kasperolabs/kaspa-agent-notes` },
    };
  }

  const note = scored[0];
  const lines = [
    note.summary,
    "",
    ...(note.headings.length ? [`**${ui.sections}:**`, ...note.headings.map((h) => `• ${h}`), ""] : []),
    `📖 [Read ${note.file} on GitHub](${note.url}) · [llms-full.txt](https://raw.githubusercontent.com/kasperolabs/kaspa-agent-notes/main/llms-full.txt)`,
  ];
  return {
    title: `📓 ${note.title.slice(0, 240)}`,
    description: lines.join("\n").slice(0, 4096),
    color: EMBED_COLOR,
    footer: { text: `kasperolabs/kaspa-agent-notes · ${note.file}` },
  };
}

export function buildDoctorEmbed(kb, lang = "en") {
  const ui = UI[lang] ?? UI.en;
  return {
    title: ui.doctorTitle,
    description: ui.doctorBody,
    color: EMBED_COLOR,
    footer: { text: `HardKAS v${kb.version}` },
  };
}

export function autocompleteCli(kb, partial = "") {
  const q = partial.trim().toLowerCase().replace(/^hardkas\s+/, "");
  return kb.commands
    .filter((c) => !q || c.path.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
    .slice(0, 25)
    .map((c) => ({
      name: `${c.path} (${c.maturity})`.slice(0, 100),
      value: c.path.slice(0, 100),
    }));
}

export function autocompleteError(kb, partial = "") {
  const q = partial.trim().toLowerCase();
  return kb.errors
    .filter((e) => !q || e.code.toLowerCase().includes(q) || e.cause.toLowerCase().includes(q))
    .slice(0, 25)
    .map((e) => ({
      name: `${e.source === "kaspa-agent-notes" ? "[node] " : ""}${e.code}`.slice(0, 100),
      value: e.code.slice(0, 100),
    }));
}

export function autocompleteNote(kb, partial = "") {
  const q = partial.trim().toLowerCase();
  return (kb.notes ?? [])
    .filter((n) => !q || n.id.toLowerCase().includes(q) || n.title.toLowerCase().includes(q))
    .slice(0, 25)
    .map((n) => ({
      name: `${n.id} — ${n.title}`.slice(0, 100),
      value: n.id.slice(0, 100),
    }));
}
