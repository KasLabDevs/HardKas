// Language detection, channel-language mapping, cross-language search synonyms,
// and localized UI labels for HardKAS Hub (EN, ES, PT, FR, DE, ZH, JA).

export const LANGUAGES = {
  en: { name: "English", native: "English", flag: "🇬🇧" },
  es: { name: "Spanish", native: "Español", flag: "🇪🇸" },
  pt: { name: "Portuguese", native: "Português", flag: "🇵🇹" },
  fr: { name: "French", native: "Français", flag: "🇫🇷" },
  de: { name: "German", native: "Deutsch", flag: "🇩🇪" },
  zh: { name: "Simplified Chinese", native: "中文", flag: "🇨🇳" },
  ja: { name: "Japanese", native: "日本語", flag: "🇯🇵" },
};

const CHANNEL_LANG_MATCH = [
  [/english/, "en"],
  [/espanol|español|spanish/, "es"],
  [/portugues|português|portuguese/, "pt"],
  [/francais|français|french/, "fr"],
  [/deutsch|german/, "de"],
  [/chinese|zhongwen|中文/, "zh"],
  [/japanese|nihongo|日本語/, "ja"],
];

export function channelLanguage(channelName = "") {
  const norm = channelName.toLowerCase();
  for (const [re, code] of CHANNEL_LANG_MATCH) {
    if (re.test(norm)) return code;
  }
  return undefined;
}

/** Lightweight, deterministic query language detection (falls back to channelLang or "en"). */
export function detectLanguage(text, channelLang) {
  const s = (text ?? "").trim();
  if (!s) return channelLang ?? "en";

  if (/[\u3040-\u30ff]/.test(s)) return "ja";
  if (/[\u4e00-\u9fff]/.test(s)) return "zh";

  const low = ` ${s.toLowerCase()} `;
  if (/[ãõç]/.test(low) || /\b(não|nao|você|voce|transação|transacao|carteira|como faço|posso|configuro|nó|um|uma|para mim|obrigado|olá|ola)\b/.test(low)) {
    return "pt";
  }
  if (/[¿¡ñ]/.test(low) || /\b(cómo|qué|dónde|cuál|puedo|firmo|transacción|contrato|nodo|instalar|ayuda|hola|por qué|el|los|las|como)\b/.test(low)) {
    return "es";
  }
  if (/\b(comment|pourquoi|qu'est|est-ce|signer|déployer|noeud|portefeuille|contrat|avec|dans|bonjour|merci|erreur)\b/.test(low)) {
    return "fr";
  }
  if (/[äöüß]/.test(low) || /\b(wie|warum|kann ich|signieren|bereitstellen|vertrag|fehler|knoten|lokale|transaktion|hallo|danke)\b/.test(low)) {
    return "de";
  }
  if (/\b(how|what|why|where|when|can i|sign|deploy|install|error|contract|covenant|node|wallet|transaction|help|what is)\b/.test(low)) {
    return "en";
  }
  return channelLang ?? "en";
}

// Expands non-English developer terms into English repo keywords across HardKAS + Kaspa Docs + Agent Notes.
// IMPORTANT: Never use /g with RegExp.prototype.test() (stateful lastIndex), and always word-bound Latin terms.
const SYNONYMS = [
  [/\b(?:firmar|firmo|firma|assinar|signer|signieren)\b|签名|署名/, "sign tx signature"],
  [/\b(?:transacci[oó]n|transa[cç][aã]o|transaktion)\b|交易|トランザクション/, "transaction tx plan send"],
  [/\b(?:contrato|contrat|vertrag)\b|合约|コントラクト/, "contract silverscript p2sh deploy spend"],
  [/\b(?:covenants?|pacto)\b/, "covenant toccata genesis transition"],
  [/\b(?:nodo|n[oó]|noeud|knoten)\b|节点|ノード/, "node localnet simnet rusty-kaspad docker"],
  [/\b(?:cartera|billetera|carteira|portefeuille|brieftasche)\b|钱包|ウォレット/, "wallet accounts hd kasware kastle kaspire safety"],
  [/\b(?:instalar|instalo|installieren|installation)\b|安装|インストール/, "install init toolchain node 24.22.1"],
  [/\b(?:compilar|compilo|compiler|kompilieren)\b|编译|コンパイル/, "compile silverc silver compile verify"],
  [/\b(?:desplegar|despliego|implantar|d[eé]ployer|bereitstellen)\b|部署|デプロイ/, "deploy silver deploy checklist"],
  [/\b(?:verificar|verifica|comprobar|v[eé]rifier|pr[uü]fen)\b|验证|検証/, "verify artifact verify consensus integrity"],
  [/\b(?:comisi[oó]n|tarifa|taxa|frais|geb[uü]hr)\b|手续费|手数料/, "fee mass storage compute sompi"],
  [/\b(?:masa|massa|masse)\b|质量|質量/, "mass storage compute gram"],
  [/\b(?:clave|llave|chave|cl[eé]|schl[uü]ssel)\b|私钥|秘密鍵/, "key keystore password hot wallet"],
  [/\b(?:errors?|erros?|erreur|fehler)\b|错误|エラー/, "error code recovery troubleshooting"],
  [/\b(?:pruebas?|testar|tester|testen)\b|测试|テスト/, "test vitest"],
  [/\b(?:simulador|simulado|simulé|simuliert)\b|模拟器|シミュレーター/, "simulator simulated localnet"],
  [/\b(?:seguridad|auditar|redteam|sicherheit|sécurité|segurança)\b|安全|セキュリティ/, "security redteam audit"],
  [/\b(?:fallos?|errores|trampas|gotchas|fehler|pi[eè]ges)\b|陷阱|落とし穴/, "gotchas failures log mistakes"],
  [/\b(?:pagos?|pagamento|paiement|zahlung)\b|支付|支払い/, "payment accept checkout"],
  [/\b(?:ia|ai|agente|assistant|asistente)\b|助手|アシスタント/, "ai llms.txt mcp assistant agent rules"],
  [/\bmainnet\b|メインネット|主网/, "mainnet blocked disabled offline artifact verify"],
  [/\btestnet\b|テストネット|测试网/, "testnet tn10"],
  [/\b(?:broadcast|transmitir|difundir|diffuser|senden)\b|ブロードキャスト|送信|广播|发送/, "broadcast send tx"],
  [/\bsimnet\b|シムネット|ローカルネット/, "simnet localnet rusty-kaspad"],
  [/\bsilverscript\b|シルバースクリプト/, "silverscript covenant contract"],
];

export function expandQueryTerms(query) {
  const low = query.toLowerCase();
  const extra = [];
  for (const [re, add] of SYNONYMS) {
    if (re.test(low)) extra.push(add);
  }
  return extra.length ? `${low} ${extra.join(" ")}` : low;
}

export const UI = {
  en: {
    sources: "Sources",
    noMatch: "I couldn't find an exact match in HardKAS, docs.kaspa.org, or kaspa-agent-notes. Try `/cli`, `/error`, `/notes`, or browse:",
    offTopic: "I specialize in **HardKAS**, **HardKAS IDE**, **Kaspa L1** (`docs.kaspa.org`, `kaspa-agent-notes`), plus **programming, networking, OS/systems, databases, Docker & app troubleshooting**. I don't answer general chat, KAS price/trading, or smart contracts for other blockchains.",
    fallbackBanner: "Instant 3-Corpus Search (0 € offline mode — add GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL for AI answers)",
    rateLimited: "AI rate limit reached for now — showing instant 3-corpus docs search instead (0 €):",
    usage: "Usage",
    maturity: "Maturity",
    arguments: "Arguments",
    options: "Options",
    subcommands: "Subcommands",
    cliNotFound: "No CLI command matched. Try `/cli tx`, `/cli silver`, or browse:",
    cause: "Cause / Meaning",
    solution: "Fix / Solution",
    errorNotFound: "Error not found in HardKAS `errors.md` or `kaspa-agent-notes`. Browse:",
    sections: "Sections",
    notesNotFound: "Guide not found in `kaspa-agent-notes`. Try `/notes 03-silverscript-v1-gotchas` or `/notes 06-redteam-before-deploy`:",
    doctorTitle: "🩺 HardKAS Environment & Quick Checklist",
    doctorBody: [
      "Run these first whenever something fails or before starting a workflow:",
      "```bash\nnode --version            # Must be v24.22.1 exact\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**Core Reminders:**",
      "• **Simulated ≠ Simnet:** `simulated` is synthetic and never consensus proof; use `simnet` (`rusty-kaspad v2.1.0`) for real-node evidence.",
      "• **Mainnet is locked down:** `MAINNET_CONNECTION_DISABLED`, `MAINNET_SIGNING_DISABLED`, `MAINNET_BROADCAST_DISABLED` (offline `artifact verify` only).",
      "• **Need help?** Post your `hardkas doctor --json` output & error in **#🐛-bug-reports**, or check `/notes 06-redteam-before-deploy`.",
    ].join("\n"),
  },
  es: {
    sources: "Fuentes (HardKAS · Kaspa Docs · Agent Notes)",
    noMatch: "No encontré coincidencia exacta en HardKAS, docs.kaspa.org ni kaspa-agent-notes. Prueba `/cli`, `/error`, `/notes` o revisa:",
    offTopic: "Soy especialista en **HardKAS**, **HardKAS IDE**, **Kaspa L1** (`docs.kaspa.org`, `kaspa-agent-notes`), además de **programación, redes, sistemas, bases de datos, Docker y todo lo que pueda fallar al construir tu aplicación**. No respondo chat general, precios/trading ni contratos de otras blockchains.",
    fallbackBanner: "Búsqueda instantánea en 3 fuentes (modo 0 € sin LLM — añade GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL para respuestas IA)",
    rateLimited: "Límite temporal de IA alcanzado — te muestro la búsqueda instantánea directa (0 €):",
    usage: "Uso",
    maturity: "Madurez",
    arguments: "Argumentos",
    options: "Opciones",
    subcommands: "Subcomandos",
    cliNotFound: "No encontré ese comando. Prueba `/cli tx`, `/cli silver` o mira la referencia:",
    cause: "Causa / Significado",
    solution: "Solución",
    errorNotFound: "No encontrado en `errors.md` ni en `kaspa-agent-notes`. Revisa:",
    sections: "Secciones",
    notesNotFound: "Guía no encontrada en `kaspa-agent-notes`. Prueba `/notes 03-silverscript-v1-gotchas` o `/notes 06-redteam-before-deploy`:",
    doctorTitle: "🩺 Checklist rápido de HardKAS",
    doctorBody: [
      "Ejecuta esto primero siempre que algo falle o antes de empezar:",
      "```bash\nnode --version            # Debe ser v24.22.1 exacta\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**Reglas clave:**",
      "• **Simulated ≠ Simnet:** `simulated` es sintético y nunca prueba consenso; usa `simnet` (`rusty-kaspad v2.1.0`) para nodo real.",
      "• **Mainnet bloqueado:** `MAINNET_CONNECTION_DISABLED`, `MAINNET_SIGNING_DISABLED`, `MAINNET_BROADCAST_DISABLED` (solo `artifact verify` offline).",
      "• **¿Necesitas ayuda?** Pega tu `hardkas doctor --json` y el error en **#🐛-bug-reports**, o consulta `/notes 06-redteam-before-deploy`.",
    ].join("\n"),
  },
  pt: {
    sources: "Fontes (HardKAS · Kaspa Docs · Agent Notes)",
    noMatch: "Não encontrei correspondência exata em HardKAS, docs.kaspa.org ou kaspa-agent-notes. Tente `/cli`, `/error`, `/notes`:",
    offTopic: "Sou especialista em **HardKAS**, **HardKAS IDE**, **Kaspa L1** (`docs.kaspa.org`, `kaspa-agent-notes`), além de **programação, redes, sistemas, bancos de dados, Docker e resolução de falhas em aplicações**. Não respondo sobre preços/trading, outros blockchains ou temas gerais.",
    fallbackBanner: "Busca instantânea em 3 fontes (modo 0 € offline — adicione GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL para IA)",
    rateLimited: "Limite temporário de IA atingido — exibindo busca direta nas 3 fontes (0 €):",
    usage: "Uso",
    maturity: "Maturidade",
    arguments: "Argumentos",
    options: "Opções",
    subcommands: "Subcomandos",
    cliNotFound: "Nenhum comando encontrado. Tente `/cli tx`, `/cli silver` ou veja:",
    cause: "Causa / Significado",
    solution: "Solução",
    errorNotFound: "Não encontrado em `errors.md` nem em `kaspa-agent-notes`. Veja:",
    sections: "Seções",
    notesNotFound: "Guia não encontrado em `kaspa-agent-notes`. Tente `/notes 03-silverscript-v1-gotchas`:",
    doctorTitle: "🩺 Checklist rápido do HardKAS",
    doctorBody: [
      "Execute estes comandos primeiro sempre que algo falhar:",
      "```bash\nnode --version            # Deve ser v24.22.1 exata\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**Pontos-chave:**",
      "• **Simulated ≠ Simnet:** `simulated` é sintético e nunca prova consenso; use `simnet` (`rusty-kaspad v2.1.0`).",
      "• **Mainnet bloqueada:** `MAINNET_CONNECTION_DISABLED` / `SIGNING` / `BROADCAST` (apenas `artifact verify` offline).",
      "• **Precisa de ajuda?** Poste `hardkas doctor --json` em **#🐛-bug-reports**, ou veja `/notes 06-redteam-before-deploy`.",
    ].join("\n"),
  },
  fr: {
    sources: "Sources (HardKAS · Kaspa Docs · Agent Notes)",
    noMatch: "Aucune correspondance exacte dans HardKAS, docs.kaspa.org ou kaspa-agent-notes. Essayez `/cli`, `/error`, `/notes` :",
    offTopic: "Je suis spécialisé sur **HardKAS**, **HardKAS IDE**, **Kaspa L1** (`docs.kaspa.org`, `kaspa-agent-notes`), ainsi que sur la **programmation, les réseaux, les systèmes, bases de données, Docker et le débogage d'applications**. Pas de sujets généraux, prix/trading ou autres blockchains.",
    fallbackBanner: "Recherche instantanée sur 3 corpus (mode 0 € hors-ligne — ajoutez GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL pour l'IA)",
    rateLimited: "Limite temporaire de l'IA atteinte — affichage de la recherche directe (0 €) :",
    usage: "Usage",
    maturity: "Maturité",
    arguments: "Arguments",
    options: "Options",
    subcommands: "Sous-commandes",
    cliNotFound: "Aucune commande trouvée. Essayez `/cli tx`, `/cli silver` ou consultez :",
    cause: "Cause / Signification",
    solution: "Solution",
    errorNotFound: "Introuvable dans `errors.md` ou `kaspa-agent-notes`. Consultez :",
    sections: "Sections",
    notesNotFound: "Guide introuvable dans `kaspa-agent-notes`. Essayez `/notes 03-silverscript-v1-gotchas` :",
    doctorTitle: "🩺 Checklist rapide HardKAS",
    doctorBody: [
      "Exécutez ceci en premier en cas de problème :",
      "```bash\nnode --version            # Doit être v24.22.1 exactement\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**Rappels clés :**",
      "• **Simulated ≠ Simnet :** `simulated` est synthétique et ne prouve jamais le consensus ; utilisez `simnet` (`rusty-kaspad v2.1.0`).",
      "• **Mainnet bloqué :** `MAINNET_CONNECTION_DISABLED` / `SIGNING` / `BROADCAST` (`artifact verify` hors-ligne uniquement).",
      "• **Besoin d'aide ?** Partagez `hardkas doctor --json` dans **#🐛-bug-reports**, ou consultez `/notes 06-redteam-before-deploy`.",
    ].join("\n"),
  },
  de: {
    sources: "Quellen (HardKAS · Kaspa Docs · Agent Notes)",
    noMatch: "Kein genauer Treffer in HardKAS, docs.kaspa.org oder kaspa-agent-notes. Probiere `/cli`, `/error`, `/notes`:",
    offTopic: "Ich bin auf **HardKAS**, **HardKAS IDE**, **Kaspa L1** (`docs.kaspa.org`, `kaspa-agent-notes`) sowie **Programmierung, Netzwerke, Systeme, Datenbanken, Docker & App-Troubleshooting** spezialisiert — keine allgemeinen Themen, Preisprognosen oder fremden Blockchains.",
    fallbackBanner: "Sofortsuche in 3 Quellen (0 € Offline-Modus — setze GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL für KI)",
    rateLimited: "KI-Limit vorübergehend erreicht — zeige direkte Dokusuche (0 €):",
    usage: "Verwendung",
    maturity: "Status",
    arguments: "Argumente",
    options: "Optionen",
    subcommands: "Unterbefehle",
    cliNotFound: "Kein CLI-Befehl gefunden. Probiere `/cli tx`, `/cli silver` oder siehe:",
    cause: "Ursache / Bedeutung",
    solution: "Lösung",
    errorNotFound: "Nicht in `errors.md` oder `kaspa-agent-notes` gefunden. Siehe:",
    sections: "Abschnitte",
    notesNotFound: "Leitfaden nicht in `kaspa-agent-notes` gefunden. Probiere `/notes 03-silverscript-v1-gotchas`:",
    doctorTitle: "🩺 HardKAS Kurz-Checkliste",
    doctorBody: [
      "Führe dies zuerst aus, wenn etwas fehlschlägt:",
      "```bash\nnode --version            # Muss exakt v24.22.1 sein\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**Wichtige Hinweise:**",
      "• **Simulated ≠ Simnet:** `simulated` ist synthetisch und kein Konsensnachweis; nutze `simnet` (`rusty-kaspad v2.1.0`).",
      "• **Mainnet gesperrt:** `MAINNET_CONNECTION_DISABLED` / `SIGNING` / `BROADCAST` (nur Offline-`artifact verify`).",
      "• **Hilfe nötig?** Teile `hardkas doctor --json` in **#🐛-bug-reports** oder prüfe `/notes 06-redteam-before-deploy`.",
    ].join("\n"),
  },
  zh: {
    sources: "参考来源 (HardKAS · Kaspa Docs · Agent Notes)",
    noMatch: "在 HardKAS、docs.kaspa.org 和 kaspa-agent-notes 中未找到精确匹配。试试 `/cli`、`/error`、`/notes`：",
    offTopic: "我专注于 **HardKAS**、**HardKAS IDE**、**Kaspa L1**（`docs.kaspa.org`、`kaspa-agent-notes`）以及应用开发所需的**编程、网络、系统、数据库、Docker 与故障排查**，不回答闲聊、币价预测或其他无关公链合约。",
    fallbackBanner: "三库即时检索（0 元离线模式 — 配置 GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL 可启用 AI 回答）",
    rateLimited: "AI 调用暂时达到上限 — 已自动切换为三库即时检索（0 元）：",
    usage: "用法",
    maturity: "稳定级别",
    arguments: "参数",
    options: "选项",
    subcommands: "子命令",
    cliNotFound: "未找到匹配的 CLI 命令。试试 `/cli tx`、`/cli silver` 或查看：",
    cause: "原因 / 含义",
    solution: "解决方案",
    errorNotFound: "在 `errors.md` 或 `kaspa-agent-notes` 中未找到。请参阅：",
    sections: "章节",
    notesNotFound: "在 `kaspa-agent-notes` 中未找到该指南。试试 `/notes 03-silverscript-v1-gotchas`：",
    doctorTitle: "🩺 HardKAS 环境快速检查清单",
    doctorBody: [
      "遇到问题或开始工作流前请先运行：",
      "```bash\nnode --version            # 必须严格为 v24.22.1\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**核心原则：**",
      "• **Simulated ≠ Simnet：** `simulated` 仅用于本地模拟，不是共识证明；真实节点测试请使用 `simnet`（`rusty-kaspad v2.1.0`）。",
      "• **Mainnet 已锁定：** `MAINNET_CONNECTION_DISABLED` / `SIGNING` / `BROADCAST`（仅支持离线 `artifact verify`）。",
      "• **需要帮助？** 在 **#🐛-bug-reports** 贴出 `hardkas doctor --json`，或使用 `/notes 06-redteam-before-deploy`。",
    ].join("\n"),
  },
  ja: {
    sources: "参照元 (HardKAS · Kaspa Docs · Agent Notes)",
    noMatch: "HardKAS・docs.kaspa.org・kaspa-agent-notes に一致する情報が見つかりませんでした。`/cli`、`/error`、`/notes` をお試しください：",
    offTopic: "私は **HardKAS**、**HardKAS IDE**、**Kaspa L1**（`docs.kaspa.org`、`kaspa-agent-notes`）に加え、アプリ構築に伴う**プログラミング・ネットワーク・システム・DB・Docker・障害対応**を専門としています。雑談、価格予想、他チェーンのコントラクトには回答しません。",
    fallbackBanner: "3ソース即時検索（0円オフラインモード — GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY / OLLAMA_BASE_URL で AI 回答が有効になります）",
    rateLimited: "AI の一時利用上限に達しました — 3ソース即時検索に切り替えます（0円）：",
    usage: "使い方",
    maturity: "安定度",
    arguments: "引数",
    options: "オプション",
    subcommands: "サブコマンド",
    cliNotFound: "該当する CLI コマンドが見つかりません。`/cli tx` や `/cli silver` をお試しください：",
    cause: "原因 / 意味",
    solution: "解決策",
    errorNotFound: "`errors.md` および `kaspa-agent-notes` に見つかりません。以下をご確認ください：",
    sections: "セクション",
    notesNotFound: "`kaspa-agent-notes` に該当ガイドが見つかりません。`/notes 03-silverscript-v1-gotchas` などをお試しください：",
    doctorTitle: "🩺 HardKAS 環境チェックリスト",
    doctorBody: [
      "問題が発生したときや作業前にまず実行してください：",
      "```bash\nnode --version            # 厳密に v24.22.1 が必要\nnpx hardkas doctor --json\nnpx hardkas silver doctor --network simnet --json\n```",
      "**重要なルール：**",
      "• **Simulated ≠ Simnet：** `simulated` はローカル模擬でありコンセンサス証明ではありません。実ノード検証には `simnet`（`rusty-kaspad v2.1.0`）を使用してください。",
      "• **Mainnet ロック中：** `MAINNET_CONNECTION_DISABLED` / `SIGNING` / `BROADCAST`（オフラインの `artifact verify` のみ可能）。",
      "• **サポートが必要ですか？** `hardkas doctor --json` を **#🐛-bug-reports** に投稿するか、`/notes 06-redteam-before-deploy` をご覧ください。",
    ].join("\n"),
  },
};
