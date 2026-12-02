// Upstage chat completions client (Solar). Writes each verdict in plain
// language from structured CoinGecko data. The model never invents figures:
// the prompt hands it the data and forbids adding numbers.
// Base: https://api.upstage.ai/v1
import { config } from "./config.js";

const BASE = "https://api.upstage.ai/v1/chat/completions";

async function chatCompletions({ system, user }) {
  if (!config.upstageApiKey) {
    throw new Error(
      "Missing UPSTAGE_API_KEY. Set it in .env to enable verdicts.",
    );
  }
  const response = await fetch(BASE, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.upstageApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.upstageModel,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Upstage ${response.status}: ${body.slice(0, 200)}`);
  }
  const payload = await response.json();
  return payload?.choices?.[0]?.message?.content?.trim() ?? "";
}

export async function writeVerdict({ title, data }) {
  return chatCompletions({
    system:
      "You write short verdicts for a Solana new-pool scout. Write exactly 3 sentences of plain prose, no headings, no lists, no field labels. Sentence 1: reserve, 24h volume, 24h transactions, and price. Sentence 2: safety: mint authority, freeze authority, developer holding, and GT score. Always call it 'GT score'. Never call it 'Trust score', 'GP score', or any other name. When mint_authority_live is false, say 'mint authority off'. When freeze_authority_live is false, say 'freeze authority off'. When a value is true, say it is 'live'. Sentence 3: one-line bottom line. Use ONLY the figures given in the user message. Never invent a number, a date, or a fact. When a figure is missing, write 'no data' for it. Keep it under 60 words, plain language, no hype.",
    user: `${title}\n\nData (JSON):\n${JSON.stringify(data)}`,
  });
}

// Free-text chat reply for the Telegram bot. The system prompt states
// what the bot can and cannot do; the model answers in plain words.
export async function chatReply({ system, user }) {
  return chatCompletions({ system, user });
}
