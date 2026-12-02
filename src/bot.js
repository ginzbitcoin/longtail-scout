// Telegram bot handler (Blueprint 2): /start, /help, /check <address>,
// plus free-text chat: paste an address, name a token, or ask for the
// rising tokens, and the bot answers from live CoinGecko data.
// Long-polls getUpdates, plain fetch, no dependencies. Two modes:
//   node src/bot.js         run forever (poll loop)
//   node src/bot.js --once  process pending updates once, then exit
// --once is meant for a 1-minute cron: the update offset is stored in
// logs/bot-offset.json (logs/ is gitignored) so the next run does not
// reprocess updates. The memo engine is shared with src/check.js.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config } from "./config.js";
import { sendMessage, escapeHtml } from "./telegram.js";
import { buildCheckMemo } from "./memo.js";
import { handleChatText } from "./chat.js";

const API = `https://api.telegram.org/bot${config.telegramBotToken}`;
const OFFSET_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "logs",
  "bot-offset.json",
);
const ONCE = process.argv.includes("--once");
const POLL_TIMEOUT = 30;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadOffset() {
  try {
    return JSON.parse(readFileSync(OFFSET_FILE, "utf8")).offset ?? 0;
  } catch {
    return 0;
  }
}

function saveOffset(offset) {
  mkdirSync(dirname(OFFSET_FILE), { recursive: true });
  writeFileSync(OFFSET_FILE, JSON.stringify({ offset }));
}

async function getUpdates(offset) {
  const url = new URL(`${API}/getUpdates`);
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("timeout", String(POLL_TIMEOUT));
  url.searchParams.set("allowed_updates", JSON.stringify(["message"]));
  const response = await fetch(url, {
    signal: AbortSignal.timeout((POLL_TIMEOUT + 10) * 1000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Telegram ${response.status}: ${body.slice(0, 200)}`);
  }
  return response.json();
}

const START_TEXT = [
  "Hello, I am Long Tail Scout.",
  "I screen new Solana pools with CoinGecko data and write short verdicts.",
  "Send /check <solana-token-address> for a due-diligence memo on one token, or /help for the full list.",
  "You can also just talk to me: paste a token address, name a token, or ask for the rising tokens.",
  "Powered by CoinGecko",
].join("\n");

const HELP_TEXT = [
  "/check <solana-token-address> - due-diligence memo for one token: price, market cap, top-10 holders, mint and freeze authority, honeypot flag, GT score.",
  "/start - about this bot.",
  "/help - this list.",
  "No slash needed: paste a token address, name a token, or ask for the rising tokens and I will answer from live CoinGecko data.",
  "The daily brief lists the top 5 new Solana pools screened in the last 24 hours.",
  "Powered by CoinGecko",
].join("\n");

// Parses "/check <address>", "/start", "/help". The @botname suffix from
// group chats is stripped. Returns null for anything else.
export function parseCommand(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed.startsWith("/")) return null;
  const [raw, ...rest] = trimmed.split(/\s+/);
  const command = raw.slice(1).split("@")[0].toLowerCase();
  if (!["start", "help", "check"].includes(command)) return null;
  return { command, arg: rest.join(" ").trim() };
}

export async function handleUpdate(update) {
  const message = update?.message;
  if (!message?.text) return;
  const chatId = message.chat.id;
  const botToken = config.telegramBotToken;
  const parsed = parseCommand(message.text);
  if (!parsed) {
    // Free-text chat: address, token name, rising tokens, or open chat.
    try {
      const reply = await handleChatText(message.text);
      await sendMessage({ botToken, chatId, text: reply });
    } catch (error) {
      await sendMessage({
        botToken,
        chatId,
        text: `Sorry, I could not answer that: ${escapeHtml(String(error.message).slice(0, 200))}`,
      });
    }
    return;
  }
  if (parsed.command === "start") {
    await sendMessage({ botToken, chatId, text: START_TEXT });
    return;
  }
  if (parsed.command === "help") {
    await sendMessage({ botToken, chatId, text: HELP_TEXT });
    return;
  }
  const address = parsed.arg;
  if (!address) {
    await sendMessage({
      botToken,
      chatId,
      text: "Usage: /check <solana-token-address>\nExample: /check B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111",
    });
    return;
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    await sendMessage({
      botToken,
      chatId,
      text: `"${escapeHtml(address)}" does not look like a Solana token address. Send /check followed by the token address (32-44 base58 characters).`,
    });
    return;
  }
  await sendMessage({ botToken, chatId, text: `Checking ${address}...` });
  try {
    const memo = await buildCheckMemo(address);
    await sendMessage({ botToken, chatId, text: memo });
  } catch (error) {
    await sendMessage({
      botToken,
      chatId,
      text: `Could not check ${address}: ${escapeHtml(String(error.message).slice(0, 200))}`,
    });
  }
}

async function processBatch(offset) {
  const payload = await getUpdates(offset);
  for (const update of payload.result ?? []) {
    offset = Math.max(offset, update.update_id + 1);
    saveOffset(offset);
    try {
      await handleUpdate(update);
    } catch (error) {
      console.error(`Update ${update.update_id} failed: ${error.message}`);
    }
  }
  return { offset, count: (payload.result ?? []).length };
}

async function main() {
  if (!config.telegramBotToken) {
    throw new Error(
      "Missing required environment variable: TELEGRAM_BOT_TOKEN",
    );
  }
  if (ONCE) {
    const { count } = await processBatch(loadOffset());
    console.log(`Processed ${count} update(s).`);
    return;
  }
  console.log("Long Tail Scout bot listening. Press Ctrl+C to stop.");
  let offset = loadOffset();
  for (;;) {
    try {
      const result = await processBatch(offset);
      offset = result.offset;
    } catch (error) {
      console.error(`Poll error: ${error.message}`);
      await sleep(5000);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
