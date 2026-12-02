// Live tests for every slash command, run through the transient test
// driver (vault surrogates for the CoinGecko + LLM keys):
//   python3 /tmp/run-handler-test.py node scripts/test-commands-live.mjs
// One endpoint failing on a valid call is recorded and the run goes
// on; it does not block the whole build. The script exits 1 when any
// test failed, so the failure list is visible in the output.
// The Telegram menu registration is NOT tested here: it needs the real
// bot token, which the driver deliberately does not provide. The VPS
// service registers the menu on startup instead.
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  dispatchCommand,
  helpMessages,
  helpForCommand,
} from "../src/commands.js";
import { handleChatText } from "../src/chat.js";
import { buildCheckMemo } from "../src/memo.js";
import { writeVerdict } from "../src/llm.js";
import { withSingleFooter } from "../src/bot.js";
import { getLanguage, setLanguage, t } from "../src/i18n.js";

const VIDA = "4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump";
const SOL_USDC_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const WALLET = "Bj2b8snWGC74RmUEe9VAy5C8Tfs2dtgMfVkK2qFSzvVo";
const TEST_CHAT_ID = 999999999;

// The /language list, alphabetical by English name.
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

const results = [];
function record(label, ok, detail = "") {
  results.push({ label, ok, detail });
  const excerpt = String(detail).replace(/\n/g, " | ").slice(0, 160);
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${excerpt ? ` :: ${excerpt}` : ""}`);
}

// A reply passes when it is a real answer, not an error wrapper.
// "No recent trades" and similar empty states are valid answers:
// the endpoint worked, the data is just empty. A reply may be an
// array of packed messages (/newpools): every part must be a real
// answer, each under the Telegram limit.
function isAnswer(reply) {
  const parts = Array.isArray(reply) ? reply : [reply];
  return (
    parts.length > 0 &&
    parts.every(
      (part) =>
        typeof part === "string" &&
        part.length > 0 &&
        part.length <= 4000 &&
        !part.startsWith("Could not") &&
        !part.includes("Could not run"),
    )
  );
}

async function cmd(label, name, args, lang = "en") {
  try {
    const reply = await dispatchCommand(name, args, {
      lang,
      chatId: TEST_CHAT_ID,
    });
    record(label, isAnswer(reply), reply);
  } catch (error) {
    record(label, false, `threw: ${error.message}`);
  }
}

async function main() {
  // --- /help, both languages ---
  for (const lang of ["en", "id"]) {
    const messages = helpMessages(lang);
    const sizes = messages.map((m) => m.length).join("+");
    record(
      `/help ${lang}`,
      messages.length >= 2 &&
        messages.length <= 6 &&
        messages.every((m) => m.length <= 4000),
      `${messages.length} messages, sizes ${sizes}`,
    );
  }
  record(
    "/help price detail",
    helpForCommand("price", "en").includes("/simple/price"),
    helpForCommand("price", "en").split("\n").slice(0, 2).join(" | "),
  );

  // --- Representative command set (one live call per command) ---
  await cmd("/price solana", "price", ["solana"]);
  await cmd("/price solana eur", "price", ["solana", "eur"]);
  await cmd("/tokenprice solana USDC", "tokenprice", ["solana", USDC]);
  await cmd("/currencies", "currencies", []);
  await cmd("/coins", "coins", []);
  await cmd("/coin solana", "coin", ["solana"]);
  await cmd("/tickers solana", "tickers", ["solana"]);
  await cmd("/history solana 30-11-2026", "history", ["solana", "30-11-2026"]);
  await cmd("/chart solana", "chart", ["solana"]);
  await cmd("/chartrange solana", "chartrange", ["solana", "2026-11-01", "2026-12-01"]);
  await cmd("/ohlc solana", "ohlc", ["solana"]);
  await cmd("/contract solana USDC", "contract", ["solana", USDC]);
  await cmd("/contractchart solana USDC", "contractchart", ["solana", USDC]);
  await cmd("/search solana", "search", ["solana"]);
  await cmd("/trending", "trending", []);
  await cmd("/categories", "categories", []);
  await cmd("/categorylist", "categorylist", []);
  await cmd("/platforms", "platforms", []);
  await cmd("/global", "global", []);
  await cmd("/defi", "defi", []);
  await cmd("/exchanges", "exchanges", []);
  await cmd("/exchangelist", "exchangelist", []);
  await cmd("/exchange binance", "exchange", ["binance"]);
  await cmd("/exchangetickers binance", "exchangetickers", ["binance"]);
  await cmd("/derivatives", "derivatives", []);
  await cmd("/nfts", "nfts", []);
  await cmd("/nft cryptopunks", "nft", ["cryptopunks"]);
  await cmd("/networks", "networks", []);
  await cmd("/ontokenprice solana VIDA,USDC", "ontokenprice", ["solana", `${VIDA},${USDC}`]);
  await cmd("/ontoken VIDA", "ontoken", [VIDA]);
  await cmd("/tokeninfo VIDA", "tokeninfo", [VIDA]);
  await cmd("/holders VIDA", "holders", [VIDA]);
  await cmd("/toptraders VIDA", "toptraders", [VIDA]);
  await cmd("/pool SOL/USDC pool", "pool", [SOL_USDC_POOL]);
  await cmd("/ohlcv SOL/USDC pool", "ohlcv", [SOL_USDC_POOL]);
  await cmd("/pooltrades SOL/USDC pool", "pooltrades", [SOL_USDC_POOL]);
  await cmd("/tokentrades VIDA", "tokentrades", [VIDA]);
  // --- List commands render a full memo per pool (2 Dec 2026) ---
  // Same template as /check: contract, price, MC, 24h volume, top-10
  // holders, mint/freeze authority, honeypot, GT score, verdict, footer.
  // /newpools, /trendingpools, /megafilter and /searchpools share this
  // check: same filter, order and top-5 count as before, only the
  // per-pool rendering changed to full memos.
  async function fullMemos(label, name, args) {
    try {
      const reply = await dispatchCommand(name, args, {
        lang: "en",
        chatId: TEST_CHAT_ID,
      });
      const parts = Array.isArray(reply) ? reply : [reply];
      const joined = parts.join("\n");
      record(label, isAnswer(reply), joined.slice(0, 160));
      // Split into memo blocks on the memo title line. A short-card
      // fallback has no "Due diligence:" title; it carries
      // " / SOL: <code>" instead. (packMessages may fit everything in
      // one message, so counting parts tells nothing.)
      const marker = "\n🔍 Due diligence:";
      const memos = joined
        .split(marker)
        .slice(1)
        .map((b) => `🔍 Due diligence:${b}`);
      const cards = (joined.match(/\/ SOL: <code>/g) ?? []).length;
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
      record(
        `${label} full memo per pool`,
        parts.every((p) => p.length <= 4000) &&
          memos.length > 0 &&
          full === memos.length,
        `${parts.length} messages, ${memos.length + cards} pools, ${full}/${memos.length} full memos${cards > 0 ? `, ${cards} short-card fallback` : ""}`,
      );
    } catch (error) {
      record(label, false, `threw: ${error.message}`);
      record(`${label} full memo per pool`, false, `threw: ${error.message}`);
    }
  }
  await fullMemos("/newpools", "newpools", []);
  // --- One footer per complete reply (2 Dec 2026) ---
  // /newpools returns up to 5 memos: the raw parts carry no footer,
  // and the final reply (withSingleFooter) carries exactly one.
  try {
    const rawParts = await dispatchCommand("newpools", [], {
      lang: "en",
      chatId: TEST_CHAT_ID,
    });
    const rawJoined = (Array.isArray(rawParts) ? rawParts : [rawParts]).join("\n");
    const finalParts = withSingleFooter(rawParts);
    const finalJoined = (Array.isArray(finalParts) ? finalParts : [finalParts]).join("\n");
    record(
      "/newpools final reply has exactly one footer",
      rawJoined.includes("Due diligence") &&
        !rawJoined.includes("Powered by CoinGecko") &&
        (finalJoined.match(/Powered by CoinGecko/g) ?? []).length === 1,
      `${(rawJoined.match(/Powered by CoinGecko/g) ?? []).length} raw, ${(finalJoined.match(/Powered by CoinGecko/g) ?? []).length} final`,
    );
  } catch (error) {
    record("/newpools final reply has exactly one footer", false, `threw: ${error.message}`);
  }
  // --- /gainers returns full memos, same template as /newpools ---
  try {
    const gainers = await dispatchCommand("gainers", [], {
      lang: "en",
      chatId: TEST_CHAT_ID,
    });
    const gainersJoined = (Array.isArray(gainers) ? gainers : [gainers]).join("\n");
    record(
      "/gainers returns full memos",
      gainersJoined.includes("Top rising Solana pools") &&
        gainersJoined.includes("Mint authority") &&
        gainersJoined.includes("GT score:") &&
        !gainersJoined.includes("Powered by CoinGecko"),
      gainersJoined.slice(0, 80),
    );
  } catch (error) {
    record("/gainers returns full memos", false, `threw: ${error.message}`);
  }
  await fullMemos("/trendingpools", "trendingpools", []);
  await cmd("/gainers", "gainers", []);
  await fullMemos("/megafilter", "megafilter", []);
  await fullMemos("/searchpools VIDA", "searchpools", ["VIDA"]);
  await cmd("/onchaincategories", "onchaincategories", []);
  await cmd("/wallet user wallet", "wallet", [WALLET]);
  await cmd("/pnl user wallet", "pnl", [WALLET]);
  await cmd("/wallettrades solana wallet", "wallettrades", ["solana", WALLET]);
  await cmd("/wallettransfers solana wallet", "wallettransfers", ["solana", WALLET]);

  // --- /check regression: memo format unchanged, both languages ---
  // Builders carry no footer now: the memo itself has none, and the
  // send layer (withSingleFooter) adds exactly one link to CoinGecko.
  for (const lang of ["en", "id"]) {
    try {
      const memo = await buildCheckMemo(VIDA, lang);
      const label = lang === "en" ? "GT score" : "Skor GT";
      const finalMemo = withSingleFooter(memo);
      record(
        `/check VIDA memo ${lang}`,
        memo.includes(`<code>${VIDA}</code>`) &&
          !memo.includes("Powered by CoinGecko") &&
          memo.includes(label) &&
          finalMemo.includes("Powered by CoinGecko") &&
          finalMemo.includes('href="https://www.coingecko.com/"') &&
          (finalMemo.match(/Powered by CoinGecko/g) ?? []).length === 1,
        memo.split("\n").slice(0, 3).join(" | "),
      );
    } catch (error) {
      record(`/check VIDA memo ${lang}`, false, `threw: ${error.message}`);
    }
  }

  // --- /check with the new table example (SOL mint, 2 Dec 2026) ---
  // The example no longer uses VIDA; the SOL mint must return a valid
  // memo in both languages, with the contract in monospace.
  for (const lang of ["en", "id"]) {
    try {
      const memo = await buildCheckMemo(SOL, lang);
      const label = lang === "en" ? "GT score" : "Skor GT";
      const finalMemo = withSingleFooter(memo);
      record(
        `/check SOL memo ${lang}`,
        memo.includes(`<code>${SOL}</code>`) &&
          !memo.includes("Powered by CoinGecko") &&
          memo.includes(label) &&
          (finalMemo.match(/Powered by CoinGecko/g) ?? []).length === 1,
        memo.split("\n").slice(0, 3).join(" | "),
      );
    } catch (error) {
      record(`/check SOL memo ${lang}`, false, `threw: ${error.message}`);
    }
  }

  // --- Verdict never calls an unknown authority "off" (2 Dec 2026) ---
  // AICOIN's mint/freeze authorities are unreported: its memo field
  // lines say "belum terverifikasi", so the verdict sentence must not
  // say "nonaktif" for either authority. The check is conditional on
  // the field lines, so it stays valid if CoinGecko reports the
  // authorities later.
  const AICOIN = "6PjFVMmxb9cWnZhw5H3Q918moy6T3wD1n88jtVbZMnu";
  try {
    const memo = await buildCheckMemo(AICOIN, "id");
    const safetyLine =
      memo.split("\n").find((line) => line.startsWith("🛡️")) ?? "";
    const unknownMint = memo.includes("Otoritas mint: belum terverifikasi");
    const unknownFreeze = memo.includes(
      "Otoritas freeze: belum terverifikasi",
    );
    const mintOk =
      !unknownMint || !/Otoritas mint [^,]*nonaktif/.test(safetyLine);
    const freezeOk =
      !unknownFreeze || !/Otoritas freeze [^,]*nonaktif/.test(safetyLine);
    record(
      "/check AICOIN verdict never says nonaktif for unknown authority",
      memo.includes(`<code>${AICOIN}</code>`) && mintOk && freezeOk,
      `unknown mint=${unknownMint}, unknown freeze=${unknownFreeze} :: ${safetyLine.slice(0, 120)}`,
    );
  } catch (error) {
    // AICOIN was minutes old in the user's screenshot; if CoinGecko
    // no longer indexes it (404), the verdict check is skipped: the
    // prompt rule is covered deterministically by the offline test
    // (section 12), and the live writeVerdict check below covers the
    // model end to end.
    const skipped = String(error.message).includes("404");
    record(
      "/check AICOIN verdict never says nonaktif for unknown authority",
      skipped,
      skipped
        ? "AICOIN no longer indexed on CoinGecko (404), check skipped"
        : `threw: ${error.message}`,
    );
  }
  // Live writeVerdict with unknown authorities: the rendered verdict
  // must say "no data", never "off", for the null flags.
  try {
    const verdict = await writeVerdict({
      title: "Due-diligence memo for AICOIN",
      data: {
        mint_authority_live: null,
        freeze_authority_live: null,
        gt_score: 0,
      },
      lang: "en",
    });
    record(
      "live verdict with null authorities says no data, never off",
      !/mint authority off/i.test(verdict) &&
        !/freeze authority off/i.test(verdict) &&
        !/nonaktif/i.test(verdict) &&
        /no data/i.test(verdict),
      verdict.slice(0, 200),
    );
  } catch (error) {
    record(
      "live verdict with null authorities says no data, never off",
      false,
      `threw: ${error.message}`,
    );
  }
  try {
    const coins = await dispatchCommand("coins", [], {
      lang: "en",
      chatId: TEST_CHAT_ID,
    });
    const finalCoins = withSingleFooter(coins);
    record(
      "/coins final reply links to CoinGecko once",
      !coins.includes("Powered by CoinGecko") &&
        finalCoins.includes("Powered by CoinGecko") &&
        finalCoins.includes('href="https://www.coingecko.com/"') &&
        (finalCoins.match(/Powered by CoinGecko/g) ?? []).length === 1,
      String(finalCoins).split("\n").slice(-2).join(" | "),
    );
  } catch (error) {
    record("/coins final reply links to CoinGecko once", false, `threw: ${error.message}`);
  }

  // --- Free-text "Who are you?", both languages ---
  for (const lang of ["en", "id"]) {
    try {
      const reply = await handleChatText("Who are you?", lang);
      record(
        `free-text "Who are you?" ${lang}`,
        reply.endsWith(t("help.pointer", lang)) || reply.includes("/help"),
        reply,
      );
    } catch (error) {
      record(`free-text "Who are you?" ${lang}`, false, `threw: ${error.message}`);
    }
  }

  // --- Free-text chat routing (the 12:51 PM WIB bug) ---
  // Capability/news questions must be answered conversationally, never
  // with "could not find a Solana pool", and must end with the /help
  // pointer (or mention /help). A real token name still routes to the memo.
  const chatCases = [
    { text: "Apalagi yang bisa kamu lakukan", lang: "id" },
    { text: "Apa kamu bisa memberikan saya news terbaru?", lang: "id" },
    { text: "Who are you?", lang: "en" },
    { text: "What can you do?", lang: "en" },
  ];
  for (const c of chatCases) {
    try {
      const reply = await handleChatText(c.text, c.lang);
      const hasPointer =
        reply.endsWith(t("help.pointer", c.lang)) || reply.includes("/help");
      const clean =
        !reply.includes("could not find a Solana pool") &&
        !reply.includes("tidak menemukan pool Solana");
      record(
        `free-text "${c.text}" ${c.lang}`,
        clean && hasPointer,
        reply,
      );
    } catch (error) {
      record(`free-text "${c.text}" ${c.lang}`, false, `threw: ${error.message}`);
    }
  }
  try {
    const vidaChat = await handleChatText("VIDA", "en");
    const finalVidaChat = withSingleFooter(vidaChat);
    // The live search top hit for "VIDA" changes over time (VIDA vs
    // VIDACOIN): what matters is the routing, that the answer is a
    // memo for a real token, not a "could not find" reply. The raw
    // memo carries no footer; the final reply carries exactly one.
    record(
      'free-text "VIDA" routes to memo',
      vidaChat.includes("Contract: <code>") &&
        !vidaChat.includes("Powered by CoinGecko") &&
        !vidaChat.includes("could not find a Solana pool") &&
        (finalVidaChat.match(/Powered by CoinGecko/g) ?? []).length === 1,
      vidaChat.split("\n").slice(0, 2).join(" | "),
    );
  } catch (error) {
    record('free-text "VIDA" routes to memo', false, `threw: ${error.message}`);
  }

  // --- /language flows, live ---
  try {
    const noArg = await dispatchCommand("language", [], {
      lang: "en",
      chatId: TEST_CHAT_ID,
    });
    record(
      "/language no arg shows list, keeps en",
      noArg.startsWith("Here are the languages I speak.") &&
        noArg.includes("Japanese - 日本語 (ja)") &&
        noArg.includes("Spanish - Español (es)") &&
        getLanguage(TEST_CHAT_ID) === "en",
      noArg.split("\n")[0],
    );
    record(
      "/language no arg list is alphabetical",
      noArg.split("\n").slice(1).join("\n") === EXPECTED_LIST.join("\n"),
      noArg.split("\n").slice(1, 3).join(" | "),
    );
    const setId = await dispatchCommand("language", ["Indonesia"], {
      lang: "en",
      chatId: TEST_CHAT_ID,
    });
    record(
      "/language Indonesia",
      setId.includes("Bahasa Indonesia") && getLanguage(TEST_CHAT_ID) === "id",
      setId,
    );
    const helpId = helpMessages("id")[0];
    record(
      "/help after /language Indonesia",
      helpId.includes("Halo") && !helpId.includes("Hello"),
      helpId.split("\n").slice(0, 2).join(" | "),
    );
    const chatId = await handleChatText("Who are you?", "id");
    record(
      'free-text "Who are you?" after /language Indonesia',
      chatId.endsWith(t("help.pointer", "id")),
      chatId,
    );
    const setEn = await dispatchCommand("language", ["English"], {
      lang: "id",
      chatId: TEST_CHAT_ID,
    });
    record(
      "/language English",
      setEn.includes("Language set to English") && getLanguage(TEST_CHAT_ID) === "en",
      setEn,
    );
    const bad = await dispatchCommand("language", ["xyz"], {
      lang: "en",
      chatId: TEST_CHAT_ID,
    });
    record(
      "/language xyz list",
      bad.startsWith("Here are the languages I speak.") &&
        bad.includes("Spanish - Español (es)") &&
        bad.includes("Italian - Italiano (it)") &&
        getLanguage(TEST_CHAT_ID) === "en",
      bad.split("\n")[0],
    );
  } catch (error) {
    record("/language flows", false, `threw: ${error.message}`);
  } finally {
    // Remove the throwaway test chat from the store.
    try {
      const langFile = join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "logs",
        "chat-languages.json",
      );
      const data = JSON.parse(readFileSync(langFile, "utf8"));
      delete data[String(TEST_CHAT_ID)];
      writeFileSync(langFile, JSON.stringify(data, null, 2));
    } catch {
      // No file yet, or nothing to remove.
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} live tests passed.`,
  );
  if (failed.length > 0) {
    console.log("Failed:");
    for (const f of failed) console.log(`- ${f.label} :: ${f.detail}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`Live test harness failed: ${error.message}`);
  process.exit(1);
});
