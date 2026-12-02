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
import { sendMessage, sendChatAction, escapeHtml, COINGECKO_FOOTER } from "./telegram.js";
import { buildCheckMemo } from "./memo.js";
import { handleChatText } from "./chat.js";
import {
  getLanguage,
  normalizeLanguage,
  setLanguage,
  isAwaitingLanguage,
  clearAwaitingLanguage,
  getPendingCommand,
  clearPendingCommand,
  t,
} from "./i18n.js";
import {
  findCommand,
  getCommand,
  usageText,
  dispatchCommand,
  helpMessages,
  helpForCommand,
  registerCommands,
} from "./commands.js";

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

// Parses "/check <address>", "/start", "/help", and every command in
// src/commands.js. The @botname suffix from group chats is stripped.
// Returns null for anything that is not a slash command. `known` is
// false for a slash word the bot does not offer, so the caller can
// answer with a pointer to /help instead of treating it as free text.
export function parseCommand(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed.startsWith("/")) return null;
  const [raw, ...rest] = trimmed.split(/\s+/);
  const command = raw.slice(1).split("@")[0].toLowerCase();
  return {
    command,
    arg: rest.join(" ").trim(),
    known: findCommand(command) !== null,
  };
}

// Language follow-up: after the bot shows the language list, the next
// plain message is tried as a language choice first. Returns the
// language.set reply in the NEW language when the message picks a
// language, or null to route normally. The flag is cleared either way
// (a choice was made, or the user moved on to something else). Commands
// never reach this function: handleUpdate clears the flag for any slash
// message first. With no flag set, a plain "en" routes to token search
// exactly as before.
export function resolveLanguageFollowUp(text, chatId) {
  if (chatId === undefined || chatId === null) return null;
  if (!isAwaitingLanguage(chatId)) return null;
  clearAwaitingLanguage(chatId);
  const next = normalizeLanguage(text);
  if (!next) return null;
  setLanguage(chatId, next);
  return t("language.set", next);
}

// Pending command: after a command replies with its usage, the next
// plain message supplies the missing argument. One-shot: the flag is
// cleared before dispatch, and the dispatch carries followUp: true so a
// second usage reply does not re-set it. Returns the reply text, or
// null when no command is pending (or the name is unknown).
export async function resolvePendingCommand(text, chatId, ctx) {
  if (chatId === undefined || chatId === null) return null;
  const name = getPendingCommand(chatId);
  if (!name) return null;
  clearPendingCommand(chatId);
  if (!findCommand(name)) return null;
  const args = String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (args.length === 0) return null;
  return dispatchCommand(name, args, {
    ...(ctx ?? {}),
    chatId,
    followUp: true,
  });
}

export async function handleUpdate(update) {
  const message = update?.message;
  if (!message?.text) return;
  const chatId = message.chat.id;
  // Language is per chat, persisted in logs/chat-languages.json.
  // Default English; /language switches it (see src/commands.js).
  const lang = getLanguage(chatId);
  const ctx = { lang, chatId };
  const botToken = config.telegramBotToken;
  const parsed = parseCommand(message.text);
  if (parsed) {
    // Any slash message ends a pending language choice and a pending
    // command argument: the user moved on to a command instead.
    clearAwaitingLanguage(chatId);
    clearPendingCommand(chatId);
  }
  if (!parsed) {
    // Free-text chat: first try the pending language choice (the bot
    // just showed the list and the user answered with a language
    // name), then a pending command argument (the bot just showed a
    // usage and the user answered with the argument), otherwise
    // address, token name, rising tokens, or open chat.
    const followUp = resolveLanguageFollowUp(message.text, chatId);
    if (followUp !== null) {
      await sendMessage({ botToken, chatId, text: followUp });
      return;
    }
    const pending = await resolvePendingCommand(message.text, chatId, ctx);
    if (pending !== null) {
      await sendMessage({ botToken, chatId, text: pending });
      return;
    }
    // Free-text chat can take seconds (CoinGecko plus the model), so
    // show the typing indicator while it works, re-sent every 4
    // seconds because Telegram drops it after about 5. Best-effort:
    // a failed indicator never blocks the reply.
    let typingTimer = null;
    const stopTyping = () => {
      if (typingTimer !== null) {
        clearInterval(typingTimer);
        typingTimer = null;
      }
    };
    try {
      await sendChatAction({ botToken, chatId });
      typingTimer = setInterval(() => {
        sendChatAction({ botToken, chatId });
      }, 4000);
      const reply = await handleChatText(message.text, lang, chatId);
      stopTyping();
      // A list route (like the /newpools intent) returns packed message
      // parts, an array: send each part in order, like the slash path.
      if (Array.isArray(reply)) {
        for (const text of reply) {
          await sendMessage({ botToken, chatId, text });
        }
      } else {
        await sendMessage({ botToken, chatId, text: reply });
      }
    } catch (error) {
      stopTyping();
      await sendMessage({
        botToken,
        chatId,
        text: t("chat.failed", lang, {
          error: escapeHtml(String(error.message).slice(0, 200)),
        }),
      });
    }
    return;
  }
  if (!parsed.known) {
    await sendMessage({
      botToken,
      chatId,
      text: t("unknown.command", lang, { cmd: escapeHtml(parsed.command) }),
    });
    return;
  }
  if (parsed.command === "start") {
    await sendMessage({
      botToken,
      chatId,
      text: `${t("start.text", lang)}\n${COINGECKO_FOOTER}`,
    });
    return;
  }
  if (parsed.command === "help") {
    // /help <command> details one command; bare /help sends the whole
    // tutorial as sequential messages.
    const topic = parsed.arg.replace(/^\//, "").toLowerCase();
    if (topic) {
      await sendMessage({
        botToken,
        chatId,
        text: helpForCommand(topic, lang),
      });
      return;
    }
    for (const text of helpMessages(lang)) {
      await sendMessage({ botToken, chatId, text });
    }
    return;
  }
  if (parsed.command === "check") {
    const address = parsed.arg;
    if (!address) {
      await sendMessage({
        botToken,
        chatId,
        text: usageText(getCommand("check"), lang),
      });
      return;
    }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
      await sendMessage({
        botToken,
        chatId,
        text: t("check.badAddress", lang, { address: escapeHtml(address) }),
      });
      return;
    }
    await sendMessage({
      botToken,
      chatId,
      text: t("check.checking", lang, { address }),
    });
    try {
      const memo = await buildCheckMemo(address, lang, { chatId });
      await sendMessage({ botToken, chatId, text: memo });
    } catch (error) {
      await sendMessage({
        botToken,
        chatId,
        text: t("check.failed", lang, {
          address,
          error: escapeHtml(String(error.message).slice(0, 200)),
        }),
      });
    }
    return;
  }
  // Any other table command: split the arguments on whitespace and run
  // its handler. A handler answers argument problems with its usage.
  // A handler may return an array of messages (packed parts, like
  // /newpools): send each part in order, like /help does above.
  const args = parsed.arg ? parsed.arg.split(/\s+/) : [];
  try {
    const reply = await dispatchCommand(parsed.command, args, ctx);
    if (Array.isArray(reply)) {
      for (const text of reply) {
        await sendMessage({ botToken, chatId, text });
      }
    } else {
      await sendMessage({ botToken, chatId, text: reply });
    }
  } catch (error) {
    await sendMessage({
      botToken,
      chatId,
      text: t("command.failed", lang, {
        command: escapeHtml(parsed.command),
        error: escapeHtml(String(error.message).slice(0, 200)),
      }),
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
  // Loop mode only: register the command menu once at startup, so the
  // / menu in Telegram always matches the COMMANDS table. Best-effort:
  // a failed registration must not stop the bot.
  const menu = await registerCommands(config.telegramBotToken);
  if (menu.ok) {
    console.log(`Command menu registered (${menu.count} commands).`);
  } else {
    console.error(`Command menu not registered: ${menu.error}`);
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
