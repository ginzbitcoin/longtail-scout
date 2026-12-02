// Free-text chat for the Telegram bot (Blueprint 2, chat mode).
// No slash needed: the user writes in plain words and the bot answers
// from live CoinGecko data. Routing is by cheap checks, in this order:
// 1. a base58 Solana token address anywhere in the text -> the /check memo.
// 2. a question about a slash command ("/<word>" plus question intent,
//    in any language) -> the command's explanation with usage and
//    example, straight from the COMMANDS table, never the model.
// 3. a rising/gainers question -> the top gainers list (cards, no verdict).
// 4. a newest-pools question ("terbaru", "newest", "latest" plus a
//    pool/list word, in any language) -> the /newpools list, full memos.
// 5. a single token name or symbol -> pool search, then the memo on the
//    top hit (the memo header names the token actually checked).
// 6. anything else -> the LLM answers in plain words from a system prompt
//    that states what the bot can and cannot do.
// The token-name route is deliberately narrow: a real token name is
// short (at most 2 words, at most 20 characters), has no question mark
// and no question word. A question about the bot ("Apalagi yang bisa
// kamu lakukan") is a conversation, never a token lookup, so it falls
// through to the model instead of getting a "could not find a pool"
// answer for a token that was never named.
// Data answers always come from a live CoinGecko call first; the model
// never invents figures. The bot never gives buy advice or price
// predictions.
import {
  megafilterPools,
  searchPools,
  getTokenInfo,
  getTokenMetadata,
  securityFlags,
} from "./coingecko.js";
import { fmtPrice } from "./format.js";
import { buildCheckMemo } from "./memo.js";
import { chatReply } from "./llm.js";
import { coinCard, joinCards } from "./cards.js";
import { escapeHtml, COINGECKO_FOOTER } from "./telegram.js";
import { t, languageName, getLastToken, commandText } from "./i18n.js";
import {
  getCommand,
  helpForCommand,
  dispatchCommand,
  COMMANDS,
} from "./commands.js";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// A base58 Solana address inside a free-text token: trailing
// punctuation (a "?" at the end of a question, a comma, a period) is
// stripped before testing, so "what is /check for <address>?" still
// routes to the address memo. Exported for tests.
export function findAddress(text) {
  const words = String(text ?? "").trim().split(/\s+/);
  for (const word of words) {
    const clean = word.replace(/[^1-9A-HJ-NP-Za-km-z]+$/g, "");
    if (ADDRESS_RE.test(clean)) return clean;
  }
  return null;
}
// Rising words in all 14 supported languages, token-based like the
// question words below: \b only works for ASCII word characters, so it
// fails on accented words, Cyrillic, Arabic, Devanagari, and Hangul.
// Chinese and Japanese have no spaces, so their rising words are
// matched as substrings instead.
const GAINER_WORDS = new Set([
  // English + Indonesian (the original regex words)
  "naik", "rising", "riser", "risers", "gainer", "gainers", "pump", "moon",
  "top", "trending", "best", "hot",
  // Spanish
  "subiendo", "sube", "suben", "alza",
  // French
  "hausse", "hausses", "montent", "monte",
  // German
  "steigend", "steigen", "steigt", "gestiegen",
  // Portuguese
  "subindo", "sobe", "sobem", "alta",
  // Russian
  "растущие", "растущий", "растут", "растет", "растёт",
  // Korean
  "상승", "오르는", "오른",
  // Arabic
  "ترتفع", "صاعدة", "صاعد",
  // Hindi
  "बढ़", "बढ़ते",
  // Turkish
  "yükselen", "yükseliyor", "yükselişte",
  // Italian
  "rialzo", "salita",
]);
const GAINER_SUBSTRINGS_CJK = ["上涨", "上升", "上昇"];

// Newest words in all 14 supported languages. "Newest" alone never
// routes anywhere: isNewPoolsRequest also needs a pool/list word, so
// "news terbaru" and "the latest news" stay chat, while "daftar pool
// terbaru" and "newest Solana pools" run /newpools. Turkish "son"
// is deliberately absent: Spanish "son" (they are) would misfire on
// "what are pools?".
const NEWEST_WORDS = new Set([
  // English
  "newest", "latest", "new",
  // Indonesian
  "terbaru", "baru",
  // Spanish
  "recientes", "reciente", "nuevos", "nuevo", "nueva", "nuevas",
  "último", "últimos", "última", "últimas",
  // French
  "récents", "récent", "récente", "récentes", "nouveaux", "nouveau",
  "nouvelle", "nouvelles", "derniers", "dernier", "dernière", "dernières",
  // German
  "neueste", "neuesten", "neuester", "neuestes", "neu",
  // Portuguese
  "recentes", "recente", "novos", "novo", "nova", "novas",
  "últimos", "último", "última", "últimas",
  // Russian
  "новые", "новый", "новая", "новое", "новых", "последние", "последний",
  "последняя", "свежие", "свежий",
  // Korean
  "최신", "새로운",
  // Arabic
  "الأحدث", "أحدث", "جديد", "جديدة", "جدد",
  // Hindi
  "नवीनतम", "नए", "नया", "नई",
  // Turkish
  "yeni",
  // Italian
  "recenti", "recente", "nuovi", "nuovo", "nuova", "nuove",
  "ultimi", "ultimo", "ultima", "ultime",
]);
const NEWEST_SUBSTRINGS_CJK = ["最新", "新しい"];

// Pool/list words in all 14 supported languages. Chinese and Japanese
// have no spaces, so their pool words are matched as substrings.
const POOL_WORDS = new Set([
  "pool", "pools", "daftar", "list", "lists", "liste", "listes", "lista",
  "listas", "пул", "пулы", "풀", "مجمع", "مجمعات", "पूल", "havuz",
  "havuzlar",
]);
const POOL_SUBSTRINGS_CJK = ["池", "プール"];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{1,30}$/;
// Question words in all 14 supported languages: any of these (or a
// question mark) means the text is a question or a request, not a token
// name. Token-based matching, not a \b regex: \b only works for ASCII
// word characters, so it fails on accented words (qué), Cyrillic,
// Arabic, Devanagari, and Hangul. Tokens are split on whitespace and
// punctuation; Chinese and Japanese have no spaces, so their question
// words are matched as substrings instead. Multi-word phrases
// ("est-ce", "por que") are matched as substrings of the whole text.
const QUESTION_WORDS = new Set([
  // English
  "what", "who", "whose", "whom", "how", "why", "when", "where", "which",
  "can", "could", "should", "would", "is", "are", "was", "were", "do",
  "does", "did", "tell", "show", "give", "help",
  // Indonesian
  "apa", "siapa", "bagaimana", "gimana", "kenapa", "mengapa", "kapan",
  "dimana", "yang", "bisa", "dapat", "boleh", "apalagi", "apakah", "tolong",
  "coba", "jelaskan", "beri", "berikan", "kasih", "mau", "minta",
  // Spanish
  "qué", "cuál", "cuáles", "cómo", "cuándo", "dónde", "dime", "explica",
  // French
  "quoi", "comment", "pourquoi", "quand", "où", "quel", "quelle", "quels",
  "quelles", "explique",
  // German
  "was", "wie", "warum", "wieso", "wann", "wo", "welcher", "welche",
  "welches", "wozu", "woher", "erklär", "erkläre", "sag", "zeig",
  // Portuguese
  "qual", "quais", "como", "quando", "onde", "porquê", "explique", "diga",
  "mostre",
  // Italian
  "cosa", "come", "perché", "quando", "dove", "quale", "quali", "dimmi",
  "spiega",
  // Turkish
  "ne", "nedir", "neden", "nasıl", "hangi", "nerede", "söyle", "anlat",
  "açıkla",
  // Russian
  "что", "почему", "зачем", "как", "когда", "где", "какой", "какая",
  "какое", "какие", "расскажи", "объясни", "покажи", "скажи",
  // Arabic
  "ماذا", "لماذا", "كيف", "متى", "أين", "ما", "هل", "اشرح", "قل", "أخبرني",
  // Hindi
  "क्या", "क्यों", "कैसे", "कब", "कहाँ", "कौन", "बताओ", "समझाओ",
  // Korean
  "뭐", "무엇", "왜", "어떻게", "언제", "어디", "어느", "알려줘", "설명해줘",
]);
const QUESTION_PHRASES = [
  "est-ce", "qu'est-ce", "dis-moi", "por que", "para que", "o que",
  "ne zaman", "cos'è", "c'est",
];
const QUESTION_SUBSTRINGS_CJK = [
  "什么", "为什么", "怎么", "如何", "哪", "吗", "何", "请问",
  "なに", "なぜ", "どう", "ですか", "教えて",
];

const TOKEN_SPLIT_RE =
  /[\s,.;:!?()\[\]{}"'«»“”„‚‘’\u2014\u2013\-/]+/;

export function hasQuestionIntent(text) {
  const lower = String(text ?? "").toLowerCase();
  if (lower.includes("?") || lower.includes("？")) return true;
  const tokens = lower.split(TOKEN_SPLIT_RE).filter(Boolean);
  if (tokens.some((tok) => QUESTION_WORDS.has(tok))) return true;
  if (QUESTION_PHRASES.some((p) => lower.includes(p))) return true;
  return QUESTION_SUBSTRINGS_CJK.some((s) => lower.includes(s));
}

function looksLikeTokenName(text) {
  const trimmed = text.trim();
  if (trimmed.length > 20) return false;
  if (trimmed.split(/\s+/).length > 2) return false;
  if (trimmed.includes("?")) return false;
  if (hasQuestionIntent(trimmed)) return false;
  return NAME_RE.test(trimmed);
}

// A slash-command mention: "/" at the start of a token, followed by a
// command-like word. The "/" must be preceded by the start of the text
// or whitespace, so "https://..." never matches. Returns the first
// mentioned command name, lowercased, or null. A bare "/check" never
// reaches here (bot.js handles slash messages); this is for free text
// that MENTIONS a command, like "what is /check for?".
const COMMAND_MENTION_RE = /(?:^|\s)\/([A-Za-z][A-Za-z0-9_]*)/;

export function findMentionedCommand(text) {
  const m = COMMAND_MENTION_RE.exec(String(text ?? ""));
  return m ? m[1].toLowerCase() : null;
}

// Shared matcher for the token-based word sets above: a word matches
// as a whole token, a CJK word as a substring of the whole text.
function hasListWord(text, words, substrings) {
  const lower = String(text ?? "").toLowerCase();
  const tokens = lower.split(TOKEN_SPLIT_RE).filter(Boolean);
  if (tokens.some((tok) => words.has(tok))) return true;
  return substrings.some((s) => lower.includes(s));
}

// Rising-pool intent: any rising word, in any language. Exported for
// tests.
export function isGainersRequest(text) {
  return hasListWord(text, GAINER_WORDS, GAINER_SUBSTRINGS_CJK);
}

// Newest-pool intent: a newest word AND a pool/list word, in any
// language. Either half alone is not enough. Exported for tests.
export function isNewPoolsRequest(text) {
  return (
    hasListWord(text, NEWEST_WORDS, NEWEST_SUBSTRINGS_CJK) &&
    hasListWord(text, POOL_WORDS, POOL_SUBSTRINGS_CJK)
  );
}

// Routing decision, exported for tests: "address" | "command" |
// "gainers" | "newpools" | "token" | "chat". No network calls here.
// Order matters: a message with both a rising word and a newest word
// ("pool terbaru yang paling naik") runs the gainers list; a newest
// word without a rising word runs /newpools.
export function routeChatText(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "chat";
  if (findAddress(trimmed)) {
    return "address";
  }
  if (findMentionedCommand(trimmed) && hasQuestionIntent(trimmed)) {
    return "command";
  }
  if (isGainersRequest(trimmed)) return "gainers";
  if (isNewPoolsRequest(trimmed)) return "newpools";
  if (looksLikeTokenName(trimmed)) return "token";
  return "chat";
}

// A newborn pool can print an absurd 24h change (millions of percent)
// when its first trade was a dust trade. The gainers list keeps only
// pools with real volume, real trades, and a 24h change no larger than
// 100,000 percent. The cap is generous for a real memecoin day and
// drops the first-trade artifacts.
const GAINERS_CHANGE_MAX_PCT = 100000;
const GAINERS_MIN_TXNS_24H = 10;

function baseTokenAddress(pool) {
  const rel = pool?.relationships?.base_token?.data?.id ?? "";
  if (typeof rel === "string" && rel.startsWith("solana_")) {
    return rel.slice("solana_".length);
  }
  return pool?.attributes?.base_token_address ?? null;
}

function poolTxns24h(pool) {
  const txns = pool?.attributes?.transactions?.h24;
  if (!txns) return null;
  return Number(txns.buys ?? 0) + Number(txns.sells ?? 0);
}

function poolToItem(pool) {
  const attributes = pool?.attributes ?? {};
  const reserve = Number(attributes.reserve_in_usd ?? NaN);
  return {
    poolAddress: attributes.address ?? null,
    tokenAddress: baseTokenAddress(pool),
    name: attributes.name ?? "unknown",
    reserveUsd: Number.isFinite(reserve) ? reserve : null,
    priceUsd: attributes.base_token_price_usd ?? null,
    priceChange24hPct: attributes.price_change_percentage?.h24 ?? null,
    marketCapUsd: attributes.market_cap_usd ?? null,
    fdvUsd: attributes.fdv_usd ?? null,
  };
}

export async function topGainersAnswer(lang = "en") {
  const payload = await megafilterPools({
    sort: "h24_price_change_percentage_desc",
    poolCreatedHourMax: 24,
    reserveInUsdMin: 10000,
    reserveInUsdMax: 10000000,
    h24VolumeUsdMin: 10000,
  });
  const pools = (payload?.data ?? []).slice(0, 20);
  const sane = pools
    .filter((pool) => {
      const change = Number(
        pool?.attributes?.price_change_percentage?.h24,
      );
      const txns = poolTxns24h(pool);
      return (
        Number.isFinite(change) &&
        Math.abs(change) <= GAINERS_CHANGE_MAX_PCT &&
        (txns ?? 0) >= GAINERS_MIN_TXNS_24H
      );
    })
    .slice(0, 5);
  if (sane.length === 0) {
    return t("gainers.none", lang);
  }
  const cards = sane.map((pool) => coinCard(poolToItem(pool), lang));
  return [
    t("gainers.header", lang),
    "",
    ...joinCards(cards),
    "",
    COINGECKO_FOOTER,
  ].join("\n");
}

async function searchTokenAnswer(query, lang = "en", chatId = null) {
  const payload = await searchPools(query);
  const pools = payload?.data ?? [];
  if (pools.length === 0) {
    // A genuine token-name lookup that found nothing: friendly, with
    // the /search alternative, and the /help pointer at the end.
    return withHelpPointer(
      t("search.none", lang, { query: escapeHtml(query) }),
      lang,
    );
  }
  const address = baseTokenAddress(pools[0]);
  if (!address) {
    return withHelpPointer(
      t("search.noAddress", lang, { query: escapeHtml(query) }),
      lang,
    );
  }
  return buildCheckMemo(address, lang, { chatId });
}

// Relevance gate for the last-token context: the stored token is only
// mentioned when the user's message is actually about it. A general
// question ("the purpose?", "what can you do?") gets the plain base
// prompt, so the model never volunteers an unrelated token. The gate
// opens on a direct mention (symbol as a word, name, or address) or on
// a pronoun ("it", "this token") together with a topic word (price,
// safety, holders, market, trade). Topic words cover all 14 chat
// languages; CJK words match as substrings because those languages
// have no spaces. A single-word name matches as a word, not a
// substring, so "VIDA" never trips on "DAVIDA" or "VIDA2" (a
// standalone Spanish "vida" still reads as the symbol; that
// ambiguity is inherent to the word itself).
const TOKEN_PRONOUNS = new Set([
  "it", "its", "this", "that",
  "ini", "itu",
  "este", "esta", "esto", "ese", "esa",
  "cette", "cet",
  "dies", "dieser", "diese", "dieses",
  "isto", "isso",
  "questo", "questa",
  "bu", "şu",
  "это", "этот", "эта",
  "هذا", "هذه", "ذلك",
  "यह", "ये", "वह",
  "이것", "그것", "저것",
  "これ", "それ", "あれ",
  "这个", "那个",
]);
const TOKEN_TOPIC_WORDS = new Set([
  // Price
  "price", "harga", "precio", "prix", "preis", "preço", "prezzo",
  "fiyat", "цена", "стоимость", "سعر", "कीमत", "worth", "value",
  "nilai", "valor", "valeur", "wert", "değer",
  // Safety
  "safe", "safety", "aman", "seguro", "sûr", "sûre", "sicher",
  "sicuro", "güvenli", "безопасно", "безопасный", "آمن", "सुरक्षित",
  "risk", "risiko", "riesgo", "risque", "honeypot", "mint", "freeze",
  "scam", "rug", "legit", "trustworthy",
  // Holders
  "holder", "holders", "pemegang", "détenteur", "inhaber", "detentor",
  "titolare", "sahip", "держатель", "حامل", "धारक", "distribution",
  "distribusi",
  // Market and trade
  "market", "cap", "volume", "chart", "trade", "trading", "buy",
  "sell", "beli", "jual", "comprar", "vender", "acheter", "vendre",
  "kaufen", "verkaufen", "comprare", "vendere", "almak", "satmak",
  "купить", "продать",
  // The token itself
  "token", "coin", "koin",
]);
const TOKEN_TOPIC_SUBSTRINGS_CJK = [
  "价格", "价值", "安全", "持有", "买入", "卖出", "交易", "市场",
  "価格", "保有", "取引", "チャート",
  "가격", "안전", "거래", "매수", "매도", "홀더",
];

// Exported for tests: is this message about the stored last token?
export function isAboutLastToken(text, last) {
  if (!last || typeof last.address !== "string") return false;
  const lower = String(text ?? "").toLowerCase();
  const tokens = lower.split(TOKEN_SPLIT_RE).filter(Boolean);
  const tokenSet = new Set(tokens);
  // Direct mention: symbol as a word, name as a word (single-word
  // name) or phrase (multi-word name), or the address itself.
  const symbol = String(last.symbol ?? "").toLowerCase();
  if (symbol && symbol.length >= 2 && tokenSet.has(symbol)) return true;
  const name = String(last.name ?? "").toLowerCase();
  if (name && name.length >= 3) {
    if (name.includes(" ")) {
      if (lower.includes(name)) return true;
    } else if (tokenSet.has(name)) {
      return true;
    }
  }
  if (lower.includes(last.address.toLowerCase())) return true;
  // Pronoun plus a topic word: "is it safe?", "what is its price?".
  const hasPronoun =
    tokens.some((tok) => TOKEN_PRONOUNS.has(tok)) ||
    lower.includes("this token") ||
    lower.includes("that token") ||
    lower.includes("this coin") ||
    lower.includes("that coin");
  if (!hasPronoun) return false;
  if (tokens.some((tok) => TOKEN_TOPIC_WORDS.has(tok))) return true;
  return TOKEN_TOPIC_SUBSTRINGS_CJK.some((s) => lower.includes(s));
}

// System prompt for free chat, with the last-token context only when
// the relevance gate says the message is about that token: a follow-up
// question ("is it safe?") is about THAT token, so the prompt names
// the token and its contract, plus live figures fetched just now, so
// the model answers about the right token and never invents another
// one or its figures. A general question ("the purpose?") gets the
// plain template with no token in it, so the model never volunteers
// an unrelated token. Without a last token, the prompt is the plain
// template. A failed figures fetch still leaves the name and address,
// with an instruction to say a figure is missing instead of inventing
// one. The live figures are only fetched when the gate opens, so a
// general question costs no CoinGecko call either.
function usdFigure(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function pctFigure(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return `${Math.round(n * 10) / 10}%`;
}

function priceFigure(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return fmtPrice(n);
}

function authorityFigure(live) {
  if (live === true) return "on";
  if (live === false) return "off";
  return null;
}

export async function chatSystemPrompt(lang = "en", chatId = null, text = "") {
  const base = t("chat.system", lang, { language: languageName(lang) });
  const last =
    chatId !== undefined && chatId !== null ? getLastToken(chatId) : null;
  if (!last || !isAboutLastToken(text, last)) return base;
  const figures = [];
  try {
    const [info, meta] = await Promise.all([
      getTokenInfo(last.address).catch(() => null),
      getTokenMetadata(last.address).catch(() => null),
    ]);
    const attr = info?.data?.attributes ?? {};
    const flags = securityFlags(meta);
    const price = priceFigure(attr.price_usd ?? attr.base_token_price_usd);
    if (price) figures.push(`price ${price}`);
    const mc = usdFigure(attr.market_cap_usd);
    if (mc) figures.push(`market cap ${mc}`);
    const vol = usdFigure(attr.volume_usd?.h24);
    if (vol) figures.push(`24h volume ${vol}`);
    const change = pctFigure(attr.price_change_percentage?.h24);
    if (change) figures.push(`24h change ${change}`);
    const top10 = pctFigure(flags.distributionTop10);
    if (top10) figures.push(`top-10 holders ${top10}`);
    const mint = authorityFigure(flags.mintAuthorityLive);
    if (mint) figures.push(`mint authority ${mint}`);
    const freeze = authorityFigure(flags.freezeAuthorityLive);
    if (freeze) figures.push(`freeze authority ${freeze}`);
    if (flags.isHoneypot === true) figures.push("honeypot yes");
    else if (flags.isHoneypot === false) figures.push("honeypot no");
    else figures.push("honeypot unknown");
    const gt = Number(flags.gtScore);
    if (Number.isFinite(gt)) figures.push(`GT score ${Math.round(gt * 10) / 10}`);
  } catch {
    // Figures stay empty; the name and address below still apply.
  }
  const about = `The user is currently looking at ${last.name} (${last.symbol}), a Solana token, contract address ${last.address}. If the question is about "it", "this token", safety, holders, or price, answer about THIS token.`;
  if (figures.length === 0) {
    return `${base}\n\n${about} You do not have its current figures in this prompt; if the question needs a figure, say so instead of inventing one.`;
  }
  return `${base}\n\n${about} Current CoinGecko data, live: ${figures.join(", ")}. Use only these figures; if a figure is missing here, say you do not have it.`;
}

// Pointer appended to free-text chat answers (LLM fallback only,
// never to memos, cards, or /help itself): it tells the user where the
// full command tutorial lives. Skipped when the reply already mentions
// /help. Renders in the chat's language.
export function withHelpPointer(reply, lang = "en") {
  const text = String(reply ?? "");
  if (text.includes("/help")) return text;
  return `${text}\n\n${t("help.pointer", lang)}`;
}

// Closest real commands for a command name the bot does not have.
// Keywords come from the unknown name plus the question text (words of
// 4 letters or more, minus question words and filler). Each command
// scores one point per keyword that appears in its name, short
// description, or group, or whose name appears inside the keyword.
// Top 3 by score, table order breaking ties. No keyword match at all:
// the three core commands (check, coins, gainers). Exported for tests.
const CORE_COMMANDS = ["check", "coins", "gainers"];
const SUGGEST_STOPWORDS = new Set([
  "command", "slash", "perintah", "fungsi", "guna", "kegunaan", "untuk",
  "yang", "dari", "dalam", "adalah", "saya", "kamu", "want", "need",
  "know", "like", "just", "mean", "means", "work", "works", "used",
  "using", "about", "please", "your", "does", "with", "from", "this",
  "that",
]);

export function suggestCommands(name, text) {
  const keywords = new Set([String(name ?? "").toLowerCase()]);
  const tokens = String(text ?? "")
    .toLowerCase()
    .split(TOKEN_SPLIT_RE)
    .filter(Boolean);
  for (const tok of tokens) {
    if (tok.length < 4) continue;
    if (QUESTION_WORDS.has(tok)) continue;
    if (SUGGEST_STOPWORDS.has(tok)) continue;
    keywords.add(tok);
  }
  const scored = COMMANDS.map((cmd, index) => {
    const hay = `${cmd.name} ${cmd.short} ${cmd.group}`.toLowerCase();
    let score = 0;
    for (const kw of keywords) {
      if (hay.includes(kw) || kw.includes(cmd.name)) score += 1;
    }
    return { cmd, score, index };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .map((s) => s.cmd);
  if (scored.length > 0) return scored;
  return CORE_COMMANDS.map((n) => getCommand(n)).filter(Boolean);
}

function unknownCommandAnswer(name, text, lang) {
  const lines = [
    t("unknown.command", lang, { cmd: name }),
    "",
    t("command.unknown.suggest", lang),
  ];
  for (const cmd of suggestCommands(name, text)) {
    const text = commandText(cmd, lang);
    lines.push(
      `/${cmd.name} - ${escapeHtml(text.short)} ${t("label.example", lang)} ${escapeHtml(cmd.example)}`,
    );
  }
  return lines.join("\n");
}

// Answer to a question about a slash command, in the chat's language:
// an existing command gets its full detail from the table
// (explanation, usage, example); an unknown one gets the "I don't know"
// line plus the closest real commands with examples.
export function commandQuestionAnswer(name, text, lang = "en") {
  if (getCommand(name)) return helpForCommand(name, lang);
  return unknownCommandAnswer(name, text, lang);
}

export async function handleChatText(text, lang = "en", chatId = null) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return t("chat.empty", lang);
  }
  const route = routeChatText(trimmed);
  if (route === "address") {
    return buildCheckMemo(findAddress(trimmed), lang, { chatId });
  }
  if (route === "command") {
    return commandQuestionAnswer(findMentionedCommand(trimmed), trimmed, lang);
  }
  if (route === "gainers") return topGainersAnswer(lang);
  // The /newpools handler returns packed message parts (an array),
  // exactly like the slash command: bot.js sends each part in order.
  if (route === "newpools") return dispatchCommand("newpools", [], { lang });
  if (route === "token") return searchTokenAnswer(trimmed, lang, chatId);
  // Model text is plain prose: escape it, or one stray "<" breaks the
  // whole send under parse_mode HTML. The /help pointer is appended
  // before escaping.
  return escapeHtml(
    withHelpPointer(
      await chatReply({
        system: await chatSystemPrompt(lang, chatId, trimmed),
        user: trimmed,
      }),
      lang,
    ),
  );
}
