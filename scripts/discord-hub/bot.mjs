#!/usr/bin/env node
// Local Node.js 24 WebSocket Gateway bot for HardKAS Hub (zero external dependencies).
//
//   node scripts/discord-hub/bot.mjs --register-only   # register /ask, /cli, /error, /doctor
//   node scripts/discord-hub/bot.mjs                   # register commands + run bot live
//
// Set optional AI keys in .env to enable LLM synthesis (0 € free-tier options):
//   GEMINI_API_KEY=...        (Google AI Studio free tier)
//   GROQ_API_KEY=...          (Groq free tier)
//   OPENROUTER_API_KEY=...    (OpenRouter :free models)
//   OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
// Without any key, it runs in 0 € instant docs-search mode automatically.
// Optional: DISCORD_ENABLE_MENTIONS=1 if Message Content Intent is enabled in Discord Dev Portal.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { answerQuestion } from "./ai.mjs";
import { handleInteraction, registerGuildCommands } from "./commands.mjs";
import { channelLanguage } from "./i18n.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const ENV_PATH = join(ROOT, ".env");
const KB_PATH = join(HERE, "kb.generated.json");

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

const env = { ...loadEnv(ENV_PATH), ...process.env };
const token = env.DISCORD_BOT_TOKEN;
if (!token || token.startsWith("PEGA_AQUI")) {
  console.error("❌ Missing DISCORD_BOT_TOKEN in .env");
  process.exit(1);
}
if (!existsSync(KB_PATH)) {
  console.error("❌ Missing kb.generated.json — run: node scripts/discord-hub/build-kb.mjs");
  process.exit(1);
}
const kb = JSON.parse(readFileSync(KB_PATH, "utf8"));

const api = async (method, path, body) => {
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    method,
    headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
};

const app = await api("GET", "/oauth2/applications/@me");
let guildId = env.DISCORD_GUILD_ID;
if (!guildId) {
  const guilds = await api("GET", "/users/@me/guilds");
  if (!guilds.length) throw new Error("Bot is not in any server");
  guildId = guilds[0].id;
}

const args = new Set(process.argv.slice(2));
const registered = await registerGuildCommands(token, app.id, guildId);
console.log(`⚡ Registered ${registered.length} slash commands (${registered.map((c) => "/" + c.name).join(", ")}) on guild ${guildId}`);

if (args.has("--register-only")) {
  process.exit(0);
}

const channelNames = new Map();
const refreshChannels = async () => {
  const chs = await api("GET", `/guilds/${guildId}/channels`);
  for (const c of chs) channelNames.set(c.id, c.name);
};
await refreshChannels();

const enableMentions = env.DISCORD_ENABLE_MENTIONS === "1";
const intents = enableMentions ? (1 << 0) | (1 << 9) | (1 << 15) : (1 << 0); // GUILDS (+ optional GUILD_MESSAGES | MESSAGE_CONTENT)
const gwInfo = await api("GET", "/gateway/bot");

let seq = null;
let hbTimer = null;

function connect() {
  const ws = new WebSocket(`${gwInfo.url}/?v=10&encoding=json`);

  ws.addEventListener("open", () => console.log("🌐 Connected to Discord Gateway..."));

  ws.addEventListener("message", async (ev) => {
    const payload = JSON.parse(String(ev.data));
    if (payload.s !== null && payload.s !== undefined) seq = payload.s;

    if (payload.op === 10) {
      // HELLO
      const interval = payload.d.heartbeat_interval;
      clearInterval(hbTimer);
      hbTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: seq }));
      }, interval);

      ws.send(
        JSON.stringify({
          op: 2, // IDENTIFY
          d: {
            token,
            intents,
            properties: { os: process.platform, browser: "hardkas-hub", device: "hardkas-hub" },
            presence: { activities: [{ name: "/ask · HardKAS v" + kb.version, type: 2 }], status: "online" },
          },
        })
      );
      return;
    }

    if (payload.op === 0) {
      if (payload.t === "READY") {
        console.log(`🤖 ${payload.d.user.username} online! Listening for /ask, /cli, /error, /notes, /doctor${enableMentions ? " + @mentions" : ""}.`);
      } else if (payload.t === "CHANNEL_CREATE" || payload.t === "CHANNEL_UPDATE") {
        channelNames.set(payload.d.id, payload.d.name);
      } else if (payload.t === "INTERACTION_CREATE") {
        const i = payload.d;
        const chName = channelNames.get(i.channel_id) ?? i.channel?.name ?? "";
        const { response, deferredWork } = handleInteraction(i, kb, { env, channelName: chName });
        await api("POST", `/interactions/${i.id}/${i.token}/callback`, response).catch((e) =>
          console.error("Callback error:", e.message)
        );
        if (deferredWork) {
          deferredWork().catch((e) => console.error("Deferred answer error:", e.message));
        }
      } else if (enableMentions && payload.t === "MESSAGE_CREATE") {
        const m = payload.d;
        if (m.author?.bot) return;
        const mentioned = m.mentions?.some((u) => u.id === app.id);
        if (!mentioned) return;
        const question = m.content.replace(new RegExp(`<@!?${app.id}>`, "g"), "").trim();
        if (!question) return;
        const chName = channelNames.get(m.channel_id) ?? "";
        const embed = await answerQuestion(kb, {
          question,
          channelLang: channelLanguage(chName),
          userId: m.author.id,
          env,
        });
        await api("POST", `/channels/${m.channel_id}/messages`, {
          embeds: [embed],
          message_reference: { message_id: m.id },
        }).catch((e) => console.error("Mention reply error:", e.message));
      }
    }
  });

  ws.addEventListener("close", (ev) => {
    clearInterval(hbTimer);
    console.warn(`⚠️ Gateway closed (${ev.code} ${ev.reason || ""}).`);
    if (ev.code === 4014) {
      console.error("❌ Enable 'Message Content Intent' in Discord Developer Portal or unset DISCORD_ENABLE_MENTIONS.");
      process.exit(1);
    }
    setTimeout(connect, 3000);
  });

  ws.addEventListener("error", (e) => console.error("Gateway error:", e.message ?? e));
}

connect();
