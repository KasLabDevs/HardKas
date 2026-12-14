// HardKAS Discord server structure.
// Each channel is identified by its `slug` (or any of its `aliases`): existing channels
// are renamed/updated in place; nothing is ever deleted.

export const GITHUB_REPO = "KasLabDevs/HardKas";
export const GITHUB_BRANCH = "main";
export const IDE_REPO = "KasLabDevs/HardKasIDE";
export const SITE_URL = "https://hardkas.dev";
export const EMBED_COLOR = 0x49eacb; // Kaspa teal

/** @typedef {"docs" | "forum" | "announcements" | "chat" | "voice"} ChannelKind */

export const LAYOUT = [
  {
    category: "👋 START HERE",
    aliases: ["Información"],
    channels: [
      {
        slug: "welcome-and-rules",
        aliases: ["bienvenida-y-reglas"],
        emoji: "👋",
        kind: "docs",
        topic: "Welcome to HardKAS Hub (v1.0.0) — server guide, rules, and security notices.",
      },
      {
        slug: "announcements",
        aliases: ["anuncios"],
        emoji: "📣",
        kind: "announcements",
        topic: "Official announcements and major milestones from the HardKAS team.",
      },
      {
        slug: "resources",
        aliases: ["recursos"],
        emoji: "🔗",
        kind: "docs",
        topic: "Official links: hardkas.dev, GitHub, HardKAS IDE, AI llms.txt, npm packages, examples & Builder Labs.",
      },
    ],
  },
  {
    category: "📘 HARDKAS · DOCS",
    aliases: [],
    channels: [
      { slug: "what-is-hardkas", emoji: "📌", kind: "docs", topic: "What HardKAS 1.0.0 is, what problem it solves, and what it deliberately does not do." },
      { slug: "quickstart", emoji: "🚀", kind: "docs", topic: "Install @hardkas/cli@1.0.0 & @hardkas/sdk@1.0.0 and execute your first transaction in 5 minutes." },
      { slug: "cli-commands", emoji: "💻", kind: "docs", topic: "All 272 HardKAS CLI commands across 53 groups, happy paths, and stability labels." },
      { slug: "documentation", emoji: "📚", kind: "docs", topic: "Full documentation map synced with hardkas.dev/docs and docs/ in the repository." },
      { slug: "silverscript-covenants", emoji: "🧩", kind: "docs", topic: "SilverScript (silverc v1.0.0), Toccata covenants (1:1, 1:N, N:M), KCC-20, timelocks & ZK locks." },
      { slug: "simnet-testnet", emoji: "🧪", kind: "docs", topic: "Develop without real funds: simulated ledger, localnet/simnet, Testnet-10 opt-in & browser wallets." },
      { slug: "verify-your-tx", emoji: "🔍", kind: "docs", topic: "Immutable artifacts, identifiers, transaction states, verification levels & offline replay." },
      { slug: "hardkas-ide", emoji: "🖥️", kind: "docs", topic: "HardKAS IDE desktop workbench: SilverScript editor, Covenant Graph, Deploy & Run, and MCP server." },
      { slug: "build-with-ai", emoji: "🤖", kind: "docs", topic: "Build on Kaspa with AI agents: llms.txt, Claude Code, Cursor, IDE MCP server & canonical workflows." },
    ],
  },
  {
    category: "🛠️ HARDKAS · COMMUNITY",
    aliases: ["🛠️ HARDKAS · COMUNIDAD"],
    channels: [
      {
        slug: "bug-reports",
        emoji: "🐛",
        kind: "forum",
        topic: "Report HardKAS bugs using the issue template (include hardkas doctor output & typed error code).",
        tags: ["cli", "sdk", "ide", "simulator", "localnet", "testnet-10", "silverscript", "docs"],
      },
      {
        slug: "feature-requests",
        emoji: "🗳️",
        kind: "forum",
        topic: "Propose features driven by a real application requirement (applications define the SDK).",
        tags: ["cli", "sdk", "ide", "plugin", "template", "builder-lab"],
      },
      {
        slug: "releases",
        emoji: "📢",
        kind: "announcements",
        topic: "HardKAS release announcements, npm updates, and changelog highlights from GitHub.",
      },
    ],
  },
  {
    category: "💬 DISCUSSION",
    aliases: ["Canales de texto"],
    channels: [
      {
        slug: "general",
        aliases: ["general"],
        emoji: "💬",
        kind: "chat",
        topic: "General discussion about HardKAS 1.0.0, Kaspa L1 development, SilverScript, and building apps.",
      },
      {
        slug: "showcase-and-labs",
        aliases: ["no-relacionado", "off-topic"],
        emoji: "🛠️",
        kind: "chat",
        topic: "Share what you are building on Kaspa L1: Builder Labs, covenants, plugins, scripts, and experiments.",
      },
    ],
  },
  {
    category: "🤖 ASK AI",
    aliases: ["🌍 COMMUNITIES", "🌍 REGIONAL COMMUNITIES"],
    channels: [
      { slug: "english", aliases: ["english"], emoji: "🇬🇧", kind: "chat", lang: "en", topic: "Ask HardKAS AI in English · /ask, /cli, /error, /notes, /doctor." },
      { slug: "espanol", aliases: ["espanol", "español"], name: "🇪🇸-español", emoji: "🇪🇸", kind: "chat", lang: "es", topic: "Pregunta a la IA de HardKAS en español · /ask, /cli, /error, /notes, /doctor." },
      { slug: "portugues", aliases: ["portugues", "português"], name: "🇵🇹-português", emoji: "🇵🇹", kind: "chat", lang: "pt", topic: "Pergunte à IA do HardKAS em português · /ask, /cli, /error, /notes, /doctor." },
      { slug: "francais", aliases: ["francais", "français"], name: "🇫🇷-français", emoji: "🇫🇷", kind: "chat", lang: "fr", topic: "Posez vos questions à l'IA HardKAS en français · /ask, /cli, /error, /notes, /doctor." },
      { slug: "deutsch", aliases: ["deutsch"], emoji: "🇩🇪", kind: "chat", lang: "de", topic: "Frag die HardKAS-KI auf Deutsch · /ask, /cli, /error, /notes, /doctor." },
      { slug: "chinese", aliases: ["chinese", "中文"], name: "🇨🇳-中文", emoji: "🇨🇳", kind: "chat", lang: "zh", topic: "用中文向 HardKAS AI 提问 · /ask, /cli, /error, /notes, /doctor。" },
      { slug: "japanese", aliases: ["japanese", "日本語"], name: "🇯🇵-日本語", emoji: "🇯🇵", kind: "chat", lang: "ja", topic: "日本語で HardKAS AI に質問 · /ask, /cli, /error, /notes, /doctor。" },
    ],
  },
  {
    category: "🔊 VOICE",
    aliases: ["Canales de voz"],
    channels: [
      {
        slug: "Lounge",
        aliases: ["lounge"],
        name: "🔊 Lounge",
        kind: "voice",
      },
      {
        slug: "Dev Hangout",
        aliases: ["sala-de-reuniones", "dev-hangout"],
        name: "🎙️ Dev Hangout",
        kind: "voice",
      },
    ],
  },
];

// Server roles (created once if missing; never overwrites permissions of existing roles).
export const ROLES = [
  { name: "🛡️ Maintainer", color: 0x49eacb, hoist: true, mentionable: false },
  { name: "🔧 Contributor", color: 0x38bdf8, hoist: true, mentionable: false },
  { name: "🧪 Builder", color: 0xa78bfa, hoist: true, mentionable: false },
  { name: "📢 Release Ping", color: 0xf59e0b, hoist: false, mentionable: true },
];

// Discord permission bits used in channel overwrites.
export const PERM = {
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
};
