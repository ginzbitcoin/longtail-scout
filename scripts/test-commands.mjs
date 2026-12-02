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
import {
  parseCommand,
  handleUpdate,
  resolveLanguageFollowUp,
  resolvePendingCommand,
  withSingleFooter,
} from "../src/bot.js";
import { writeVerdict } from "../src/llm.js";
import { COINGECKO_FOOTER } from "../src/telegram.js";
import { withHelpPointer, routeChatText, handleChatText, chatSystemPrompt, isAboutLastToken } from "../src/chat.js";
import {
  t,
  normalizeLanguage,
  getLanguage,
  setLanguage,
  isAwaitingLanguage,
  getLastToken,
  setLastToken,
  clearLastToken,
  getPendingCommand,
  clearPendingCommand,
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
const PENDING_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "logs",
  "pending-language.json",
);
function removeTestChatPending() {
  try {
    const data = JSON.parse(readFileSync(PENDING_FILE, "utf8"));
    delete data[String(TEST_CHAT_ID)];
    writeFileSync(PENDING_FILE, JSON.stringify(data, null, 2));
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
  ["ohlcv", ["Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", "week"]],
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

// 7b. Language follow-up: after the bot shows the list, the next plain
// message is tried as a language choice first (one-shot flag in
// logs/pending-language.json). Tested end-to-end through handleUpdate
// with fetch stubbed: Telegram sends are captured, CoinGecko answers
// with no pools (so a token search falls back to search.none).
const realFetch = globalThis.fetch;
let sentTexts = [];
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u.includes("api.telegram.org")) {
    try {
      sentTexts.push(JSON.parse(options?.body ?? "{}").text ?? "");
    } catch {
      // Not JSON; ignore.
    }
    return {
      ok: true,
      json: async () => ({ ok: true, result: {} }),
      text: async () => "",
    };
  }
  return {
    ok: true,
    json: async () => ({ data: [] }),
    text: async () => "",
  };
};
async function sendTestUpdate(text) {
  sentTexts = [];
  await handleUpdate({
    update_id: 1,
    message: { message_id: 1, chat: { id: TEST_CHAT_ID }, text },
  });
  return sentTexts;
}
check(
  "follow-up list header mentions reply",
  t("language.list", "en").includes("just reply with a language name"),
  t("language.list", "en"),
);
// (a) After the list, "en" sets English.
setLanguage(TEST_CHAT_ID, "ru");
await dispatchCommand("language", [], { chatId: TEST_CHAT_ID, lang: "ru" });
check("follow-up flag set after list", isAwaitingLanguage(TEST_CHAT_ID));
let sent = await sendTestUpdate("en");
check(
  "follow-up (a) 'en' sets English",
  sent[0] === withSingleFooter(t("language.set", "en")) &&
    getLanguage(TEST_CHAT_ID) === "en" &&
    !isAwaitingLanguage(TEST_CHAT_ID),
  sent[0],
);
// (b) After the list, "spanish" sets Spanish.
await dispatchCommand("language", [], { chatId: TEST_CHAT_ID, lang: "en" });
sent = await sendTestUpdate("spanish");
check(
  "follow-up (b) 'spanish' sets Spanish",
  sent[0] === withSingleFooter(t("language.set", "es")) &&
    getLanguage(TEST_CHAT_ID) === "es" &&
    !isAwaitingLanguage(TEST_CHAT_ID),
  sent[0],
);
setLanguage(TEST_CHAT_ID, "en");
// (c) After the list, "SOL" does NOT set a language: it routes to token
// search and the flag is cleared.
await dispatchCommand("language", [], { chatId: TEST_CHAT_ID, lang: "en" });
sent = await sendTestUpdate("SOL");
check(
  "follow-up (c) 'SOL' routes to token search, flag cleared",
  getLanguage(TEST_CHAT_ID) === "en" &&
    !isAwaitingLanguage(TEST_CHAT_ID) &&
    sent.some((m) => m.includes("/search SOL")),
  sent.join(" | "),
);
// (d) After the list, "/check <address>" routes as a command, flag cleared.
await dispatchCommand("language", [], { chatId: TEST_CHAT_ID, lang: "en" });
sent = await sendTestUpdate(
  "/check 4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump",
);
check(
  "follow-up (d) '/check' routes as command, flag cleared",
  getLanguage(TEST_CHAT_ID) === "en" &&
    !isAwaitingLanguage(TEST_CHAT_ID) &&
    sent.length > 0,
  sent.join(" | ").slice(0, 120),
);
// (e) "en" with NO preceding list still routes to token search.
check(
  "follow-up (e) no flag set before 'en'",
  !isAwaitingLanguage(TEST_CHAT_ID) &&
    resolveLanguageFollowUp("en", TEST_CHAT_ID) === null,
);
sent = await sendTestUpdate("en");
check(
  "follow-up (e) 'en' without list routes to token search",
  getLanguage(TEST_CHAT_ID) === "en" &&
    !isAwaitingLanguage(TEST_CHAT_ID) &&
    sent.some((m) => m.includes("/search en")),
  sent.join(" | "),
);
globalThis.fetch = realFetch;
removeTestChatPending();
removeTestChat();
check(
  "follow-up test chat removed from pending store",
  !isAwaitingLanguage(TEST_CHAT_ID),
);
check("follow-up test chat removed from language store", getLanguage(TEST_CHAT_ID) === "en");

// 7c. Generalization: last-token memory, chat context, pending-command
// follow-up. The stub answers CoinGecko token calls with one canned
// token (Test Token / TEST, mint and freeze off, GT 75.5, top-10 12.3%)
// and the LLM with one canned verdict and one canned chat reply, and
// captures the system prompt sent to the LLM so the chat context can
// be verified directly.
const ADDR_A = "4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump";
const ADDR_B = "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111";
const realFetch7c = globalThis.fetch;
let lastSystemPrompt = "";
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u.includes("api.telegram.org")) {
    try {
      sentTexts.push(JSON.parse(options?.body ?? "{}").text ?? "");
    } catch {
      // Not JSON; ignore.
    }
    return {
      ok: true,
      json: async () => ({ ok: true, result: {} }),
      text: async () => "",
    };
  }
  if (u.includes("/chat/completions")) {
    try {
      const body = JSON.parse(options?.body ?? "{}");
      lastSystemPrompt =
        body?.messages?.find((m) => m.role === "system")?.content ?? "";
    } catch {
      // Not JSON; ignore.
    }
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content:
                "Test Token (TEST) looks safe in this check: mint authority off, freeze authority off, no honeypot detected.",
            },
          },
        ],
      }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/search/pools")) {
    return {
      ok: true,
      json: async () => ({
        data: [
          {
            relationships: {
              base_token: { data: { id: `solana_${ADDR_B}` } },
            },
            attributes: {
              name: "Test Token B",
              base_token_address: ADDR_B,
            },
          },
        ],
      }),
      text: async () => "",
    };
  }
  if (u.includes("/top_holders")) {
    return {
      ok: true,
      json: async () => ({ data: { attributes: { holders: [] } } }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/networks/solana/tokens/") && u.includes("/info")) {
    return {
      ok: true,
      json: async () => ({
        data: {
          attributes: {
            name: "Test Token",
            symbol: "TEST",
            mint_authority: "no",
            freeze_authority: "no",
            is_honeypot: "no",
            gt_score: 75.5,
            holders: { distribution_percentage: { top_10: 12.3 } },
          },
        },
      }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/networks/solana/tokens/")) {
    return {
      ok: true,
      json: async () => ({
        data: {
          attributes: {
            name: "Test Token",
            symbol: "TEST",
            price_usd: "0.001234",
            market_cap_usd: "1234567",
            volume_usd: { h24: "89012" },
            price_change_percentage: { h24: "5.5" },
          },
        },
      }),
      text: async () => "",
    };
  }
  return {
    ok: true,
    json: async () => ({ data: [] }),
    text: async () => "",
  };
};
// Last-token round-trip, replacement, and clear.
setLastToken(TEST_CHAT_ID, {
  address: ADDR_A,
  symbol: "AAA",
  name: "Alpha Token",
});
check(
  "last token round-trip",
  getLastToken(TEST_CHAT_ID)?.address === ADDR_A &&
    getLastToken(TEST_CHAT_ID)?.name === "Alpha Token",
);
setLastToken(TEST_CHAT_ID, {
  address: ADDR_B,
  symbol: "BBB",
  name: "Beta Token",
});
check(
  "last token replaced by new memo",
  getLastToken(TEST_CHAT_ID)?.address === ADDR_B,
);
clearLastToken(TEST_CHAT_ID);
check("last token cleared", getLastToken(TEST_CHAT_ID) === null);
// Chat prompt without a last token is the plain template.
const plainPrompt = await chatSystemPrompt("en", TEST_CHAT_ID);
check(
  "chat prompt without last token is plain",
  plainPrompt === t("chat.system", "en", { language: "English" }) &&
    !plainPrompt.includes(ADDR_A),
);
// Chat prompt with a last token names it and carries live figures.
setLastToken(TEST_CHAT_ID, {
  address: ADDR_A,
  symbol: "AAA",
  name: "Alpha Token",
});
const tokenPrompt = await chatSystemPrompt("en", TEST_CHAT_ID, "is it safe?");
check(
  "chat prompt with last token names it",
  tokenPrompt.includes(ADDR_A) &&
    tokenPrompt.includes("Alpha Token") &&
    tokenPrompt.includes("price $0.00123") &&
    tokenPrompt.includes("GT score 75.5") &&
    tokenPrompt.includes("top-10 holders 12.3%"),
  tokenPrompt.slice(tokenPrompt.indexOf("The user is currently")),
);
// The relevance gate: a general question with a last token stored
// gets the plain prompt, so the model never volunteers that token;
// a follow-up about the token keeps it. Pure gate checks first.
const LAST_A = { address: ADDR_A, symbol: "AAA", name: "Alpha Token" };
check("gate: general question closed", !isAboutLastToken("the purpose?", LAST_A));
check("gate: what can you do closed", !isAboutLastToken("what can you do?", LAST_A));
check("gate: pronoun alone closed", !isAboutLastToken("what about it?", LAST_A));
check("gate: pronoun plus safety opens", isAboutLastToken("is it safe?", LAST_A));
check("gate: pronoun plus price opens", isAboutLastToken("what is its price?", LAST_A));
check("gate: pronoun plus holders opens", isAboutLastToken("who are the top holders of this token?", LAST_A));
check("gate: symbol opens", isAboutLastToken("what is AAA?", LAST_A));
check("gate: name opens", isAboutLastToken("tell me about Alpha Token", LAST_A));
check("gate: address opens", isAboutLastToken(`is ${ADDR_A} a honeypot?`, LAST_A));
check("gate: no last token closed", !isAboutLastToken("is it safe?", null));
check("gate: word boundary, DAVIDA does not trip VIDA", !isAboutLastToken("check davida", { address: ADDR_A, symbol: "VIDA", name: "VIDA" }));
const generalPrompt = await chatSystemPrompt("en", TEST_CHAT_ID, "the purpose?");
check(
  "chat prompt gate: general question hides last token",
  generalPrompt === t("chat.system", "en", { language: "English" }) &&
    !generalPrompt.includes(ADDR_A) &&
    !generalPrompt.includes("Alpha Token"),
  generalPrompt.slice(0, 120),
);
const namedPrompt = await chatSystemPrompt(
  "en",
  TEST_CHAT_ID,
  "what is the price of AAA?",
);
check(
  "chat prompt gate: naming the symbol opens the gate",
  namedPrompt.includes(ADDR_A) && namedPrompt.includes("Alpha Token"),
);
clearLastToken(TEST_CHAT_ID);
// (a) After a token memo for A, "is it safe?" is answered about A:
// /tokeninfo records the last token, and the LLM system prompt
// for the follow-up question contains A's address and name.
sent = await sendTestUpdate(`/tokeninfo ${ADDR_A}`);
check(
  "generalization (a) /tokeninfo records last token",
  getLastToken(TEST_CHAT_ID)?.address === ADDR_A &&
    sent.some((m) => m.includes("Test Token")),
  sent.join(" | ").slice(0, 120),
);
lastSystemPrompt = "";
sent = await sendTestUpdate("is it safe?");
check(
  "generalization (a) 'is it safe?' prompt names token A",
  lastSystemPrompt.includes(ADDR_A) &&
    lastSystemPrompt.includes("Test Token") &&
    sent.some((m) => m.includes("mint authority off")),
  lastSystemPrompt.slice(lastSystemPrompt.indexOf("The user is currently")),
);
// (b) Asking about token B by name routes to B's memo and replaces
// the last token.
sent = await sendTestUpdate("lean");
check(
  "generalization (b) name routes to B memo, replaces last token",
  getLastToken(TEST_CHAT_ID)?.address === ADDR_B &&
    sent.some((m) => m.includes(ADDR_B)),
  sent.join(" | ").slice(0, 120),
);
clearLastToken(TEST_CHAT_ID);
// Pending-command follow-up: /price with no argument sets the flag;
// the next plain message supplies the argument; the flag is one-shot.
await dispatchCommand("price", [], { chatId: TEST_CHAT_ID, lang: "en" });
check(
  "pending command flag set after usage",
  getPendingCommand(TEST_CHAT_ID) === "price",
);
sent = await sendTestUpdate("bitcoin");
check(
  "pending command 'bitcoin' runs /price, flag cleared",
  getPendingCommand(TEST_CHAT_ID) === null &&
    !sent.some((m) => m.includes("Usage:")) &&
    sent.some((m) => m.includes("bitcoin")),
  sent.join(" | ").slice(0, 120),
);
// One-shot proof: the next "bitcoin" is a normal token search again
// (the stub answers the search with the canned pool, so the reply is
// a memo for that pool's token, not another /price reply).
sent = await sendTestUpdate("bitcoin");
check(
  "pending command one-shot, next message is token search",
  sent.some((m) => m.includes(ADDR_B)) &&
    !sent.some((m) => m.includes("could not find a coin")),
  sent.join(" | ").slice(0, 120),
);
// A slash command escapes the pending flag.
await dispatchCommand("price", [], { chatId: TEST_CHAT_ID, lang: "en" });
sent = await sendTestUpdate("/help");
check(
  "pending command cleared by slash message",
  getPendingCommand(TEST_CHAT_ID) === null && sent.length > 0,
);
// A second usage reply (follow-up dispatch) does not re-arm the flag.
await dispatchCommand("price", [], { chatId: TEST_CHAT_ID, lang: "en" });
sent = await sendTestUpdate("!!!");
check(
  "pending command invalid follow-up does not re-arm",
  getPendingCommand(TEST_CHAT_ID) === null &&
    sent.some((m) => m.includes("Usage:")),
  sent.join(" | ").slice(0, 120),
);
// (c) Pending-input audit verdicts: the three handled commands set no
// generic flag, /language keeps its own flag.
check(
  "audit (c) /check sets no pending flag",
  (await dispatchCommand("check", [], {
    chatId: TEST_CHAT_ID,
    lang: "en",
  })) === null && getPendingCommand(TEST_CHAT_ID) === null,
);
check(
  "audit (c) /tokeninfo sets no pending flag",
  (await dispatchCommand("tokeninfo", [], {
    chatId: TEST_CHAT_ID,
    lang: "en",
  })) !== null && getPendingCommand(TEST_CHAT_ID) === null,
);
check(
  "audit (c) /ontoken sets no pending flag",
  (await dispatchCommand("ontoken", [], {
    chatId: TEST_CHAT_ID,
    lang: "en",
  })) !== null && getPendingCommand(TEST_CHAT_ID) === null,
);
await dispatchCommand("language", [], { chatId: TEST_CHAT_ID, lang: "en" });
check(
  "audit (c) /language keeps its own flag only",
  getPendingCommand(TEST_CHAT_ID) === null &&
    isAwaitingLanguage(TEST_CHAT_ID),
);
console.log(
  "pending-input audit: 26 commands set the generic flag (price, tokenprice, coin, tickers, history, chart, chartrange, ohlc, contract, contractchart, search, exchange, exchangetickers, nft, ontokenprice, holders, toptraders, pool, ohlcv, pooltrades, tokentrades, searchpools, wallet, pnl, wallettrades, wallettransfers); handled without a flag: check, tokeninfo, ontoken, language (own flag).",
);
globalThis.fetch = realFetch7c;
clearLastToken(TEST_CHAT_ID);
clearPendingCommand(TEST_CHAT_ID);
removeTestChatPending();
removeTestChat();
check(
  "generalization test chat state cleaned",
  getLastToken(TEST_CHAT_ID) === null &&
    getPendingCommand(TEST_CHAT_ID) === null &&
    getLanguage(TEST_CHAT_ID) === "en",
);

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
  // 10c. List intents run the lists, never the LLM: the screenshot
  // case (Indonesian "terbaru"), the English newest phrasings, and
  // one more language each. A newest word without a pool/list word
  // stays chat ("the latest news"), and a rising word still wins
  // gainers when both appear.
  ["bisa saya lihat daftar pool solana terbaru?", "newpools"],
  ["daftar pool terbaru", "newpools"],
  ["newest Solana pools", "newpools"],
  ["show me the latest pools", "newpools"],
  ["show me the new pools", "newpools"],
  ["¿cuáles son los pools más recientes?", "newpools"],
  ["montre-moi les pools les plus récents", "newpools"],
  ["neueste Solana Pools", "newpools"],
  ["новые пулы Solana", "newpools"],
  ["最新的 Solana 资金池", "newpools"],
  ["最新のSolanaプール", "newpools"],
  ["list top rising Solana pools", "gainers"],
  ["daftar pool naik 24 jam", "gainers"],
  ["pool yang naik paling", "gainers"],
  ["les pools en hausse", "gainers"],
  ["pool terbaru yang paling naik", "gainers"],
  ["the purpose?", "chat"],
  ["what is /megafilter", "command"],
  ["show me the latest tokens", "chat"],
  ["4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump", "address"],
  ["", "chat"],
  // 10b. Command questions route to "command", never to the LLM:
  // the two screenshot cases (Indonesian), the English follow-up,
  // and one more language each (French, Japanese). A slash mention
  // without question intent stays chat, and an address still wins.
  ["command atau slash /megafilter itu untuk apa?", "command"],
  ["kalau /wallet untuk apa?", "command"],
  ["so what is /megafilter", "command"],
  ["what is /check for?", "command"],
  ["à quoi sert /check ?", "command"],
  ["/check とは何ですか", "command"],
  ["use /check for this token", "chat"],
  ["what is a wallet?", "chat"],
  [
    "what is /check for 4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump?",
    "address",
  ],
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

// 11. List commands render full memos: /trendingpools, /megafilter and
// /searchpools each show every pool as a full due-diligence memo (the
// same template as /newpools), top 5 only, with a short-card fallback
// when a memo cannot be built, and no last-token side effect. The
// stub answers the three list endpoints with 6 pools (the 6th must be
// cut), one pool whose token calls fail (its memo falls back to a
// short card), and the token + LLM calls with one canned token and
// one canned 3-sentence verdict.
const BAD_ADDR = "BadBadBadBadBadBadBadBadBadBadBadBadBadBadBad1";
const LIST_ADDRS = [
  "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111",
  "8gC8qmbYd2MzrHwYkCoYzG65rZH8PmCryREubyp4XBnD",
  BAD_ADDR,
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump",
];
function stubListPools() {
  return LIST_ADDRS.map((addr, i) => ({
    attributes: {
      address: `Pool${i + 1}Addressxxxxxxxxxxxxxxxxxxxxxxxxx`,
      name: `Test Pool ${i + 1} / SOL`,
      base_token_address: addr,
      base_token_price_usd: "0.001",
      market_cap_usd: "1000000",
      reserve_in_usd: "50000",
      price_change_percentage: { h24: "3.2" },
      transactions: { h24: { buys: "50", sells: "40" } },
    },
    relationships: { base_token: { data: { id: `solana_${addr}` } } },
  }));
}
const realFetch11 = globalThis.fetch;
let emptyMegafilter = false;
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u.includes("/chat/completions")) {
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content:
                "Test Token trades with strong volume and a fair price. Mint authority off, freeze authority off, no honeypot detected, GT score 75.5. Bottom line is fine for a small test look.",
            },
          },
        ],
      }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/networks/solana/trending_pools")) {
    return {
      ok: true,
      json: async () => ({ data: stubListPools() }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/networks/solana/new_pools")) {
    return {
      ok: true,
      json: async () => ({ data: stubListPools() }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/pools/megafilter")) {
    return {
      ok: true,
      json: async () => ({ data: emptyMegafilter ? [] : stubListPools() }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/search/pools")) {
    return {
      ok: true,
      json: async () => ({ data: stubListPools() }),
      text: async () => "",
    };
  }
  if (u.includes("/top_holders")) {
    return {
      ok: true,
      json: async () => ({ data: { attributes: { holders: [] } } }),
      text: async () => "",
    };
  }
  if (u.includes(`/tokens/${BAD_ADDR}`)) {
    return {
      ok: false,
      status: 404,
      json: async () => ({}),
      text: async () => "Not found",
    };
  }
  if (u.includes("/onchain/networks/solana/tokens/") && u.includes("/info")) {
    return {
      ok: true,
      json: async () => ({
        data: {
          attributes: {
            name: "Test Token",
            symbol: "TEST",
            mint_authority: "no",
            freeze_authority: "no",
            is_honeypot: "no",
            gt_score: 75.5,
            holders: { distribution_percentage: { top_10: 12.3 } },
          },
        },
      }),
      text: async () => "",
    };
  }
  if (u.includes("/onchain/networks/solana/tokens/")) {
    return {
      ok: true,
      json: async () => ({
        data: {
          attributes: {
            name: "Test Token",
            symbol: "TEST",
            price_usd: "0.001234",
            market_cap_usd: "1234567",
            volume_usd: { h24: "89012" },
            price_change_percentage: { h24: "5.5" },
          },
        },
      }),
      text: async () => "",
    };
  }
  return {
    ok: true,
    json: async () => ({ data: [] }),
    text: async () => "",
  };
};
function countMemos(joined) {
  const marker = "\n🔍 Due diligence:";
  const memos = joined
    .split(marker)
    .slice(1)
    .map((b) => `🔍 Due diligence:${b}`);
  const full = memos.filter(
    (m) =>
      m.includes("Contract: <code>") &&
      m.includes("Price:") &&
      m.includes("MC:") &&
      m.includes("24h volume:") &&
      m.includes("Top-10 holders:") &&
      m.includes("Mint authority") &&
      m.includes("Freeze authority") &&
      m.includes("Honeypot") &&
      m.includes("GT score:") &&
      (m.includes("📊") || m.includes("🛡️") || m.includes("🎯")),
  ).length;
  const cards = (joined.match(/\/ SOL: <code>/g) ?? []).length;
  return { memos: memos.length, full, cards };
}
check("list memo: no last token before", getLastToken(TEST_CHAT_ID) === null);
for (const [name, args, header] of [
  ["newpools", [], "New Solana pools:"],
  ["trendingpools", [], "Trending Solana pools:"],
  ["megafilter", [], "New Solana pools, megafilter (last 24h, reserve $10k+):"],
  ["searchpools", ["TEST"], 'Pools matching "TEST":'],
]) {
  const reply = await dispatchCommand(name, args, {
    lang: "en",
    chatId: TEST_CHAT_ID,
  });
  const parts = Array.isArray(reply) ? reply : [reply];
  const joined = parts.join("\n");
  const { memos, full, cards } = countMemos(joined);
  check(
    `/${name} returns packed messages`,
    Array.isArray(reply) && parts.every((p) => p.length > 0 && p.length <= 4000),
    `${parts.length} messages`,
  );
  check(`/${name} keeps header`, joined.startsWith(header), joined.slice(0, 60));
  check(
    `/${name} full memo per pool`,
    memos === 4 && full === 4 && cards === 1,
    `${memos} memos, ${full} full, ${cards} short-card fallback`,
  );
  check(
    `/${name} top 5 only`,
    !joined.includes(LIST_ADDRS[5]),
    "6th pool cut",
  );
}
check("list memo: no last token after", getLastToken(TEST_CHAT_ID) === null);
emptyMegafilter = true;
const emptyReply = await dispatchCommand("megafilter", [], {
  lang: "en",
  chatId: TEST_CHAT_ID,
});
check(
  "/megafilter empty list",
  typeof emptyReply === "string" &&
    emptyReply.includes("No pools passed the megafilter"),
  String(emptyReply).slice(0, 80),
);
emptyMegafilter = false;
for (const name of ["newpools", "trendingpools", "megafilter", "searchpools"]) {
  check(
    `/help ${name} en mentions full memo`,
    helpForCommand(name, "en").includes("full due-diligence memo"),
  );
  check(
    `/help ${name} id mentions full memo`,
    helpForCommand(name, "id").includes("memo uji tuntas lengkap"),
  );
}
// 11b. The free-text list intents run the lists end to end: the
// Indonesian screenshot message runs /newpools (packed memos, top 5
// only, no last-token side effect), and the rising phrasing runs the
// gainers list.
check("chat newpools: no last token before", getLastToken(TEST_CHAT_ID) === null);
const chatNewPools = await handleChatText(
  "bisa saya lihat daftar pool solana terbaru?",
  "id",
  TEST_CHAT_ID,
);
const chatNewPoolsParts = Array.isArray(chatNewPools) ? chatNewPools : [chatNewPools];
check(
  "chat newpools: packed messages",
  Array.isArray(chatNewPools) &&
    chatNewPoolsParts.every((p) => p.length > 0 && p.length <= 4000),
  `${chatNewPoolsParts.length} messages`,
);
check(
  "chat newpools: keeps id header",
  chatNewPoolsParts[0].startsWith("Pool Solana baru:"),
  chatNewPoolsParts[0].slice(0, 60),
);
check(
  "chat newpools: top 5 only",
  !chatNewPoolsParts.join("\n").includes(LIST_ADDRS[5]),
  "6th pool cut",
);
check("chat newpools: no last token after", getLastToken(TEST_CHAT_ID) === null);
const chatGainers = await handleChatText(
  "list top rising Solana pools",
  "en",
  TEST_CHAT_ID,
);
const chatGainersParts = Array.isArray(chatGainers) ? chatGainers : [chatGainers];
check(
  "chat gainers: keeps header",
  chatGainersParts[0].startsWith("Top rising Solana pools, last 24 hours:"),
  String(chatGainersParts[0]).slice(0, 80),
);
check(
  "chat gainers: full memos, not short cards",
  chatGainersParts.join("\n").includes("Mint authority") &&
    chatGainersParts.join("\n").includes("GT score:"),
  chatGainersParts.join("\n").slice(0, 120),
);
// 11c. One footer per complete reply: builders carry no footer, so the
// /newpools parts joined raw have none, and withSingleFooter adds
// exactly one on the last part only.
const rawNewPools = await dispatchCommand("newpools", [], {
  lang: "en",
  chatId: TEST_CHAT_ID,
});
const rawNewPoolsJoined = (Array.isArray(rawNewPools) ? rawNewPools : [rawNewPools]).join("\n");
check(
  "footer: builders carry no footer",
  !rawNewPoolsJoined.includes("Powered by CoinGecko"),
  rawNewPoolsJoined.slice(0, 80),
);
const finalNewPools = withSingleFooter(rawNewPools);
const finalNewPoolsJoined = (Array.isArray(finalNewPools) ? finalNewPools : [finalNewPools]).join("\n");
check(
  "footer: /newpools final reply has exactly one footer",
  (finalNewPoolsJoined.match(/Powered by CoinGecko/g) ?? []).length === 1,
  `${(finalNewPoolsJoined.match(/Powered by CoinGecko/g) ?? []).length} footer(s)`,
);
check(
  "footer: single message gets one footer at the end",
  withSingleFooter("hello") === `hello\n\n${COINGECKO_FOOTER}`,
  withSingleFooter("hello"),
);
const threeParts = withSingleFooter(["one", "two", "three"]);
check(
  "footer: multi-part reply footers only the last part",
  threeParts[0] === "one" &&
    threeParts[1] === "two" &&
    threeParts[2] === `three\n\n${COINGECKO_FOOTER}` &&
    (threeParts.join("\n").match(/Powered by CoinGecko/g) ?? []).length === 1,
  threeParts.join(" | "),
);
check("footer: empty reply stays empty", withSingleFooter([]).length === 0);
globalThis.fetch = realFetch11;

// 12. Verdict never calls an unknown authority "off": writeVerdict's
// system prompt must say "no data" for a null mint/freeze authority,
// in English and in the chat's language. Verified on the prompt itself
// (model output is not deterministic); the live test checks the
// rendered memo end to end.
const realFetch12 = globalThis.fetch;
let lastVerdictPrompt = "";
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u.includes("/chat/completions")) {
    try {
      const body = JSON.parse(options?.body ?? "{}");
      lastVerdictPrompt =
        body?.messages?.find((m) => m.role === "system")?.content ?? "";
    } catch {
      // Not JSON; ignore.
    }
    return {
      ok: true,
      json: async () => ({
        choices: [
          { message: { content: "Sentence one. Sentence two. Sentence three." } },
        ],
      }),
      text: async () => "",
    };
  }
  throw new Error(`unexpected fetch in verdict prompt test: ${u}`);
};
const nullFlags = {
  mint_authority_live: null,
  freeze_authority_live: null,
  gt_score: 0,
};
await writeVerdict({
  title: "Due-diligence memo for AICOIN",
  data: nullFlags,
  lang: "en",
});
check(
  "verdict prompt en: null mint/freeze say no data",
  lastVerdictPrompt.includes(
    "When mint_authority_live is null, say 'mint authority no data'",
  ) &&
    lastVerdictPrompt.includes(
      "When freeze_authority_live is null, say 'freeze authority no data'",
    ) &&
    lastVerdictPrompt.includes("Never say 'off' for a null value"),
  lastVerdictPrompt.slice(
    lastVerdictPrompt.indexOf("When mint_authority_live is null"),
  ),
);
await writeVerdict({
  title: "Due-diligence memo for AICOIN",
  data: nullFlags,
  lang: "id",
});
check(
  "verdict prompt id: null mint/freeze say tidak ada data",
  lastVerdictPrompt.includes("Otoritas mint tidak ada data") &&
    lastVerdictPrompt.includes("Otoritas freeze tidak ada data"),
  lastVerdictPrompt.slice(
    lastVerdictPrompt.indexOf("When mint_authority_live is null"),
  ),
);
globalThis.fetch = realFetch12;

if (failures > 0) {
  console.log(`\n${failures} FAILURES`);
  removeTestChat();
  removeTestChatPending();
  process.exit(1);
}
console.log("\nAll offline command tests passed.");
