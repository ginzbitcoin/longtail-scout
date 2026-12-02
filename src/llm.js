// Generic LLM chat completions client (OpenAI-compatible API). Writes
// each verdict in plain language from structured CoinGecko data. The
// model never invents figures: the prompt hands it the data and forbids
// adding numbers.
// Default endpoint: https://api.upstage.ai/v1 (Upstage's chat API). Any
// OpenAI-compatible provider works by setting LLM_BASE_URL, LLM_API_KEY,
// and LLM_MODEL in .env (see .env.example).
import { config } from "./config.js";
import { languageName, t } from "./i18n.js";

const BASE = `${config.llmBaseUrl.replace(/\/+$/, "")}/chat/completions`;

async function chatCompletions({ system, user }) {
  if (!config.llmApiKey) {
    throw new Error(
      "Missing LLM_API_KEY. Set it in .env to enable verdicts.",
    );
  }
  const response = await fetch(BASE, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.llmApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.llmModel,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`LLM ${response.status}: ${body.slice(0, 200)}`);
  }
  const payload = await response.json();
  const content = payload?.choices?.[0]?.message?.content?.trim() ?? "";
  // The model sometimes emits literal backslash-n instead of real line
  // breaks; Telegram would show "\n" as visible text. Convert them so
  // every model reply renders with real newlines.
  return content.replaceAll("\\n", "\n");
}

export async function writeVerdict({ title, data, lang = "en" }) {
  // English keeps its exact wording. Every other language gets the same
  // instructions in its own words: the language by name, the score name,
  // and the mint/freeze phrases from the i18n table. A null authority
  // means unknown, never off: the model must say "no data" for it, or
  // a token whose authorities were never reported reads as renounced.
  const languageBlock =
    lang === "en"
      ? " Write the verdict in English."
      : ` Write the verdict in ${languageName(lang)}. Call the score '${t("memo.gt", lang)}'. When mint_authority_live is false, say '${t("memo.mint", lang)} ${t("memo.off", lang)}'; when true, say '${t("memo.mint", lang)} ${t("memo.live", lang)}'. Same for freeze authority: '${t("memo.freeze", lang)} ${t("memo.off", lang)}' when false, '${t("memo.freeze", lang)} ${t("memo.live", lang)}' when true. When mint_authority_live is null, say '${t("memo.mint", lang)} ${t("label.noData", lang)}'; same for freeze authority: '${t("memo.freeze", lang)} ${t("label.noData", lang)}'. When a figure is missing, write '${t("label.noData", lang)}' for it.`;
  return chatCompletions({
    system:
      "You write short verdicts for a Solana new-pool scout. Write exactly 3 sentences of plain prose, no headings, no lists, no field labels. Sentence 1: reserve, 24h volume, 24h transactions, and price. Sentence 2: safety: mint authority, freeze authority, developer holding, and GT score. Always call it 'GT score'. Never call it 'Trust score', 'GP score', or any other name. When mint_authority_live is false, say 'mint authority off'. When freeze_authority_live is false, say 'freeze authority off'. When a value is true, say it is 'live'. When mint_authority_live is null, say 'mint authority no data'. When freeze_authority_live is null, say 'freeze authority no data'. Never say 'off' for a null value. Sentence 3: one-line bottom line. Use ONLY the figures given in the user message. Never invent a number, a date, or a fact. When a figure is missing, write 'no data' for it. Keep it under 60 words, plain language, no hype." +
      languageBlock,
    user: `${title}\n\nData (JSON):\n${JSON.stringify(data)}`,
  });
}

// Free-text chat reply for the Telegram bot. The system prompt states
// what the bot can and cannot do; the model answers in plain words.
export async function chatReply({ system, user }) {
  return chatCompletions({ system, user });
}
