// Serverless 0 €/month Discord Interactions Endpoint for Cloudflare Workers.
// Verifies Discord Ed25519 signatures using Web Crypto and handles /ask, /cli, /error, /notes, /doctor.
import { handleInteraction } from "./commands.mjs";
import kb from "./kb.generated.json" with { type: "json" };

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export async function verifyDiscordSignature(publicKeyHex, signatureHex, timestamp, rawBody) {
  if (!publicKeyHex || !signatureHex || !timestamp) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKeyHex), "Ed25519", false, ["verify"]);
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify("Ed25519", key, hexToBytes(signatureHex), message);
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET") {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "hardkas-discord-hub",
          version: kb.version,
          chunks: kb.chunks.length,
          commands: kb.totalCommands,
          errors: kb.errors.length,
          notes: kb.notes.length,
          publicKeyConfigured: Boolean(env.DISCORD_PUBLIC_KEY),
          aiProvider: env.GEMINI_API_KEY
            ? "gemini"
            : env.GROQ_API_KEY
              ? "groq"
              : env.OPENROUTER_API_KEY
                ? "openrouter"
                : env.AI?.run
                  ? "cloudflare-workers-ai"
                  : "docs-search",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    const sig = request.headers.get("X-Signature-Ed25519");
    const ts = request.headers.get("X-Signature-Timestamp");
    const rawBody = await request.text();

    const valid = await verifyDiscordSignature(env.DISCORD_PUBLIC_KEY, sig, ts, rawBody);
    if (!valid) return new Response("Invalid signature", { status: 401 });

    const interaction = JSON.parse(rawBody);
    const { response, deferredWork } = handleInteraction(interaction, kb, { env });
    if (deferredWork && ctx?.waitUntil) {
      ctx.waitUntil(deferredWork());
    }
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  },
};
