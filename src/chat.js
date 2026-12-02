// Free-text chat for the Telegram bot (Blueprint 2, chat mode).
// No slash needed: the user writes in plain words and the bot answers
// from live CoinGecko data. Routing is by cheap checks, in this order:
// 1. a base58 Solana token address anywhere in the text -> the /check memo.
// 2. a rising/gainers question -> the top gainers list (cards, no verdict).
// 3. a single token name or symbol -> pool search, then the memo on the
//    top hit (the memo header names the token actually checked).
// 4. anything else -> Upstage answers in plain words from a system prompt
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
import { megafilterPools, searchPools } from "./coingecko.js";
import { buildCheckMemo } from "./memo.js";
import { chatReply } from "./upstage.js";
import { coinCard, joinCards } from "./cards.js";
import { escapeHtml } from "./telegram.js";
import { t, languageName } from "./i18n.js";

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
    "Powered by CoinGecko",
  ].join("\n");
}

async function searchTokenAnswer(query, lang = "en") {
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
  return buildCheckMemo(address, lang);
}

// Pointer appended to free-text chat answers (Upstage fallback only,
// never to memos, cards, or /help itself): it tells the user where the
// full command tutorial lives. Skipped when the reply already mentions
// /help. Renders in the chat's language.
export function withHelpPointer(reply, lang = "en") {
  const text = String(reply ?? "");
  if (text.includes("/help")) return text;
  return `${text}\n\n${t("help.pointer", lang)}`;
}

export async function handleChatText(text, lang = "en") {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return t("chat.empty", lang);
  }
  const route = routeChatText(trimmed);
  if (route === "address") {
    const address = trimmed
      .split(/\s+/)
      .find((word) => ADDRESS_RE.test(word));
    return buildCheckMemo(address, lang);
  }
  if (route === "gainers") return topGainersAnswer(lang);
  if (route === "token") return searchTokenAnswer(trimmed, lang);
  // Model text is plain prose: escape it, or one stray "<" breaks the
  // whole send under parse_mode HTML. The /help pointer is appended
  // before escaping.
  return escapeHtml(
    withHelpPointer(
      await chatReply({
        system: t("chat.system", lang, { language: languageName(lang) }),
        user: trimmed,
      }),
      lang,
    ),
  );
}
