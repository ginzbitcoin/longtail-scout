// Free-text chat for the Telegram bot (Blueprint 2, chat mode).
// No slash needed: the user writes in plain words and the bot answers
// from live CoinGecko data. Routing is by cheap checks, in this order:
// 1. a base58 Solana token address anywhere in the text -> the /check memo.
// 2. a rising/gainers question -> the top gainers list (cards, no verdict).
// 3. a single token name or symbol -> pool search, then the memo on the
//    top hit (the memo header names the token actually checked).
// 4. anything else -> the LLM answers in plain words from a system prompt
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
import { t, languageName, getLastToken } from "./i18n.js";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const GAINERS_RE =
  /\b(naik|rising|riser|risers|gainer|gainers|pump|moon|top|trending|best|hot)\b/i;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{1,30}$/;
// Question words, English and Indonesian: any of these means the text
// is a question or a request, not a token name.
const QUESTION_WORD_RE =
  /\b(what|who|whose|whom|how|why|when|where|which|can|could|should|would|is|are|was|were|do|does|did|tell|show|give|help|apa|siapa|bagaimana|gimana|kenapa|mengapa|kapan|dimana|yang|bisa|dapat|boleh|apalagi|apakah|tolong|coba|jelaskan|beri|berikan|kasih|mau|minta)\b/i;

function looksLikeTokenName(text) {
  const trimmed = text.trim();
  if (trimmed.length > 20) return false;
  if (trimmed.split(/\s+/).length > 2) return false;
  if (trimmed.includes("?")) return false;
  if (QUESTION_WORD_RE.test(trimmed)) return false;
  return NAME_RE.test(trimmed);
}

// Routing decision, exported for tests: "address" | "gainers" |
// "token" | "chat". No network calls here.
export function routeChatText(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "chat";
  if (trimmed.split(/\s+/).some((word) => ADDRESS_RE.test(word))) {
    return "address";
  }
  if (GAINERS_RE.test(trimmed)) return "gainers";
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

// System prompt for free chat, with the last-token context when the
// user has just seen a memo for a token: a follow-up question ("is it
// safe?") is about THAT token. The prompt names the token and its
// contract, plus live figures fetched just now, so the model answers
// about the right token and never invents another one or its figures.
// Without a last token, the prompt is the plain template. A failed
// figures fetch still leaves the name and address, with an instruction
// to say a figure is missing instead of inventing one.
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

export async function chatSystemPrompt(lang = "en", chatId = null) {
  const base = t("chat.system", lang, { language: languageName(lang) });
  const last =
    chatId !== undefined && chatId !== null ? getLastToken(chatId) : null;
  if (!last) return base;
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

export async function handleChatText(text, lang = "en", chatId = null) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return t("chat.empty", lang);
  }
  const route = routeChatText(trimmed);
  if (route === "address") {
    const address = trimmed
      .split(/\s+/)
      .find((word) => ADDRESS_RE.test(word));
    return buildCheckMemo(address, lang, { chatId });
  }
  if (route === "gainers") return topGainersAnswer(lang);
  if (route === "token") return searchTokenAnswer(trimmed, lang, chatId);
  // Model text is plain prose: escape it, or one stray "<" breaks the
  // whole send under parse_mode HTML. The /help pointer is appended
  // before escaping.
  return escapeHtml(
    withHelpPointer(
      await chatReply({
        system: await chatSystemPrompt(lang, chatId),
        user: trimmed,
      }),
      lang,
    ),
  );
}
