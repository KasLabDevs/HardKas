#!/usr/bin/env node
// Builds the unified, deterministic knowledge base (`kb.generated.json`) from 3 real sources:
//  1. HardKAS 1.0.0 repository (`README.md`, `docs/**/*.md`, `cli.generated.json`, `errors.md`)
//  2. Official Kaspa LLM docs (`https://docs.kaspa.org/llms-full.txt`)
//  3. KasperoLabs Kaspa Agent Notes (`https://github.com/kasperolabs/kaspa-agent-notes`)
//
// Usage:
//   node scripts/discord-hub/build-kb.mjs            # uses cached external corpora if present, else fetches
//   node scripts/discord-hub/build-kb.mjs --refresh  # force re-fetch external corpora
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GITHUB_BRANCH, GITHUB_REPO, SITE_URL } from "./layout.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const OUT_PATH = join(HERE, "kb.generated.json");
const CACHE_DIR = join(ROOT, ".tmp", "discord-hub", "sources");
const REFRESH = process.argv.includes("--refresh");

const KASPA_DOCS_LLMS_URL = "https://docs.kaspa.org/llms-full.txt";
const AGENT_NOTES_LLMS_URL = "https://raw.githubusercontent.com/kasperolabs/kaspa-agent-notes/main/llms-full.txt";
const AGENT_NOTES_REPO = "https://github.com/kasperolabs/kaspa-agent-notes";

const MATURITY_RE = /\s(stable|beta|preview|alpha|experimental|research|internal)\s*$/;
const EXCLUDED_DIRS = new Set(["internal", "community", "migrations", "proposals"]);

const readNorm = (abs) => readFileSync(abs, "utf8").replace(/\r\n/g, "\n");

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { title: undefined, body: text };
  const titleMatch = m[1].match(/^title:\s*["']?(.+?)["']?\s*$/m);
  return { title: titleMatch?.[1]?.trim(), body: text.slice(m[0].length) };
}

function docUrls(relPath) {
  const clean = relPath.replace(/\\/g, "/");
  const githubUrl = `https://github.com/${GITHUB_REPO}/blob/${GITHUB_BRANCH}/${clean}`;
  let webUrl = `${SITE_URL}/docs/`;
  if (clean === "README.md") webUrl = SITE_URL;
  else if (clean === "docs/README.md") webUrl = `${SITE_URL}/docs/`;
  else if (clean.startsWith("docs/")) {
    const sub = clean.slice("docs/".length).replace(/\.md$/, "");
    webUrl = sub.endsWith("/index") ? `${SITE_URL}/docs/${sub.slice(0, -"/index".length)}/` : `${SITE_URL}/docs/${sub}/`;
  }
  return { webUrl, githubUrl };
}

function collectMarkdownFiles(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      if (!EXCLUDED_DIRS.has(name)) collectMarkdownFiles(abs, out);
    } else if (name.endsWith(".md")) {
      out.push(abs);
    }
  }
  return out;
}

/** Splits markdown into ~900-char section chunks without breaking fenced code blocks. */
function chunkMarkdownBody({ corpus, docTitle, relPath, webUrl, githubUrl, body }) {
  const lines = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<img[^>]*>/g, "")
    .split("\n");

  const sections = [];
  let heading = docTitle;
  let buf = [];
  let inFence = false;

  const flush = () => {
    const text = buf.join("\n").trim();
    buf = [];
    if (!text || text.length < 25) return;
    if (text.length <= 920) {
      sections.push({ heading, text });
      return;
    }
    let cur = "";
    let subFence = false;
    for (const line of text.split("\n")) {
      if (line.trim().startsWith("```")) subFence = !subFence;
      if (cur.length + line.length + 1 > 880 && cur.length > 200 && !subFence) {
        sections.push({ heading, text: cur.trim() });
        cur = "";
      }
      cur += line + "\n";
    }
    if (cur.trim().length >= 25) sections.push({ heading, text: cur.trim() });
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) inFence = !inFence;
    const h = !inFence && line.match(/^#{1,3}\s+(.+)$/);
    if (h) {
      flush();
      heading = h[1].replace(/<[^>]+>/g, "").trim();
    } else {
      buf.push(line);
    }
  }
  flush();

  return sections.map((s, idx) => ({
    id: `${corpus}:${relPath}#${idx}`,
    corpus,
    docTitle,
    heading: s.heading,
    path: relPath,
    webUrl,
    githubUrl,
    text: s.text,
  }));
}

function buildCliEntries() {
  const ref = JSON.parse(readNorm(join(ROOT, "docs/reference/cli.generated.json")));
  const entries = [];
  const walk = (cmds) => {
    for (const c of cmds) {
      const m = (c.description ?? "").match(MATURITY_RE);
      const maturity = m ? m[1] : "unlabelled";
      const description = (c.description ?? "").replace(MATURITY_RE, "").trim();
      const hasSubs = Array.isArray(c.subcommands) && c.subcommands.length > 0;
      if (!hasSubs || c.path.split(" ").length >= 2) {
        entries.push({
          path: c.path,
          name: c.name,
          maturity,
          description,
          usage: c.usage ?? c.path,
          isGroup: hasSubs,
          subcommands: hasSubs ? c.subcommands.map((s) => s.name) : undefined,
          arguments: (c.arguments ?? []).map((a) => ({ name: a.name, description: a.description ?? "" })),
          options: (c.options ?? [])
            .filter((o) => !o.flags?.includes("-h, --help"))
            .slice(0, 12)
            .map((o) => ({ flags: o.flags, description: o.description ?? "" })),
        });
      }
      if (hasSubs) walk(c.subcommands);
    }
  };
  walk(ref.commands);
  return { totalCommands: ref.totalCommands, groupCount: ref.commands.length, entries };
}

function buildHardkasErrors() {
  const raw = readNorm(join(ROOT, "docs/reference/errors.md"));
  const { body } = parseFrontmatter(raw);
  const errors = [];
  const parts = body.split(/^### /m).slice(1);
  for (const part of parts) {
    const firstLine = part.split("\n")[0];
    const codes = [...firstLine.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]);
    if (!codes.length) continue;
    const text = part.slice(firstLine.length).trim();
    const causeMatch = text.match(/\*\*Cause:\*\*\s*([\s\S]*?)(?=\n\*\*Solution:|\n###|$)/);
    const solMatch = text.match(/\*\*Solution:\*\*\s*([\s\S]*?)(?=\n###|$)/);
    const cause = (causeMatch?.[1] ?? text).trim().slice(0, 900);
    const solution = (solMatch?.[1] ?? "").trim().slice(0, 900);
    for (const code of codes) {
      errors.push({
        source: "hardkas",
        code,
        aliases: codes.length > 1 ? codes : undefined,
        cause,
        solution,
        webUrl: `${SITE_URL}/docs/reference/errors/#${code.toLowerCase()}`,
        githubUrl: `https://github.com/${GITHUB_REPO}/blob/${GITHUB_BRANCH}/docs/reference/errors.md`,
      });
    }
  }
  return errors;
}

async function fetchOrReadCache(filename, url) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = join(CACHE_DIR, filename);
  if (!REFRESH && existsSync(cachePath)) {
    return readNorm(cachePath);
  }
  const res = await fetch(url);
  if (!res.ok) {
    if (existsSync(cachePath)) {
      console.warn(`⚠️ Failed to fetch ${url} (HTTP ${res.status}); using cached ${filename}`);
      return readNorm(cachePath);
    }
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const text = (await res.text()).replace(/\r\n/g, "\n");
  writeFileSync(cachePath, text);
  return text;
}

/** Parses `docs.kaspa.org/llms-full.txt` where pages begin with `# Page Title (/route)`. */
function parseKaspaDocsCorpus(raw) {
  const chunks = [];
  const pageRegex = /^# (.+?) \((\/[^)\s]*)\)\s*$/gm;
  const matches = [...raw.matchAll(pageRegex)];
  for (let i = 0; i < matches.length; i++) {
    const title = matches[i][1].trim();
    const route = matches[i][2].trim();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : raw.length;
    const body = raw.slice(start, end).trim();
    if (!body) continue;
    const webUrl = `https://docs.kaspa.org${route === "/" ? "" : route}`;
    chunks.push(
      ...chunkMarkdownBody({
        corpus: "kaspa-docs",
        docTitle: `Kaspa Docs: ${title}`,
        relPath: route,
        webUrl,
        githubUrl: webUrl,
        body,
      })
    );
  }
  return chunks;
}

/** Parses `kasperolabs/kaspa-agent-notes/llms-full.txt` separated by `<!-- FILE: <name> -->`. */
function parseAgentNotesCorpus(raw) {
  const chunks = [];
  const notes = [];
  const nodeErrors = [];
  const fileParts = raw.split(/^<!-- FILE: ([^\s]+) -->\s*$/gm);
  // fileParts = [preamble, name1, body1, name2, body2, ...]
  for (let i = 1; i < fileParts.length; i += 2) {
    const file = fileParts[i].trim();
    const body = (fileParts[i + 1] ?? "").trim();
    if (!body || file === "AGENTS.md") continue;
    const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? file;
    const url = `${AGENT_NOTES_REPO}/blob/main/${file}`;
    const summary = body
      .replace(/^#.*$/m, "")
      .replace(/```[\s\S]*?```/g, "")
      .trim()
      .split(/\n\s*\n/)
      .slice(0, 2)
      .join("\n\n")
      .slice(0, 700);
    const headings = [...body.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()).slice(0, 10);

    notes.push({
      id: file.replace(/\.md$/, ""),
      file,
      title: h1,
      url,
      summary,
      headings,
    });

    // Extract node error message table rows from 13-node-error-messages.md
    if (file === "13-node-error-messages.md") {
      for (const line of body.split("\n")) {
        if (!line.startsWith("|")) continue;
        const cols = line.split("|").map((c) => c.trim()).filter((_, idx, arr) => idx > 0 && idx < arr.length - 1);
        if (cols.length < 3) continue;
        const msg = cols[0];
        if (!msg || msg.startsWith("Message") || /^[-:]+$/.test(msg)) continue;
        const cleanMsg = msg.replace(/`/g, "").trim();
        nodeErrors.push({
          source: "kaspa-agent-notes",
          code: cleanMsg.slice(0, 120),
          cause: cols[1],
          solution: cols[2] + (cols[3] ? ` (ref: ${cols[3]})` : ""),
          webUrl: url,
          githubUrl: url,
        });
      }
    }

    chunks.push(
      ...chunkMarkdownBody({
        corpus: "kaspa-agent-notes",
        docTitle: `Agent Notes: ${h1}`,
        relPath: file,
        webUrl: url,
        githubUrl: url,
        body,
      })
    );
  }
  return { chunks, notes, nodeErrors };
}

export async function buildKnowledgeBase() {
  const pkg = JSON.parse(readNorm(join(ROOT, "package.json")));
  const cli = buildCliEntries();
  const hardkasErrors = buildHardkasErrors();

  const mdFiles = [
    join(ROOT, "README.md"),
    ...collectMarkdownFiles(join(ROOT, "docs")).filter((p) => {
      const rel = relative(ROOT, p).replace(/\\/g, "/");
      return rel !== "docs/reference/cli.md" && rel !== "docs/reference/errors.md";
    }),
  ].filter((p) => existsSync(p));

  const hardkasChunks = [];
  for (const abs of mdFiles) {
    const rel = relative(ROOT, abs).replace(/\\/g, "/");
    const raw = readNorm(abs);
    const { title: fmTitle, body } = parseFrontmatter(raw);
    const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.replace(/<[^>]+>/g, "").trim();
    const { webUrl, githubUrl } = docUrls(rel);
    hardkasChunks.push(
      ...chunkMarkdownBody({
        corpus: "hardkas",
        docTitle: fmTitle ?? h1 ?? rel,
        relPath: rel,
        webUrl,
        githubUrl,
        body,
      })
    );
  }

  const [kaspaDocsRaw, agentNotesRaw] = await Promise.all([
    fetchOrReadCache("docs.kaspa.org-llms-full.txt", KASPA_DOCS_LLMS_URL),
    fetchOrReadCache("kaspa-agent-notes-llms-full.txt", AGENT_NOTES_LLMS_URL),
  ]);

  const kaspaDocsChunks = parseKaspaDocsCorpus(kaspaDocsRaw);
  const agentNotes = parseAgentNotesCorpus(agentNotesRaw);

  const chunks = [...hardkasChunks, ...kaspaDocsChunks, ...agentNotes.chunks];
  const errors = [...hardkasErrors, ...agentNotes.nodeErrors];

  return {
    schema: "hardkas.discordHub.kb.v2",
    version: pkg.version,
    totalCommands: cli.totalCommands,
    groupCount: cli.groupCount,
    counts: {
      hardkasChunks: hardkasChunks.length,
      kaspaDocsChunks: kaspaDocsChunks.length,
      agentNotesChunks: agentNotes.chunks.length,
      hardkasErrors: hardkasErrors.length,
      nodeErrors: agentNotes.nodeErrors.length,
      notes: agentNotes.notes.length,
    },
    commands: cli.entries,
    errors,
    notes: agentNotes.notes,
    chunks,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kb = await buildKnowledgeBase();
  const json = JSON.stringify(kb);
  writeFileSync(OUT_PATH, json + "\n");
  const kbKb = Math.round(Buffer.byteLength(json) / 1024);
  console.log(
    `✅ Built KB v${kb.version}: ${kb.chunks.length} total chunks (HardKAS ${kb.counts.hardkasChunks} + Kaspa Docs ${kb.counts.kaspaDocsChunks} + Agent Notes ${kb.counts.agentNotesChunks}), ${kb.commands.length} CLI entries, ${kb.errors.length} errors (${kb.counts.hardkasErrors} typed + ${kb.counts.nodeErrors} node), ${kb.notes.length} agent notes → ${relative(ROOT, OUT_PATH)} (${kbKb} KB, sha256 ${createHash("sha256").update(json).digest("hex").slice(0, 12)}…)`
  );
}
