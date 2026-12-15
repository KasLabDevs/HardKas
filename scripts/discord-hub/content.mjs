// Builds the embeds for each channel from:
//  - content/*.md  (English documentation extracted from the repo)
//  - generated repo data (CLI reference, release notes, CHANGELOG, package.json)
// Every `repo:<path>` link is validated against the repo and converted into a GitHub URL.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EMBED_COLOR, GITHUB_BRANCH, GITHUB_REPO, IDE_REPO, SITE_URL } from "./layout.mjs";

const MAX_DESCRIPTION = 4096;
const MAX_TITLE = 256;

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const readRepo = (root, p) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const githubUrl = (p) => `https://github.com/${GITHUB_REPO}/blob/${GITHUB_BRANCH}/${p.replace(/^\/+/, "")}`;

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  let listKey = null;
  for (const line of m[1].split("\n")) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      meta[listKey].push(item[1].trim());
      continue;
    }
    const kv = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (kv) {
      if (kv[2] === "") {
        listKey = kv[1];
        meta[listKey] = [];
      } else {
        listKey = null;
        meta[kv[1]] = kv[2].trim();
      }
    }
  }
  return { meta, body: text.slice(m[0].length) };
}

/** Variables available in content as {{name}}. */
function repoVars(root) {
  const pkg = JSON.parse(readRepo(root, "package.json"));
  const cliRef = JSON.parse(readRepo(root, "docs/reference/cli.generated.json"));
  return {
    version: pkg.version,
    cliCommandCount: String(cliRef.totalCommands),
    cliGroupCount: String(cliRef.commands.length),
    repoUrl: `https://github.com/${GITHUB_REPO}`,
    ideRepoUrl: `https://github.com/${IDE_REPO}`,
    siteUrl: SITE_URL,
    docsUrl: `${SITE_URL}/docs`,
    ideSiteUrl: `${SITE_URL}/ide/`,
    npmCliUrl: "https://www.npmjs.com/package/@hardkas/cli",
    npmSdkUrl: "https://www.npmjs.com/package/@hardkas/sdk",
    youtubeUrl: "https://www.youtube.com/@kaslabdevs",
    xUrl: "https://x.com/HardKASOfficial",
    kaspaDocsLlmsUrl: "https://docs.kaspa.org/llms.txt",
    kaspaDocsFullUrl: "https://docs.kaspa.org/llms-full.txt",
    kaspaResearchGptUrl: "https://chatgpt.com/g/g-6887632bd778819191d51022323293ea-kaspa-research-gpt-for-kaspa-coin-v6",
    agentNotesRepoUrl: "https://github.com/kasperolabs/kaspa-agent-notes",
  };
}

/** Resolves {{vars}} and `repo:` links (failing if the target path does not exist in the repo). */
function resolveText(root, text, vars, errors, where) {
  return text
    .replace(/\{\{(\w+)\}\}/g, (all, k) => {
      if (!(k in vars)) errors.push(`${where}: unknown variable {{${k}}}`);
      return vars[k] ?? all;
    })
    .replace(/\(repo:([^)#\s]+)(#[^)\s]*)?\)/g, (_, p, anchor = "") => {
      if (!existsSync(join(root, p))) errors.push(`${where}: link repo:${p} does not exist in repo`);
      return `(${githubUrl(p)}${anchor})`;
    });
}

function resolveImage(root, chunk, errors, where) {
  const m = chunk.match(/^<!--\s*image:\s*(\S+)\s*-->\s*$/m);
  if (!m) return { chunk, image: undefined, source: undefined };
  const rel = m[1].trim();
  if (!existsSync(join(root, rel))) {
    errors.push(`${where}: image ${rel} does not exist in repo`);
  }
  const staticPrefix = "apps/docs/static/";
  const url = rel.startsWith(staticPrefix)
    ? `${SITE_URL}/docs/${rel.slice(staticPrefix.length)}`
    : `https://raw.githubusercontent.com/${GITHUB_REPO}/${GITHUB_BRANCH}/${rel}`;
  return { chunk: chunk.replace(m[0], "").trim(), image: { url }, source: rel };
}

function toEmbeds(root, channel, body, vars, errors, file) {
  const chunks = body.split(/^<!--\s*embed\s*-->\s*$/m).map((c) => c.trim()).filter(Boolean);
  return chunks.map((rawChunk, i) => {
    const where = `${file} [embed ${i + 1}]`;
    const { chunk, image } = resolveImage(root, rawChunk, errors, where);
    const titleMatch = chunk.match(/^#\s+(.+)$/m);
    const rawTitle = titleMatch ? titleMatch[1].trim() : undefined;
    const title = rawTitle ? resolveText(root, rawTitle, vars, errors, where) : undefined;
    const description = resolveText(root, titleMatch ? chunk.replace(titleMatch[0], "").trim() : chunk, vars, errors, where);
    if (title && title.length > MAX_TITLE) errors.push(`${where}: title is ${title.length} chars (max ${MAX_TITLE})`);
    if (description.length > MAX_DESCRIPTION) errors.push(`${where}: description is ${description.length} chars (max ${MAX_DESCRIPTION})`);
    return image ? { title, description, image } : { title, description };
  });
}

/** Splits long text into chunks <= max preserving line boundaries. */
function chunkLines(lines, max) {
  const out = [];
  let cur = "";
  for (const l of lines) {
    if (cur.length + l.length + 1 > max && cur) {
      out.push(cur.trimEnd());
      cur = "";
    }
    cur += l + "\n";
  }
  if (cur.trim()) out.push(cur.trimEnd());
  return out;
}

/** CLI reference generated directly from docs/reference/cli.generated.json. */
function generatedCliEmbeds(root) {
  const ref = JSON.parse(readRepo(root, "docs/reference/cli.generated.json"));
  const MATURITY = /\s(stable|beta|preview|alpha|experimental|research|internal)\s*$/;
  const stable = [];
  const walk = (cmds) => {
    for (const c of cmds) {
      const m = (c.description ?? "").match(MATURITY);
      if (m?.[1] === "stable" && !c.subcommands?.length) {
        stable.push(`\`${c.usage.replace(/ \[options\]/, "")}\`\n└ ${c.description.replace(MATURITY, "")}`);
      }
      if (c.subcommands?.length) walk(c.subcommands);
    }
  };
  walk(ref.commands);
  const groups = ref.commands.map((c) => `\`${c.name}\` — ${(c.description ?? "").replace(MATURITY, "")}`);
  const embeds = [];
  chunkLines(
    [
      `The CLI exposes **${ref.totalCommands} commands** across **${ref.commands.length} top-level groups**, generated directly from [cli.generated.json](${githubUrl("docs/reference/cli.generated.json")}) ([Web Reference](${SITE_URL}/docs/reference/cli/)):`,
      "",
      ...groups,
    ],
    MAX_DESCRIPTION - 200
  ).forEach((d, i) => embeds.push({ title: i === 0 ? "🗂️ Command Groups (generated)" : "🗂️ Command Groups (cont.)", description: d }));
  chunkLines(
    [
      "Only commands marked **`stable`** are covered by the release scope. Other maturity levels (`beta`, `preview`, `alpha`, `experimental`, `research`, `internal`, or unlabelled) carry no stability guarantee. Auto-generated list:",
      "",
      ...stable,
    ],
    MAX_DESCRIPTION - 200
  ).forEach((d, i) => embeds.push({ title: i === 0 ? `✅ Stable Commands (${stable.length}, generated)` : "✅ Stable Commands (cont.)", description: d }));
  return { embeds, sources: ["docs/reference/cli.generated.json"] };
}

/** Latest release summary extracted from docs/release/<version>-notes.md and/or CHANGELOG.md. */
function generatedReleaseEmbeds(root) {
  const pkg = JSON.parse(readRepo(root, "package.json"));
  const version = pkg.version;
  const notesRelPath = `docs/release/${version}-notes.md`;
  const hasNotes = existsSync(join(root, notesRelPath));
  const log = readRepo(root, "CHANGELOG.md");
  const sections = log.split(/^## /m).filter((s) => s.startsWith("["));
  const versioned = sections.find((s) => s.startsWith(`[${version}]`));

  if (hasNotes && !versioned) {
    const { body } = parseFrontmatter(readRepo(root, notesRelPath));
    const whatsNew = (body.split(/^## What is new[^\n]*\n/m)[1] ?? "").split(/^## /m)[0];
    const bullets = [...whatsNew.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)].map((m) => `• **${m[1]}**${m[2]}`);
    const lines = [
      `HardKAS **${version}** is the **first stable release** for local-first Kaspa L1 workflows (18 published npm packages, hash version 5, Node.js \`24.22.1\`).`,
      "",
      "**What is new since `0.13.0-rc.3`:**",
      ...bullets,
      "",
      "**Install from npm:**",
      "```bash",
      `npm install --save-dev @hardkas/cli@${version}`,
      `npm install @hardkas/sdk@${version}`,
      "```",
      `📄 [Release Notes (${version})](${githubUrl(notesRelPath)}) · [Web Notes](${SITE_URL}/docs/release/${version}-notes/) · [CHANGELOG](${githubUrl("CHANGELOG.md")}) · [Releases](https://github.com/${GITHUB_REPO}/releases)`,
    ];
    return {
      embeds: [
        {
          title: `🏷️ HardKAS ${version} — First Stable Release`,
          description: chunkLines(lines, MAX_DESCRIPTION)[0],
        },
      ],
      sources: [notesRelPath, "CHANGELOG.md"],
    };
  }

  const target = versioned ?? sections[0];
  const heading = target.split("\n")[0].trim();
  const ver = heading.match(/^\[([^\]]+)\]/)?.[1] ?? version;
  const intro = target.split("\n").slice(1).join("\n").split(/^### /m)[0].trim();
  const subsections = [...target.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim());
  const breaking = (target.split(/^### Breaking\s*$/m)[1] ?? "").split(/^### /m)[0];
  const bullets = [...breaking.matchAll(/^- \*\*(.+?)\*\*/gm)].map((m) => `• ${m[1]}`);
  const lines = [
    `> ${intro.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1").replace(/\n/g, " ").slice(0, 400)}${intro.length > 400 ? "…" : ""}`,
    "",
    ...(bullets.length ? ["**Breaking Changes:**", ...bullets, ""] : []),
    `**Sections:** ${subsections.filter((s) => /^(Breaking|Changed|Added|Security|Fixed|Known open items)$/.test(s)).join(" · ")}`,
    "",
    `📄 [CHANGELOG.md](${githubUrl("CHANGELOG.md")}) · [Releases](https://github.com/${GITHUB_REPO}/releases)`,
  ];
  return {
    embeds: [{ title: `🏷️ HardKAS ${heading.replace(/^\[[^\]]+\]\s*-?\s*/, `${ver} — `)}`.slice(0, MAX_TITLE), description: chunkLines(lines, MAX_DESCRIPTION)[0] }],
    sources: ["CHANGELOG.md"],
  };
}

const GENERATORS = { "cli-reference": generatedCliEmbeds, "latest-release": generatedReleaseEmbeds };

/**
 * Returns { [slug]: { embeds, sources, sourceHashes, contentHash } } and any validation errors.
 */
export function buildContent(root, contentDir) {
  const vars = repoVars(root);
  const errors = [];
  const byChannel = {};
  const files = readdirSync(contentDir).filter((f) => f.endsWith(".md")).sort();
  for (const file of files) {
    const { meta, body } = parseFrontmatter(readFileSync(join(contentDir, file), "utf8").replace(/\r\n/g, "\n"));
    if (!meta.channel) {
      errors.push(`${file}: missing 'channel' in frontmatter`);
      continue;
    }
    const entry = (byChannel[meta.channel] ??= { embeds: [], sources: [] });
    entry.embeds.push(...toEmbeds(root, meta.channel, body, vars, errors, file));
    for (const s of meta.sources ?? []) {
      if (!existsSync(join(root, s))) errors.push(`${file}: source ${s} does not exist in repo`);
      entry.sources.push(s);
    }
    if (meta.generated) {
      const gen = GENERATORS[meta.generated];
      if (!gen) errors.push(`${file}: unknown generator '${meta.generated}'`);
      else {
        const g = gen(root);
        entry.embeds.push(...g.embeds);
        entry.sources.push(...g.sources);
      }
    }
  }
  for (const [slug, entry] of Object.entries(byChannel)) {
    entry.sources = [...new Set(entry.sources)].sort();
    entry.sourceHashes = Object.fromEntries(entry.sources.filter((s) => existsSync(join(root, s))).map((s) => [s, sha256(readRepo(root, s))]));
    entry.embeds = entry.embeds.map((e, i) => ({
      ...e,
      color: EMBED_COLOR,
      footer: { text: `HardKAS Hub · ${slug}#${i + 1} · v${vars.version}` },
    }));
    entry.contentHash = sha256(JSON.stringify(entry.embeds));
  }
  return { byChannel, errors, vars };
}
