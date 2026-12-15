#!/usr/bin/env node
// HardKAS Hub: synchronizes the Discord server with real content from the repository.
//
//   node scripts/discord-hub/sync.mjs                      # plan (dry-run): changes nothing
//   node scripts/discord-hub/sync.mjs --apply              # apply the plan
//   node scripts/discord-hub/sync.mjs --apply --setup-github-webhook
//   node scripts/discord-hub/sync.mjs --offline            # validate/generate content only, no Discord
//
// Guarantees: never deletes channels or messages created by users;
// idempotent (re-running only edits what changed in the repo).
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildContent, sha256 } from "./content.mjs";
import { LAYOUT, PERM, ROLES } from "./layout.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const args = new Set(process.argv.slice(2));
const APPLY = args.has("--apply");
const OFFLINE = args.has("--offline");
const SETUP_WEBHOOK = args.has("--setup-github-webhook");
const ENV_PATH = join(ROOT, ".env");
const REPORT_PATH = join(ROOT, ".tmp", "discord-hub", APPLY ? "sync-report.json" : "sync-plan.json");
const WEBHOOK_NAME = "GitHub Releases";
const HUB_FOOTER = "HardKAS Hub · ";
const FORUM_GUIDE_TITLE = "📋 Read First: Issue Template";
const FORUM_GUIDE_ALIASES = ["📋 Lee esto primero: plantilla"];

const CH = { TEXT: 0, VOICE: 2, CATEGORY: 4, ANNOUNCEMENT: 5, FORUM: 15 };

// ---------- utilities ----------
function loadEnv(path) {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^\s*[A-Z0-9_]+\s*=/.test(l))
      .map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
      })
  );
}

const normalizeName = (name) =>
  name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
const channelName = (c) => c.name ?? `${c.emoji}-${c.slug}`;
const log = (...a) => console.log(...a);
const sameEmbed = (a, b) =>
  (a?.title ?? "") === (b?.title ?? "") &&
  (a?.description ?? "") === (b?.description ?? "") &&
  (a?.color ?? 0) === (b?.color ?? 0) &&
  (a?.image?.url ?? "") === (b?.image?.url ?? "") &&
  (a?.footer?.text ?? "") === (b?.footer?.text ?? "");

function makeApi(token) {
  return async function api(method, path, body) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(`https://discord.com/api/v10${path}`, {
        method,
        headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 429) {
        const { retry_after = 1 } = await res.json().catch(() => ({}));
        await new Promise((r) => setTimeout(r, Math.ceil(retry_after * 1000) + 100));
        continue;
      }
      const data = res.status === 204 ? null : await res.json().catch(() => null);
      if (!res.ok) {
        const err = new Error(`${method} ${path} -> HTTP ${res.status}: ${JSON.stringify(data)}`);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    }
    throw new Error(`${method} ${path}: too many rate-limit retries`);
  };
}

// ---------- content ----------
const { byChannel, errors, vars } = buildContent(ROOT, join(HERE, "content"));
const layoutSlugs = LAYOUT.flatMap((g) => g.channels.map((c) => c.slug));
for (const slug of Object.keys(byChannel)) {
  if (!layoutSlugs.includes(slug)) errors.push(`content: channel '${slug}' is not in layout.mjs`);
}
if (errors.length) {
  console.error("❌ Content validation failed:\n" + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
log(`📦 HardKAS v${vars.version} content: ${Object.values(byChannel).reduce((n, c) => n + c.embeds.length, 0)} embeds across ${Object.keys(byChannel).length} channels`);

const report = {
  schema: "hardkas.discordHub.syncReport.v1",
  mode: OFFLINE ? "offline" : APPLY ? "apply" : "dry-run",
  hardkasVersion: vars.version,
  channels: Object.fromEntries(
    Object.entries(byChannel).map(([slug, c]) => [slug, { contentHash: c.contentHash, embeds: c.embeds.length, sourceHashes: c.sourceHashes, actions: [] }])
  ),
  structure: [],
};

function writeReport() {
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  const body = JSON.stringify(report, null, 2);
  writeFileSync(REPORT_PATH, body + "\n");
  log(`\n🧾 Report: ${REPORT_PATH.replace(ROOT, ".")} (sha256 ${sha256(body).slice(0, 16)}…)`);
}

if (OFFLINE) {
  for (const [slug, c] of Object.entries(byChannel)) {
    log(`\n#${slug}  (${c.embeds.length} embeds, sources: ${c.sources.join(", ")})`);
    for (const e of c.embeds) log(`   • ${e.title ?? "(untitled)"}  [${e.description.length} chars]`);
  }
  writeReport();
  process.exit(0);
}

// ---------- Discord ----------
const env = loadEnv(ENV_PATH);
const token = process.env.DISCORD_BOT_TOKEN ?? env.DISCORD_BOT_TOKEN;
if (!token || token.startsWith("PEGA_AQUI")) {
  console.error("❌ Missing DISCORD_BOT_TOKEN in .env (or use --offline to validate content without Discord)");
  process.exit(1);
}
const api = makeApi(token);
const me = await api("GET", "/users/@me");
let guildId = process.env.DISCORD_GUILD_ID ?? env.DISCORD_GUILD_ID;
if (!guildId) {
  const guilds = await api("GET", "/users/@me/guilds");
  if (guilds.length !== 1) {
    console.error(`❌ Bot is in ${guilds.length} servers; set DISCORD_GUILD_ID in .env`);
    process.exit(1);
  }
  guildId = guilds[0].id;
}
const guild = await api("GET", `/guilds/${guildId}`);
log(`🤖 ${me.username} → server "${guild.name}"  ·  mode: ${APPLY ? "APPLY" : "PLAN (dry-run, changes nothing)"}\n`);
report.guild = { id: guildId, name: guild.name };

let channels = await api("GET", `/guilds/${guildId}/channels`);
const act = (slug, msg) => {
  log(`  ${APPLY ? "✔" : "→"} ${msg}`);
  if (slug && report.channels[slug]) report.channels[slug].actions.push(msg);
  else report.structure.push(msg);
};

const readOnlyOverwrites = [
  { id: guildId, type: 0, allow: "0", deny: String(PERM.SEND_MESSAGES | PERM.CREATE_PUBLIC_THREADS) },
  { id: me.id, type: 1, allow: String(PERM.SEND_MESSAGES | PERM.EMBED_LINKS | PERM.MANAGE_MESSAGES | PERM.READ_MESSAGE_HISTORY), deny: "0" },
];

async function createChannel(payload, fallbackType) {
  try {
    return await api("POST", `/guilds/${guildId}/channels`, payload);
  } catch (e) {
    if (fallbackType === undefined || e.status !== 400) throw e;
    log(`    (channel type ${payload.type} unavailable on this server; creating as text channel)`);
    return await api("POST", `/guilds/${guildId}/channels`, { ...payload, type: fallbackType, available_tags: undefined });
  }
}

// 0) Roles
log(`🎭 Roles`);
const existingRoles = await api("GET", `/guilds/${guildId}/roles`);
for (const r of ROLES) {
  const found = existingRoles.find((er) => er.name === r.name);
  if (found) {
    log(`  = ${r.name} already exists`);
  } else {
    act(null, `create role "${r.name}"`);
    if (APPLY) await api("POST", `/guilds/${guildId}/roles`, r);
  }
}

// 1) Structure: categories, channels, and ordering
const resolved = {}; // slug -> { channel | null, spec }
const positionUpdates = [];
for (const [catIdx, group] of LAYOUT.entries()) {
  log(`📁 ${group.category}`);
  const matchNames = [group.category, ...(group.aliases ?? [])];
  let category = channels.find((c) => c.type === CH.CATEGORY && matchNames.includes(c.name));
  if (!category) {
    act(null, `create category "${group.category}"`);
    if (APPLY) {
      category = await api("POST", `/guilds/${guildId}/channels`, { name: group.category, type: CH.CATEGORY, position: catIdx });
      channels.push(category);
    }
  } else if (category.name !== group.category) {
    act(null, `rename category "${category.name}" → "${group.category}"`);
    if (APPLY) category = await api("PATCH", `/channels/${category.id}`, { name: group.category });
  }
  if (category && category.position !== catIdx) {
    positionUpdates.push({ id: category.id, position: catIdx });
  }

  for (const [chIdx, spec] of group.channels.entries()) {
    const matchSlugs = new Set([spec.slug, ...(spec.aliases ?? [])].map(normalizeName).filter(Boolean));
    const matchRaw = new Set([channelName(spec), ...(spec.aliases ?? [])]);
    const desiredName = channelName(spec);
    const readOnly = spec.kind === "docs" || spec.kind === "announcements";
    let existing = channels.find(
      (c) => c.type !== CH.CATEGORY && (matchRaw.has(c.name) || matchSlugs.has(normalizeName(c.name)))
    );
    if (existing) {
      const patch = {};
      if (existing.name !== desiredName) patch.name = desiredName;
      if (spec.topic !== undefined && (existing.topic ?? "") !== spec.topic) patch.topic = spec.topic;
      if (category && existing.parent_id !== category.id) patch.parent_id = category.id;
      if (readOnly && !existing.permission_overwrites?.some((o) => o.id === guildId && (BigInt(o.deny ?? 0) & PERM.SEND_MESSAGES) !== 0n)) {
        patch.permission_overwrites = readOnlyOverwrites;
      }
      if (spec.kind === "forum" && spec.tags?.length && existing.type === CH.FORUM) {
        const curTags = existing.available_tags ?? [];
        const curNames = new Set(curTags.map((t) => t.name));
        const missing = spec.tags.filter((name) => !curNames.has(name)).map((name) => ({ name }));
        if (missing.length) patch.available_tags = [...curTags, ...missing];
      }
      if (Object.keys(patch).length) {
        const desc = [
          patch.name ? `rename "${existing.name}" → "${desiredName}"` : null,
          patch.topic !== undefined ? "update topic" : null,
          patch.parent_id ? `move to "${group.category}"` : null,
          patch.permission_overwrites ? "set read-only for @everyone" : null,
          patch.available_tags ? `add forum tag(s)` : null,
        ]
          .filter(Boolean)
          .join(", ");
        act(spec.slug, `#${existing.name}: ${desc}`);
        if (APPLY) existing = await api("PATCH", `/channels/${existing.id}`, patch);
      } else {
        log(`  = #${existing.name} already up to date`);
      }
      if (existing.position !== chIdx) {
        positionUpdates.push({ id: existing.id, position: chIdx });
      }
      resolved[spec.slug] = { channel: existing, spec };
      continue;
    }
    const type =
      spec.kind === "forum"
        ? CH.FORUM
        : spec.kind === "announcements"
          ? CH.ANNOUNCEMENT
          : spec.kind === "voice"
            ? CH.VOICE
            : CH.TEXT;
    act(null, `create #${desiredName} (${spec.kind}${readOnly ? ", read-only for @everyone" : ""})`);
    let channel = null;
    if (APPLY) {
      const payload = {
        name: desiredName,
        type,
        topic: spec.topic,
        parent_id: category?.id,
        position: chIdx,
        permission_overwrites: readOnly ? readOnlyOverwrites : undefined,
        available_tags: spec.tags?.map((name) => ({ name })),
      };
      channel = await createChannel(payload, type === CH.TEXT || type === CH.VOICE ? undefined : CH.TEXT);
      channels.push(channel);
    }
    resolved[spec.slug] = { channel, spec };
  }
}

if (positionUpdates.length) {
  act(null, `reorder ${positionUpdates.length} categories/channels to match layout`);
  if (APPLY) await api("PATCH", `/guilds/${guildId}/channels`, positionUpdates);
}

// 2) Content
async function botMessages(channelId) {
  const msgs = await api("GET", `/channels/${channelId}/messages?limit=100`);
  return msgs.filter((m) => m.author?.id === me.id && m.embeds?.[0]?.footer?.text?.startsWith(HUB_FOOTER));
}

let pinUnavailable = false;
async function syncTextChannel(slug, channel, embeds) {
  const existing = channel ? await botMessages(channel.id) : [];
  const byIndex = new Map(existing.map((m) => [m.embeds[0].footer.text.split(" · ")[1], m]));
  let first = null;
  for (const [i, embed] of embeds.entries()) {
    const key = `${slug}#${i + 1}`;
    const msg = byIndex.get(key);
    if (msg && sameEmbed(msg.embeds[0], embed)) {
      first ??= msg;
      continue;
    }
    if (msg) {
      act(slug, `edit message ${key} ("${embed.title ?? ""}")`);
      if (APPLY) await api("PATCH", `/channels/${channel.id}/messages/${msg.id}`, { embeds: [embed] });
      first ??= msg;
    } else {
      act(slug, `post ${key} ("${embed.title ?? ""}")`);
      if (APPLY) {
        const created = await api("POST", `/channels/${channel.id}/messages`, { embeds: [embed] });
        first ??= created;
      }
    }
  }
  const extra = [...byIndex.keys()].filter((k) => Number(k.split("#")[1]) > embeds.length);
  if (extra.length) act(slug, `notice: ${extra.length} older bot message(s) left untouched (${extra.join(", ")})`);
  if (first && !first.pinned && !pinUnavailable && APPLY) {
    await api("PUT", `/channels/${channel.id}/pins/${first.id}`).catch((e) => {
      if (e.status !== 403) return log(`    (could not pin: ${e.message})`);
      pinUnavailable = true;
    });
  }
}

async function syncForumChannel(slug, channel, embeds) {
  let thread = null;
  const matchTitles = [FORUM_GUIDE_TITLE, ...FORUM_GUIDE_ALIASES];
  if (channel) {
    const active = (await api("GET", `/guilds/${guildId}/threads/active`)).threads ?? [];
    const archived = (await api("GET", `/channels/${channel.id}/threads/archived/public?limit=100`).catch(() => ({ threads: [] }))).threads ?? [];
    thread = [...active, ...archived].find((t) => t.parent_id === channel.id && t.owner_id === me.id && matchTitles.includes(t.name)) ?? null;
  }
  if (!thread) {
    act(slug, `create post "${FORUM_GUIDE_TITLE}" with ${embeds.length} embed(s)`);
    if (APPLY) await api("POST", `/channels/${channel.id}/threads`, { name: FORUM_GUIDE_TITLE, message: { embeds } });
    return;
  }
  if (thread.name !== FORUM_GUIDE_TITLE) {
    act(slug, `rename post "${thread.name}" → "${FORUM_GUIDE_TITLE}"`);
    if (APPLY) await api("PATCH", `/channels/${thread.id}`, { archived: false, name: FORUM_GUIDE_TITLE });
  }
  const starter = await api("GET", `/channels/${thread.id}/messages/${thread.id}`).catch(() => null);
  const same = starter && starter.embeds.length === embeds.length && starter.embeds.every((e, i) => sameEmbed(e, embeds[i]));
  if (!same) {
    act(slug, `update post "${FORUM_GUIDE_TITLE}"`);
    if (APPLY) {
      if (thread.thread_metadata?.archived) await api("PATCH", `/channels/${thread.id}`, { archived: false });
      await api("PATCH", `/channels/${thread.id}/messages/${thread.id}`, { embeds });
    }
  }
}

log(`\n📝 Content`);
for (const [slug, content] of Object.entries(byChannel)) {
  const { channel, spec } = resolved[slug];
  log(`#${channel?.name ?? channelName(spec)}`);
  const before = report.channels[slug].actions.length;
  if (channel?.type === CH.FORUM || (!channel && spec.kind === "forum")) await syncForumChannel(slug, channel, content.embeds);
  else await syncTextChannel(slug, channel, content.embeds);
  if (report.channels[slug].actions.length === before) log(`  = up to date (${content.embeds.length} embeds)`);
}

// 3) GitHub Releases webhook
if (SETUP_WEBHOOK) {
  log(`\n🔗 GitHub Webhook for #releases`);
  const releases = resolved["releases"]?.channel;
  if (!releases) act(null, "create webhook (once #releases exists)");
  else {
    const hooks = await api("GET", `/channels/${releases.id}/webhooks`);
    let hook = hooks.find((h) => h.name === WEBHOOK_NAME);
    if (hook) log(`  = webhook "${WEBHOOK_NAME}" already exists`);
    else {
      act(null, `create webhook "${WEBHOOK_NAME}" in #${releases.name}`);
      if (APPLY) hook = await api("POST", `/channels/${releases.id}/webhooks`, { name: WEBHOOK_NAME });
    }
    if (hook?.token && !env.DISCORD_RELEASES_WEBHOOK_URL) {
      appendFileSync(ENV_PATH, `\n# #releases webhook. In GitHub, use this URL with /github appended\nDISCORD_RELEASES_WEBHOOK_URL=https://discord.com/api/webhooks/${hook.id}/${hook.token}\n`);
      log(`  ✔ URL saved to .env as DISCORD_RELEASES_WEBHOOK_URL (kept secret, not printed here)`);
    }
  }
}

writeReport();
if (!APPLY) log(`\nThis was a PLAN. To apply: node scripts/discord-hub/sync.mjs --apply`);
