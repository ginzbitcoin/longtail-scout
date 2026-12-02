// Loads configuration from environment variables and an optional .env file.
// Values are never printed. A missing required variable fails fast with the
// variable name only, never the value.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = join(root, ".env");

function loadDotEnv() {
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key && !(key in process.env)) process.env[key] = value;
  }
}

loadDotEnv();

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  coingeckoApiKey: required("COINGECKO_API_KEY"),
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId: process.env.TELEGRAM_CHAT_ID || "",
  // Generic LLM provider (OpenAI-compatible chat API). The LLM_* vars
  // win when set; otherwise the older UPSTAGE_* vars are used, so an
  // existing .env keeps working unchanged. Empty values fall through
  // to the next source (an empty string in .env must not win).
  llmApiKey:
    process.env.LLM_API_KEY || process.env.UPSTAGE_API_KEY || "",
  llmBaseUrl:
    process.env.LLM_BASE_URL || "https://api.upstage.ai/v1",
  llmModel:
    process.env.LLM_MODEL ||
    process.env.UPSTAGE_MODEL ||
    "solar-pro-4-260806",
  dryRun: process.env.DRY_RUN === "1" || process.argv.includes("--dry-run"),
};
