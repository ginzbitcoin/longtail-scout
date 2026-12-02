// Free-text chat for the Telegram bot (Blueprint 2, chat mode).
// No slash needed: the user writes in plain words and the bot answers
// from live CoinGecko data. Routing is by cheap checks, in this order:
// 1. a base58 Solana token address anywhere in the text -> the /check memo.
// 2. a rising/gainers question -> the top gainers list (cards, no verdict).
// 3. a single token name or symbol -> pool search, then the memo on the
//    top hit (the memo header names the token actually checked).
// 4. anything else -> Upstage answers in plain words from a system prompt
//    that states what the bot can and cannot do.
// Data answers always come from a live CoinGecko call first; the model
// never invents figures. The bot never gives buy advice or price
// predictions.
import { megafilterPools, searchPools } from "./coingecko.js";
import { buildCheckMemo } from "./memo.js";
import { chatReply } from "./upstage.js";
import { coinCard, joinCards } from "./cards.js";
import { escapeHtml } from "./telegram.js";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const GAINERS_RE =
  /\b(naik|rising|riser|risers|gainer|gainers|pump|moon|top|trending|best|hot)\b/i;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{1,30}$/;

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

async function topGainersAnswer() {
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
    return "No rising Solana pool passed the sanity check right now (real volume, real trades, sane 24h change). Try again later, or ask me to check one token.";
  }
  const cards = sane.map((pool) => coinCard(poolToItem(pool)));
  return [
    "Top rising Solana pools, last 24 hours:",
    "",
    ...joinCards(cards),
    "",
    "Powered by CoinGecko",
  ].join("\n");
}

async function searchTokenAnswer(query) {
  const payload = await searchPools(query);
  const pools = payload?.data ?? [];
  if (pools.length === 0) {
    return `I could not find a Solana pool for "${escapeHtml(query)}". Check the spelling, or paste the token address.`;
  }
  const address = baseTokenAddress(pools[0]);
  if (!address) {
    return `I found a pool for "${escapeHtml(query)}" but could not read its token address. Paste the token address instead.`;
  }
  return buildCheckMemo(address);
}

const CHAT_SYSTEM = [
  "You are Long Tail Scout, a Telegram bot that screens new Solana pools with CoinGecko data.",
  "Answer in English, plain language, short.",
  "You can: check one Solana token (the user pastes its address or its name), list the top rising Solana pools of the last 24 hours, and explain what this bot does.",
  "You cannot trade, predict prices, or give buy advice: say so plainly when asked.",
  "Never invent a number, a token, or a fact. When the user asks for data, say which token or list they should ask for instead of guessing.",
].join(" ");

export async function handleChatText(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return "Send me a token address, a token name, or ask me for the rising tokens.";
  }
  const address = trimmed
    .split(/\s+/)
    .find((word) => ADDRESS_RE.test(word));
  if (address) return buildCheckMemo(address);
  if (GAINERS_RE.test(trimmed)) return topGainersAnswer();
  if (NAME_RE.test(trimmed)) return searchTokenAnswer(trimmed);
  // Model text is plain prose: escape it, or one stray "<" breaks the
  // whole send under parse_mode HTML.
  return escapeHtml(await chatReply({ system: CHAT_SYSTEM, user: trimmed }));
}
