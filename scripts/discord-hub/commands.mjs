// Shared Slash Command definitions, Discord registration helper, and unified
// interaction handler used by both `bot.mjs` (WebSocket) and `worker.mjs` (Cloudflare Worker).
import {
  answerQuestion,
  autocompleteCli,
  autocompleteError,
  autocompleteNote,
  buildDoctorEmbed,
  lookupCli,
  lookupError,
  lookupNote,
} from "./ai.mjs";
import { LANGUAGES, channelLanguage } from "./i18n.mjs";

const PRIVATE_OPTION = {
  name: "private",
  description: "Reply visible only to you (ephemeral, zero channel clutter)",
  type: 5, // BOOLEAN
  required: false,
};

export const SLASH_COMMANDS = [
  {
    name: "ask",
    description: "Ask about HardKAS, IDE, Kaspa, coding, systems & networking (any language)",
    options: [
      {
        name: "question",
        description: "Your question (e.g. How do I deploy SilverScript? / SilverScript gotchas?)",
        type: 3, // STRING
        required: true,
      },
      {
        name: "language",
        description: "Force a reply language (auto-detects or follows regional channel by default)",
        type: 3,
        required: false,
        choices: Object.entries(LANGUAGES).map(([code, meta]) => ({
          name: `${meta.flag} ${meta.native}`,
          value: code,
        })),
      },
      {
        name: "scope",
        description: "Restrict search to a specific knowledge base (default: All 3 sources)",
        type: 3,
        required: false,
        choices: [
          { name: "🌐 All Sources (HardKAS + Kaspa Docs + Agent Notes)", value: "all" },
          { name: "🛠️ HardKAS 1.0.0 (CLI, SDK, IDE, Localnet)", value: "hardkas" },
          { name: "⚡ Kaspa Official Docs (docs.kaspa.org)", value: "kaspa-docs" },
          { name: "📓 Kaspa Agent Notes (kasperolabs)", value: "kaspa-agent-notes" },
        ],
      },
      PRIVATE_OPTION,
    ],
  },
  {
    name: "cli",
    description: "Look up any of the 272 HardKAS CLI commands, flags, and maturity level",
    options: [
      {
        name: "command",
        description: "Command or group (e.g. tx plan, silver compile, localnet seed)",
        type: 3,
        required: true,
        autocomplete: true,
      },
      PRIVATE_OPTION,
    ],
  },
  {
    name: "error",
    description: "Look up a HardKAS error code or Kaspa node refusal message and its fix",
    options: [
      {
        name: "code",
        description: "Error code or node message (e.g. NODE_NOT_SYNCED, storage mass)",
        type: 3,
        required: true,
        autocomplete: true,
      },
      PRIVATE_OPTION,
    ],
  },
  {
    name: "notes",
    description: "Browse KasperoLabs kaspa-agent-notes field guides (gotchas, red-team, checklists)",
    options: [
      {
        name: "topic",
        description: "Guide topic (e.g. 03-silverscript-v1-gotchas, 06-redteam-before-deploy)",
        type: 3,
        required: true,
        autocomplete: true,
      },
      PRIVATE_OPTION,
    ],
  },
  {
    name: "doctor",
    description: "Show the HardKAS environment checklist and Node.js / simnet reminders",
    options: [PRIVATE_OPTION],
  },
];

const optionValue = (interaction, name) =>
  interaction.data?.options?.find((o) => o.name === name)?.value;

/** Registers SLASH_COMMANDS on a specific guild (instant propagation). */
export async function registerGuildCommands(token, appId, guildId) {
  const res = await fetch(`https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`, {
    method: "PUT",
    headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(SLASH_COMMANDS),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Register commands failed HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

/**
 * Handles any Discord Interaction (`PING`, `APPLICATION_COMMAND_AUTOCOMPLETE`, `APPLICATION_COMMAND`).
 */
export function handleInteraction(interaction, kb, { env = {}, channelName = "" } = {}) {
  if (interaction.type === 1) {
    return { response: { type: 1 } };
  }

  if (interaction.type === 4) {
    const cmd = interaction.data?.name;
    const focused = interaction.data?.options?.find((o) => o.focused)?.value ?? "";
    const choices =
      cmd === "cli"
        ? autocompleteCli(kb, String(focused))
        : cmd === "error"
          ? autocompleteError(kb, String(focused))
          : cmd === "notes"
            ? autocompleteNote(kb, String(focused))
            : [];
    return { response: { type: 8, data: { choices } } };
  }

  if (interaction.type === 2) {
    const cmd = interaction.data?.name;
    const chLang = channelLanguage(channelName || interaction.channel?.name || "");
    const lang = chLang ?? "en";
    const isPrivate = Boolean(optionValue(interaction, "private"));
    const flags = isPrivate ? { flags: 64 } : {};

    if (cmd === "cli") {
      const q = String(optionValue(interaction, "command") ?? "");
      return { response: { type: 4, data: { embeds: [lookupCli(kb, q, lang)], ...flags } } };
    }
    if (cmd === "error") {
      const code = String(optionValue(interaction, "code") ?? "");
      return { response: { type: 4, data: { embeds: [lookupError(kb, code, lang)], ...flags } } };
    }
    if (cmd === "notes") {
      const topic = String(optionValue(interaction, "topic") ?? "");
      return { response: { type: 4, data: { embeds: [lookupNote(kb, topic, lang)], ...flags } } };
    }
    if (cmd === "doctor") {
      return { response: { type: 4, data: { embeds: [buildDoctorEmbed(kb, lang)], ...flags } } };
    }
    if (cmd === "ask") {
      const question = String(optionValue(interaction, "question") ?? "").trim();
      const forcedLang = optionValue(interaction, "language");
      const scope = optionValue(interaction, "scope") ?? "all";
      const userId = interaction.member?.user?.id ?? interaction.user?.id;
      const appId = interaction.application_id;
      const token = interaction.token;

      return {
        response: isPrivate ? { type: 5, data: { flags: 64 } } : { type: 5 },
        deferredWork: async () => {
          const webhookUrl = `https://discord.com/api/v10/webhooks/${appId}/${token}/messages/@original`;
          try {
            const embed = await answerQuestion(kb, {
              question,
              channelLang: chLang,
              forcedLang: forcedLang ? String(forcedLang) : undefined,
              scope: String(scope),
              userId,
              env,
            });
            const res = await fetch(webhookUrl, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ embeds: [embed] }),
            });
            if (!res.ok) {
              console.error("Discord follow-up PATCH failed:", res.status, await res.text().catch(() => ""));
            }
          } catch (err) {
            console.error("Deferred /ask failure:", err);
            await fetch(webhookUrl, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                content: "Could not complete `/ask`. Try `/cli`, `/error`, `/notes`, or `/doctor`.",
              }),
            }).catch(() => {});
          }
        },
      };
    }
  }

  return { response: { type: 4, data: { content: "Unknown command.", flags: 64 } } };
}
