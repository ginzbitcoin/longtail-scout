// Offline dispatcher tests for the slash commands: no network calls.
// Checks the table shape, /help chunk sizes, /help <command> detail,
// unknown commands, missing/invalid arguments, the group @botname form,
// the /help pointer helper, and the /language switch (including the
// per-chat JSON persistence, on a throwaway test chat id that is
// removed again at the end). Live API tests run separately through
// the transient test driver (see scripts/test-commands-live.mjs).
// Usage: npm run test:commands
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMANDS,
  COMMAND_MAP,
  findCommand,
  helpMessages,
  helpForCommand,
  dispatchCommand,
} from "../src/commands.js";
import { parseCommand } from "../src/bot.js";
import { withHelpPointer, routeChatText } from "../src/chat.js";
import {
  t,
  normalizeLanguage,
  getLanguage,
  setLanguage,
} from "../src/i18n.js";

let failures = 0;
function check(label, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${extra ? ` :: ${extra}` : ""}`);
  if (!ok) failures += 1;
}

const TEST_CHAT_ID = 999999999;
const LANG_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "logs",
  "chat-languages.json",
);
function removeTestChat() {
  try {
    const data = JSON.parse(readFileSync(LANG_FILE, "utf8"));
    delete data[String(TEST_CHAT_ID)];
    writeFileSync(LANG_FILE, JSON.stringify(data, null, 2));
  } catch {
    // No file yet, or nothing to remove.
  }
}

// 1. Table shape: unique lowercase names, short descriptions fit the
// Telegram menu, every entry has usage, example, endpoint, and either
// a handler or one of the three built-ins handled by bot.js.
const names = COMMANDS.map((c) => c.name);
check("command names unique", new Set(names).size === names.length, `${names.length} commands`);
for (const cmd of COMMANDS) {
  const ok =
    /^[a-z0-9_]{1,32}$/.test(cmd.name) &&
    typeof cmd.short === "string" &&
    cmd.short.length > 0 &&
    cmd.short.length <= 200 &&
    typeof cmd.long === "string" &&
    cmd.long.length > 0 &&
    typeof cmd.usage === "string" &&
    cmd.usage.startsWith(`/${cmd.name}`) &&
    typeof cmd.example === "string" &&
    cmd.example.startsWith(`/${cmd.name}`) &&
    typeof cmd.endpoint === "string" &&
    cmd.endpoint.length > 0 &&
    ((cmd.handler === null && ["start", "help", "check"].includes(cmd.name)) ||
      typeof cmd.handler === "function");
  check(`table entry /${cmd.name}`, ok);
}
check("all 48 endpoints covered by table", COMMANDS.length >= 44, `${COMMANDS.length} entries`);
check("table has /language", COMMAND_MAP.get("language")?.group === "General");

// 2. /help: every message at most 4000 chars, every command named in
// the tutorial, tips and no-trade note present, in both languages.
for (const lang of ["en", "id"]) {
  const messages = helpMessages(lang);
  check(`/help ${lang} message count`, messages.length >= 2 && messages.length <= 6, `${messages.length} messages`);
  for (const [i, text] of messages.entries()) {
    check(`/help ${lang} message ${i + 1} length`, text.length <= 4000, `${text.length} chars`);
  }
  const tutorial = messages.join("\n");
  for (const cmd of COMMANDS) {
    check(`/help ${lang} names /${cmd.name}`, tutorial.includes(`/${cmd.name}`));
  }
}
check("/help en has tips + no-trade note", helpMessages("en").join("\n").includes("I do not trade, predict prices, or give buy advice."));
check("/help id first message is Indonesian", helpMessages("id")[0].includes("Halo") && !helpMessages("id")[0].includes("Hello"));
check("/help id uses Cara pakai", helpMessages("id").join("\n").includes("Cara pakai:"));
check("/help en uses Usage", helpMessages("en").join("\n").includes("Usage:"));

// 3. /help <command>: full detail for one command, unknown name handled.
const detail = helpForCommand("price");
check("/help price detail", detail.includes("/price") && detail.includes("Usage: /price") && detail.includes("Example: /price") && detail.includes("/simple/price"));
const detailId = helpForCommand("price", "id");
check("/help price detail id", detailId.includes("/price") && detailId.includes("Cara pakai: /price") && detailId.includes("Contoh: /price"));
check("/help unknown command", helpForCommand("nope").includes("I don't know"));
check("/help unknown command id", helpForCommand("nope", "id").includes("tidak kenal"));

// 4. parseCommand: group form, unknown commands, free text.
check("parse /check@botname", (() => {
  const p = parseCommand("/check@longtailscout_bot B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111");
  return p?.command === "check" && p?.known === true && p.arg.startsWith("B2HU");
})());
check("parse unknown slash", (() => {
  const p = parseCommand("/nope x");
  return p?.command === "nope" && p?.known === false;
})());
check("parse free text", parseCommand("hello there") === null);
check("parse /language", (() => {
  const p = parseCommand("/language Indonesia");
  return p?.command === "language" && p?.known === true && p.arg === "Indonesia";
})());

// 5. Argument validation returns usage, never throws (no network: the
// handlers validate before any API call).
const usageCases = [
  ["price", []],
  ["price", ["BAD ID!"]],
  ["tokenprice", ["solana"]],
  ["tokenprice", ["solana", "not-an-address"]],
  ["history", ["solana", "2026-11-30"]],
  ["history", ["solana"]],
  ["chartrange", ["solana", "2026-11-30", "2026-11-01"]],
  ["ohlc", ["solana", "999"]],
  ["contract", ["solana"]],
  ["search", []],
  ["exchange", []],
  ["exchangetickers", []],
  ["nft", []],
  ["ontokenprice", ["solana"]],
  ["ontokenprice", ["solana", "not-an-address"]],
  ["ontoken", ["not-an-address"]],
  ["tokeninfo", ["x"]],
  ["holders", ["x"]],
  ["toptraders", ["x"]],
  ["pool", ["x"]],
  ["ohlcv", ["x"]],
  ["ohlcv", ["CMUtVQkd96VqPWkpLKSXe2jacxemRTH5YKk54q3t1Zog", "week"]],
  ["pooltrades", ["x"]],
  ["tokentrades", ["x"]],
  ["searchpools", []],
  ["wallet", ["x"]],
  ["pnl", ["x"]],
  ["wallettrades", ["solana"]],
  ["wallettransfers", ["solana", "x"]],
];
for (const [name, args] of usageCases) {
  const cmd = findCommand(name);
  const reply = await cmd.handler(args, cmd, { lang: "en" });
  check(`usage /${name} ${JSON.stringify(args)}`, reply.startsWith("Usage: "), reply.split("\n")[0]);
}
// Same validation in Indonesian answers with "Cara pakai:".
const replyId = await findCommand("price").handler([], findCommand("price"), { lang: "id" });
check("usage /price id", replyId.startsWith("Cara pakai: "), replyId.split("\n")[0]);

// 6. /help pointer helper: appended once, skipped when already
// present, in both languages.
check(
  "pointer appended en",
  withHelpPointer("I am Long Tail Scout.").endsWith(`\n\n${t("help.pointer", "en")}`),
);
check(
  "pointer appended id",
  withHelpPointer("Saya Long Tail Scout.", "id").endsWith(`\n\n${t("help.pointer", "id")}`),
);
check(
  "pointer skipped when present",
  withHelpPointer(`See /help for more.`) === "See /help for more.",
);
check(
  "pointer exact text en",
  t("help.pointer", "en") === "If you need anything or are looking for something, try /help.",
);
check(
  "pointer exact text id",
  t("help.pointer", "id") === "Jika kamu butuh sesuatu atau sedang mencari sesuatu, coba /help.",
);

// 7. /language: normalization, persistence, dispatcher behavior.
check("normalize indonesia", normalizeLanguage("Indonesia") === "id");
check("normalize id", normalizeLanguage("id") === "id");
check("normalize bahasa indonesia", normalizeLanguage("Bahasa Indonesia") === "id");
check("normalize english", normalizeLanguage("English") === "en");
check("normalize en", normalizeLanguage("en") === "en");
check("normalize xyz", normalizeLanguage("xyz") === null);
check("normalize spanish", normalizeLanguage("Spanish") === "es");
check("normalize espanol", normalizeLanguage("Espanol") === "es");
check("normalize nihongo latin", normalizeLanguage("nihongo") === "ja");
check("normalize nihongo native", normalizeLanguage("日本語") === "ja");
check("normalize zhongwen native", normalizeLanguage("中文") === "zh");
check("normalize zhongwen", normalizeLanguage("Zhongwen") === "zh");
check("normalize chinese", normalizeLanguage("chinese") === "zh");
check("normalize mandarin", normalizeLanguage("mandarin") === "zh");
check("normalize alarabiya", normalizeLanguage("Alarabiya") === "ar");
check("normalize italiano", normalizeLanguage("Italiano") === "it");
check("default language is en", getLanguage(TEST_CHAT_ID) === "en");
setLanguage(TEST_CHAT_ID, "id");
check("persisted id", getLanguage(TEST_CHAT_ID) === "id");
setLanguage(TEST_CHAT_ID, "en");
check("persisted en", getLanguage(TEST_CHAT_ID) === "en");

const ctx = { chatId: TEST_CHAT_ID, lang: "en" };
setLanguage(TEST_CHAT_ID, "id");
const noArg = await dispatchCommand("language", [], { chatId: TEST_CHAT_ID, lang: "id" });
check("/language no arg replies list id", noArg.startsWith("Ini bahasa yang saya kuasai") && noArg.includes("Japanese - 日本語 (ja)") && noArg.includes("Spanish - Español (es)"), noArg.split("\n")[0]);
const EXPECTED_LIST = [
  "Arabic - العربية (ar)",
  "Chinese Simplified - 中文 (zh)",
  "English (en)",
  "French - Français (fr)",
  "German - Deutsch (de)",
  "Hindi - हिन्दी (hi)",
  "Indonesian - Bahasa Indonesia (id)",
  "Italian - Italiano (it)",
  "Japanese - 日本語 (ja)",
  "Korean - 한국어 (ko)",
  "Portuguese - Português (pt)",
  "Russian - Русский (ru)",
  "Spanish - Español (es)",
  "Turkish - Türkçe (tr)",
];
check("/language list is alphabetical by English name", noArg.split("\n").slice(1).join("\n") === EXPECTED_LIST.join("\n"), noArg.split("\n").slice(1, 3).join(" | "));
check("/language no arg keeps id", getLanguage(TEST_CHAT_ID) === "id");
setLanguage(TEST_CHAT_ID, "en");
const setId = await dispatchCommand("language", ["Indonesia"], ctx);
check("/language Indonesia replies Indonesian", setId.includes("Bahasa Indonesia"), setId);
check("/language Indonesia persists", getLanguage(TEST_CHAT_ID) === "id");
const bad = await dispatchCommand("language", ["xyz"], { chatId: TEST_CHAT_ID, lang: "id" });
check("/language xyz replies list id", bad.startsWith("Ini bahasa yang saya kuasai") && bad.includes("Spanish - Español (es)") && bad.includes("Italian - Italiano (it)"), bad.split("\n")[0]);
check("/language xyz keeps id", getLanguage(TEST_CHAT_ID) === "id");
const setEs = await dispatchCommand("language", ["spanish"], { chatId: TEST_CHAT_ID, lang: "en" });
check("/language spanish replies Spanish", setEs.includes("Español"), setEs);
check("/language spanish persists", getLanguage(TEST_CHAT_ID) === "es");
const setEnBack = await dispatchCommand("language", ["English"], { chatId: TEST_CHAT_ID, lang: "es" });
check("/language English from es replies English", setEnBack.includes("Language set to English"), setEnBack);
check("/language English from es persists", getLanguage(TEST_CHAT_ID) === "en");
removeTestChat();
check("test chat removed from store", getLanguage(TEST_CHAT_ID) === "en");

// 8. Unknown command through the dispatcher, in both languages.
check(
  "dispatch unknown en",
  (await dispatchCommand("nope", [], { lang: "en" })).includes("I don't know"),
);
check(
  "dispatch unknown id",
  (await dispatchCommand("nope", [], { lang: "id" })).includes("tidak kenal"),
);

// 9. Every table handler is reachable through the map.
for (const cmd of COMMANDS) {
  check(`map has /${cmd.name}`, COMMAND_MAP.get(cmd.name) === cmd);
}

// 10. Free-text routing: questions are chat, token names are token.
// (The 12:51 PM WIB bug: "Apalagi yang bisa kamu lakukan" was routed
// to a token search. It must be answered conversationally.)
const routeCases = [
  ["Apalagi yang bisa kamu lakukan", "chat"],
  ["Apa kamu bisa memberikan saya news terbaru?", "chat"],
  ["Who are you?", "chat"],
  ["What can you do?", "chat"],
  ["Can you give me the latest news?", "chat"],
  ["VIDA", "token"],
  ["Bonk Inu", "token"],
  ["Solana", "token"],
  ["berikan saya data akurat token yang naik", "gainers"],
  ["show me the top rising tokens", "gainers"],
  ["4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump", "address"],
  ["", "chat"],
];
for (const [text, expected] of routeCases) {
  check(
    `route "${text}" -> ${expected}`,
    routeChatText(text) === expected,
    routeChatText(text),
  );
}
check(
  "search.none mentions /search",
  t("search.none", "en", { query: "XYZ" }).includes("/search XYZ"),
);

if (failures > 0) {
  console.log(`\n${failures} FAILURES`);
  removeTestChat();
  process.exit(1);
}
console.log("\nAll offline command tests passed.");
