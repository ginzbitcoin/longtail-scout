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

function optional(name, fallback = "") {
  return process.env[name] ?? fallback;
}

export const config = {
  coingeckoApiKey: required("COINGECKO_API_KEY"),
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId: process.env.TELEGRAM_CHAT_ID || "",
  upstageApiKey: process.env.UPSTAGE_API_KEY || "",
  upstageModel: optional("UPSTAGE_MODEL", "solar-pro-4-260806"),
  dryRun: process.env.DRY_RUN === "1" || process.argv.includes("--dry-run"),
};
