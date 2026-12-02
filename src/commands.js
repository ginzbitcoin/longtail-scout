// Slash commands for the Telegram bot: one command per CoinGecko
// endpoint (verified live 2 Dec 2026, Analyst key). COMMANDS is the
// single source of truth: the dispatcher, /help, and setMyCommands all
// read from this one table, so a command can never exist in the menu
// without a handler, and /help can never describe a command that does
// not exist. All bot text renders in the chat's language (ctx.lang,
// "en" default): every static string goes through t() in src/i18n.js,
// data values never change. Replies are short (top 5-10 items),
// dynamic values are escaped, and a missing or invalid argument
// answers with that command's usage, never a bare error. Handlers take
// (args, cmd, ctx); ctx is { lang, chatId }.
import {
  getSimplePrice,
  getSimpleTokenPrice,
  getSupportedVsCurrencies,
  getCoinsMarkets,
  getCoin,
  getCoinTickers,
  getCoinHistory,
  getCoinMarketChart,
  getCoinMarketChartRange,
  getCoinOhlc,
  getCoinByContract,
  getCoinContractMarketChart,
  searchAll,
  getTrending,
  getCoinCategories,
  getCoinCategoriesList,
  getAssetPlatforms,
  getGlobal,
  getGlobalDefi,
  getExchanges,
  getExchangesList,
  getExchange,
  getExchangeTickers,
  getDerivativeExchanges,
  getDerivatives,
  getNftsList,
  getNft,
  getOnchainNetworks,
  getOnchainTokenPriceMulti,
  getOnchainToken,
  getPoolInfo,
  getPoolOhlcv,
  getPoolTrades,
  getTokenTrades,
  getOnchainNewPools,
  getOnchainTrendingPools,
  getOnchainCategories,
  getTokenTopTraders,
  getWalletBalances,
  getWalletPnl,
  getWalletTrades,
  getWalletTransfers,
  getTokenMetadata,
  getTokenHolders,
  top10Share,
  securityFlags,
  searchPools,
  megafilterPools,
  topGainersPools,
} from "./coingecko.js";
import { fmtUsd, fmtPrice, fmtPct, fmtScore } from "./format.js";
import { escapeHtml, COINGECKO_FOOTER } from "./telegram.js";
import { coinCard } from "./cards.js";
import { buildCheckMemo } from "./memo.js";
import { topGainersAnswer } from "./chat.js";
import {
  t,
  groupName,
  commandText,
  normalizeLanguage,
  setLanguage,
  setAwaitingLanguage,
  clearAwaitingLanguage,
  setPendingCommand,
  setLastToken,
  languageList,
} from "./i18n.js";

const FOOTER = COINGECKO_FOOTER;
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const COIN_ID_RE = /^[a-z0-9][a-z0-9-]*$/i;
const NETWORK_RE = /^[a-z0-9][a-z0-9-]*$/i;
const DATE_DMY_RE = /^(\d{2})-(\d{2})-(\d{4})$/;
const DATE_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// $1.19T, $456B, $78.9M, $12.3K, $123: readable market caps and volumes.
// A missing value renders as "no data", never $0: Number(null) is 0,
// so null must be rejected before converting.
function fmtCompact(value, lang = "en") {
  if (value === null || value === undefined) return t("label.noData", lang);
  const n = Number(value);
  if (!Number.isFinite(n)) return t("label.noData", lang);
  const abs = Math.abs(n);
  if (abs >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toLocaleString("en-US")}`;
}

function fmtSignedPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "no data";
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}

function shortAddr(value) {
  const s = String(value ?? "");
  if (s.length <= 12) return s;
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function fmtDate(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "no data";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function ago(tsMs) {
  const s = Math.floor((Date.now() - tsMs) / 1000);
  if (!Number.isFinite(s) || s < 0) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function langOf(ctx) {
  return ctx?.lang ?? "en";
}

// "Cara pakai: ..." + "Contoh: ..." for one table entry, in the
// chat's language. The command syntax itself never translates.
export function usageText(cmd, lang) {
  return [
    `${t("label.usage", lang)} ${escapeHtml(cmd.usage)}`,
    `${t("label.example", lang)} ${escapeHtml(cmd.example)}`,
  ].join("\n");
}

// Usage plus a pending-command flag, so the next plain message can
// supply the missing argument instead of the user retyping the
// command. Skipped for follow-up dispatches (ctx.followUp): a second
// usage reply must not re-arm the flag, or the user could never escape
// it by typing something else. /check, /language, /tokeninfo, and
// /ontoken never use this helper: their follow-ups are already handled
// by routing (a bare address or name goes to a memo) or by their own
// pending flag.
function usageWithPending(cmd, ctx, lang) {
  if (
    !ctx?.followUp &&
    ctx?.chatId !== undefined &&
    ctx?.chatId !== null
  ) {
    setPendingCommand(ctx.chatId, cmd.name);
  }
  return usageText(cmd, lang);
}

function withFooter(lines) {
  return [...lines, "", FOOTER].join("\n");
}

function parseDays(value, fallback = 7) {
  if (value === undefined) return fallback;
  if (String(value).toLowerCase() === "max") return "max";
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 365) return null;
  return n;
}

function parseDateYmd(value) {
  const m = DATE_YMD_RE.exec(value ?? "");
  if (!m) return null;
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

// First/last/high/low/change summary for [[timestamp, price], ...].
function chartSummary(prices) {
  if (!Array.isArray(prices) || prices.length === 0) return null;
  let high = -Infinity;
  let low = Infinity;
  for (const [, price] of prices) {
    const p = Number(price);
    if (!Number.isFinite(p)) continue;
    if (p > high) high = p;
    if (p < low) low = p;
  }
  const first = Number(prices[0]?.[1]);
  const last = Number(prices[prices.length - 1]?.[1]);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
  return {
    first,
    last,
    high: high === -Infinity ? null : high,
    low: low === Infinity ? null : low,
    changePct: first === 0 ? null : ((last - first) / first) * 100,
    from: prices[0][0],
    to: prices[prices.length - 1][0],
  };
}

function chartSummaryLines(title, summary, lang) {
  if (!summary) return [title, t("label.noData", lang)];
  return [
    title,
    `💰 ${t("label.now", lang)}: ${fmtPrice(summary.last, lang)}`,
    `📈 ${t("label.change", lang)}: ${fmtSignedPct(summary.changePct)}`,
    `🔼 ${t("label.high", lang)}: ${fmtPrice(summary.high, lang)}`,
    `🔽 ${t("label.low", lang)}: ${fmtPrice(summary.low, lang)}`,
    `🕐 ${t("label.from", lang)} ${fmtDate(summary.from)} ${t("label.to", lang)} ${fmtDate(summary.to)}`,
  ];
}

// A megafilter/new-pools/trending pool payload turned into a card item.
// Mirrors the converter in src/chat.js.
function poolToItem(pool) {
  const attributes = pool?.attributes ?? {};
  const rel = pool?.relationships?.base_token?.data?.id ?? "";
  const tokenAddress =
    typeof rel === "string" && rel.startsWith("solana_")
      ? rel.slice("solana_".length)
      : (attributes.base_token_address ?? null);
  const reserve = Number(attributes.reserve_in_usd ?? NaN);
  return {
    poolAddress: attributes.address ?? null,
    tokenAddress,
    name: attributes.name ?? "unknown",
    reserveUsd: Number.isFinite(reserve) ? reserve : null,
    priceUsd: attributes.base_token_price_usd ?? null,
    priceChange24hPct: attributes.price_change_percentage?.h24 ?? null,
    marketCapUsd: attributes.market_cap_usd ?? null,
    fdvUsd: attributes.fdv_usd ?? null,
  };
}

// /trendingpools, /megafilter and /searchpools render every pool as a
// full due-diligence memo, the same template as /newpools and /check
// (contract, price, market cap, 24h volume, top-10 holders, mint and
// freeze authority, honeypot flag, GT score, and a 3-sentence verdict),
// not a short card. Same filter, order and top-5 count as before;
// only the per-pool rendering changes. One buildCheckMemo per pool,
// run concurrently so the reply takes one memo's time, not five. A pool
// whose memo cannot be built falls back to its short card, so it still
// shows up. No chatId is passed: a list must not overwrite the
// last-token follow-up context. Returns the packed messages (header +
// memos, each under the limit), which bot.js sends one by one.
async function poolsToMemos(pools, header, emptyText, lang) {
  const list = (pools ?? []).slice(0, 5);
  if (list.length === 0) return [emptyText, "", FOOTER].join("\n");
  const memos = await Promise.all(
    list.map(async (pool) => {
      const item = poolToItem(pool);
      if (!item.tokenAddress) return coinCard(item, lang);
      try {
        return await buildCheckMemo(item.tokenAddress, lang);
      } catch {
        return coinCard(item, lang);
      }
    }),
  );
  return packMessages([header, ...memos]);
}

function periodText(days, lang) {
  if (days === "max") return t("label.allTime", lang);
  if (days === 1) return `1 ${t("label.day", lang)}`;
  return `${days} ${t("label.days", lang)}`;
}

// --- Simple prices ---

async function cmdPrice(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  const vs = (args[1] ?? "usd").toLowerCase();
  if (!COIN_ID_RE.test(id) || !COIN_ID_RE.test(vs)) return usageWithPending(cmd, ctx, lang);
  const data = await getSimplePrice([id], { vsCurrencies: vs });
  const entry = data?.[id];
  if (!entry || entry[vs] === undefined) {
    return t("price.notFound", lang, { id });
  }
  const lines = [
    `💰 ${escapeHtml(id)}: ${fmtPrice(entry[vs], lang)} ${escapeHtml(vs.toUpperCase())}`,
    `📈 ${t("label.change24h", lang)}: ${fmtSignedPct(entry[`${vs}_24h_change`])}`,
  ];
  if (entry[`${vs}_market_cap`] !== undefined) {
    lines.push(`💎 ${t("label.marketCap", lang)}: ${fmtCompact(entry[`${vs}_market_cap`], lang)}`);
  }
  return withFooter(lines);
}

async function cmdTokenPrice(args, cmd, ctx) {
  const lang = langOf(ctx);
  const platform = (args[0] ?? "").toLowerCase();
  const address = args[1] ?? "";
  if (!COIN_ID_RE.test(platform) || !ADDRESS_RE.test(address)) {
    return usageWithPending(cmd, ctx, lang);
  }
  const data = await getSimpleTokenPrice(platform, [address]);
  const entry = data?.[address.toLowerCase()] ?? data?.[address];
  if (!entry || entry.usd === undefined) {
    return t("tokenprice.notFound", lang, { platform });
  }
  return withFooter([
    `💰 ${escapeHtml(shortAddr(address))}: ${fmtPrice(entry.usd, lang)} USD`,
    `📈 ${t("label.change24h", lang)}: ${fmtSignedPct(entry.usd_24h_change)}`,
  ]);
}

async function cmdCurrencies(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getSupportedVsCurrencies();
  if (!Array.isArray(list) || list.length === 0) {
    return t("currencies.none", lang);
  }
  return withFooter([
    t("currencies.header", lang, { n: list.length }),
    list.map((c) => escapeHtml(String(c))).join(", "),
  ]);
}

// --- Coins & markets ---

async function cmdCoins(args, cmd, ctx) {
  const lang = langOf(ctx);
  const coins = await getCoinsMarkets({ perPage: 10 });
  if (!Array.isArray(coins) || coins.length === 0) {
    return t("coins.none", lang);
  }
  const lines = [t("coins.header", lang)];
  for (const [i, coin] of coins.entries()) {
    lines.push(
      `${i + 1}. ${escapeHtml(coin.name)} (${escapeHtml(String(coin.symbol ?? "").toUpperCase())}) - ${fmtPrice(coin.current_price, lang)} · ${t("label.change24h", lang)} ${fmtSignedPct(coin.price_change_percentage_24h)} · ${t("label.mc", lang)} ${fmtCompact(coin.market_cap, lang)}`,
    );
  }
  return withFooter(lines);
}

async function cmdCoin(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  if (!COIN_ID_RE.test(id)) return usageWithPending(cmd, ctx, lang);
  const coin = await getCoin(id);
  if (!coin?.id) {
    return t("price.notFound", lang, { id });
  }
  const market = coin.market_data ?? {};
  const lines = [
    `🔍 ${escapeHtml(coin.name)} (${escapeHtml(String(coin.symbol ?? "").toUpperCase())})`,
    `💰 ${t("label.price", lang)}: ${fmtPrice(market.current_price?.usd, lang)}`,
    `📈 ${t("label.change24h", lang)}: ${fmtSignedPct(market.price_change_percentage_24h)}`,
    `💎 ${t("label.marketCap", lang)}: ${fmtCompact(market.market_cap?.usd, lang)} (${t("label.rank", lang)} #${market.market_cap_rank ?? t("label.noData", lang)})`,
    `💎 ${t("label.fdv", lang)}: ${fmtCompact(market.fully_diluted_valuation?.usd, lang)}`,
    `📊 ${t("label.volume24h", lang)}: ${fmtCompact(market.total_volume?.usd, lang)}`,
    `🔼 ${t("label.ath", lang)}: ${fmtPrice(market.ath?.usd, lang)} ${t("label.on", lang)} ${escapeHtml(String(market.ath_date?.usd ?? t("label.noData", lang)).slice(0, 10))}`,
  ];
  return withFooter(lines);
}

async function cmdTickers(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  if (!COIN_ID_RE.test(id)) return usageWithPending(cmd, ctx, lang);
  const payload = await getCoinTickers(id, { perPage: 5 });
  const tickers = payload?.tickers ?? [];
  if (tickers.length === 0) {
    return t("tickers.none", lang, { id });
  }
  const lines = [t("tickers.header", lang, { name: payload.name ?? id })];
  // The tickers endpoint returns 100 rows despite per_page=5: without
  // this slice the reply is ~5k characters and Telegram rejects it.
  // Top 5 only, as the call intended.
  for (const [i, tick] of tickers.slice(0, 5).entries()) {
    const volume = tick.converted_volume?.usd ?? tick.volume ?? null;
    lines.push(
      `${i + 1}. ${escapeHtml(tick.base)}/${escapeHtml(tick.target)} ${t("label.on", lang)} ${escapeHtml(tick.market?.name ?? "unknown")} - ${t("label.last", lang)} ${fmtPrice(tick.last, lang)} · vol ${fmtCompact(volume, lang)}`,
    );
  }
  return withFooter(lines);
}

async function cmdHistory(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  const date = args[1] ?? "";
  if (!COIN_ID_RE.test(id) || !DATE_DMY_RE.test(date)) return usageWithPending(cmd, ctx, lang);
  const payload = await getCoinHistory(id, date);
  if (!payload?.id) {
    return t("history.none", lang, { id, date });
  }
  const market = payload.market_data ?? {};
  return withFooter([
    t("history.header", lang, { name: payload.name, date }),
    `💰 ${t("label.price", lang)}: ${fmtPrice(market.current_price?.usd, lang)}`,
    `💎 ${t("label.marketCap", lang)}: ${fmtCompact(market.market_cap?.usd, lang)}`,
    `📊 ${t("label.volume24h", lang)}: ${fmtCompact(market.total_volume?.usd, lang)}`,
  ]);
}

async function cmdChart(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  const days = parseDays(args[1]);
  if (!COIN_ID_RE.test(id) || days === null) return usageWithPending(cmd, ctx, lang);
  const payload = await getCoinMarketChart(id, { days });
  const summary = chartSummary(payload?.prices);
  return withFooter(
    chartSummaryLines(
      t("chart.header", lang, { id, period: periodText(days, lang) }),
      summary,
      lang,
    ),
  );
}

async function cmdChartRange(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  const from = parseDateYmd(args[1]);
  const to = parseDateYmd(args[2]);
  if (!COIN_ID_RE.test(id) || from === null || to === null || to <= from) {
    return usageWithPending(cmd, ctx, lang);
  }
  const payload = await getCoinMarketChartRange(id, { from, to });
  const summary = chartSummary(payload?.prices);
  return withFooter(
    chartSummaryLines(
      t("chartrange.header", lang, { id, from: args[1], to: args[2] }),
      summary,
      lang,
    ),
  );
}

async function cmdOhlc(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  const days = parseDays(args[1]);
  if (!COIN_ID_RE.test(id) || days === null) return usageWithPending(cmd, ctx, lang);
  const candles = await getCoinOhlc(id, { days });
  if (!Array.isArray(candles) || candles.length === 0) {
    return t("ohlc.none", lang, { id });
  }
  const lines = [t("ohlc.header", lang, { id, n: Math.min(5, candles.length) })];
  for (const [ts, open, high, low, close] of candles.slice(-5)) {
    lines.push(
      `${fmtDate(ts)} - O ${fmtPrice(open, lang)} · H ${fmtPrice(high, lang)} · L ${fmtPrice(low, lang)} · C ${fmtPrice(close, lang)}`,
    );
  }
  return withFooter(lines);
}

async function cmdContract(args, cmd, ctx) {
  const lang = langOf(ctx);
  const platform = (args[0] ?? "").toLowerCase();
  const address = args[1] ?? "";
  if (!COIN_ID_RE.test(platform) || !ADDRESS_RE.test(address)) {
    return usageWithPending(cmd, ctx, lang);
  }
  const coin = await getCoinByContract(platform, address);
  if (!coin?.id) {
    return t("contract.notFound", lang, { platform });
  }
  const market = coin.market_data ?? {};
  return withFooter([
    `🔍 ${escapeHtml(coin.name)} (${escapeHtml(String(coin.symbol ?? "").toUpperCase())})`,
    `📋 ${t("label.contract", lang)}: <code>${escapeHtml(address)}</code>`,
    `💰 ${t("label.price", lang)}: ${fmtPrice(market.current_price?.usd, lang)}`,
    `📈 ${t("label.change24h", lang)}: ${fmtSignedPct(market.price_change_percentage_24h)}`,
    `💎 ${t("label.marketCap", lang)}: ${fmtCompact(market.market_cap?.usd, lang)}`,
    `📊 ${t("label.volume24h", lang)}: ${fmtCompact(market.total_volume?.usd, lang)}`,
  ]);
}

async function cmdContractChart(args, cmd, ctx) {
  const lang = langOf(ctx);
  const platform = (args[0] ?? "").toLowerCase();
  const address = args[1] ?? "";
  const days = parseDays(args[2]);
  if (!COIN_ID_RE.test(platform) || !ADDRESS_RE.test(address) || days === null) {
    return usageWithPending(cmd, ctx, lang);
  }
  const payload = await getCoinContractMarketChart(platform, address, { days });
  const summary = chartSummary(payload?.prices);
  return withFooter(
    chartSummaryLines(
      t("chart.header", lang, { id: shortAddr(address), period: periodText(days, lang) }),
      summary,
      lang,
    ),
  );
}

// --- Search & trending ---

async function cmdSearch(args, cmd, ctx) {
  const lang = langOf(ctx);
  const query = args.join(" ").trim();
  if (!query) return usageWithPending(cmd, ctx, lang);
  const payload = await searchAll(query);
  const coins = (payload?.coins ?? []).slice(0, 5);
  const exchanges = (payload?.exchanges ?? []).slice(0, 3);
  const categories = (payload?.categories ?? []).slice(0, 3);
  if (coins.length === 0 && exchanges.length === 0 && categories.length === 0) {
    return t("search.notFound", lang, { query });
  }
  const lines = [t("search.header", lang, { query })];
  if (coins.length > 0) {
    lines.push("", t("section.coins", lang));
    for (const [i, c] of coins.entries()) {
      lines.push(
        `${i + 1}. ${escapeHtml(c.name)} (${escapeHtml(String(c.symbol ?? "").toUpperCase())}) - ID ${escapeHtml(c.id)}${c.market_cap_rank ? ` · ${t("label.rank", lang)} #${c.market_cap_rank}` : ""}`,
      );
    }
  }
  if (exchanges.length > 0) {
    lines.push("", t("section.exchanges", lang));
    for (const e of exchanges) lines.push(`- ${escapeHtml(e.name)} (ID ${escapeHtml(e.id)})`);
  }
  if (categories.length > 0) {
    lines.push("", t("section.categories", lang));
    for (const c of categories) lines.push(`- ${escapeHtml(c.name)}`);
  }
  return withFooter(lines);
}

async function cmdTrending(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getTrending();
  const coins = (payload?.coins ?? []).slice(0, 7);
  const nfts = (payload?.nfts ?? []).slice(0, 3);
  const categories = (payload?.categories ?? []).slice(0, 3);
  const lines = [t("trending.header", lang)];
  if (coins.length > 0) {
    lines.push("", t("section.coins", lang));
    for (const [i, entry] of coins.entries()) {
      const item = entry?.item ?? {};
      lines.push(
        `${i + 1}. ${escapeHtml(item.name)} (${escapeHtml(String(item.symbol ?? "").toUpperCase())})${item.market_cap_rank ? ` · ${t("label.rank", lang)} #${item.market_cap_rank}` : ""}`,
      );
    }
  }
  if (nfts.length > 0) {
    lines.push("", t("section.nfts", lang));
    for (const n of nfts) lines.push(`- ${escapeHtml(n.name ?? n.id)}`);
  }
  if (categories.length > 0) {
    lines.push("", t("section.categories", lang));
    for (const c of categories) lines.push(`- ${escapeHtml(c.name)}`);
  }
  return withFooter(lines);
}

// --- Categories & platforms ---

async function cmdCategories(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getCoinCategories({ perPage: 10 });
  if (!Array.isArray(list) || list.length === 0) {
    return t("categories.none", lang);
  }
  // The /coins/categories endpoint ignores per_page and returns every
  // category (~780): without this slice the reply is ~56k characters
  // and Telegram rejects it. Top 10 only, as the call intended.
  const lines = [t("categories.header", lang)];
  for (const [i, c] of list.slice(0, 10).entries()) {
    // top_3_coins holds image URLs, not names; the ids are the names.
    const top = (c.top_3_coins_id ?? []).slice(0, 3).join(", ");
    lines.push(
      `${i + 1}. ${escapeHtml(c.name)} - ${t("label.mc", lang)} ${fmtCompact(c.market_cap, lang)} · ${t("label.change24h", lang)} ${fmtSignedPct(c.market_cap_change_24h)}${top ? ` · ${t("label.top", lang)}: ${escapeHtml(top)}` : ""}`,
    );
  }
  return withFooter(lines);
}

async function cmdCategoryList(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getCoinCategoriesList();
  if (!Array.isArray(list) || list.length === 0) {
    return t("categories.none", lang);
  }
  const names = list.slice(0, 20).map((c) => escapeHtml(c.name));
  return withFooter([
    t("categorylist.header", lang, { n: list.length }),
    names.join(", "),
  ]);
}

async function cmdPlatforms(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getAssetPlatforms();
  if (!Array.isArray(list) || list.length === 0) {
    return t("platforms.none", lang);
  }
  const lines = [t("platforms.header", lang, { n: list.length })];
  for (const p of list.slice(0, 15)) {
    lines.push(`- ${escapeHtml(p.name)} (ID ${escapeHtml(p.id)})`);
  }
  return withFooter(lines);
}

// --- Global market ---

async function cmdGlobal(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getGlobal();
  const data = payload?.data ?? {};
  const dominance = data.market_cap_percentage ?? {};
  return withFooter([
    t("global.header", lang),
    `💎 ${t("label.marketCap", lang)}: ${fmtCompact(data.total_market_cap?.usd, lang)} (${t("label.change24h", lang)} ${fmtSignedPct(data.market_cap_change_percentage_24h_usd)})`,
    `📊 ${t("label.volume24h", lang)}: ${fmtCompact(data.total_volume?.usd, lang)}`,
    `🪙 ${t("global.active", lang)} ${data.active_cryptocurrencies ?? t("label.noData", lang)}`,
    `₿ ${t("global.btcDom", lang)} ${fmtPct(dominance.btc, lang)} · ${t("global.ethDom", lang)} ${fmtPct(dominance.eth, lang)}`,
  ]);
}

async function cmdDefi(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getGlobalDefi();
  const data = payload?.data ?? {};
  const ratio = Number(data.defi_to_eth_ratio);
  return withFooter([
    t("defi.header", lang),
    `💎 ${t("defi.mc", lang)} ${fmtCompact(data.defi_market_cap, lang)}`,
    `💎 ${t("defi.ethMc", lang)} ${fmtCompact(data.eth_market_cap, lang)}`,
    `📊 ${t("defi.ratio", lang)} ${Number.isFinite(ratio) ? ratio.toFixed(2) : t("label.noData", lang)}`,
    `📊 ${t("defi.volume", lang)} ${fmtCompact(data.trading_volume_24h, lang)}`,
    `📈 ${t("defi.dominance", lang)} ${fmtPct(data.defi_dominance, lang)}`,
    `👑 ${t("defi.top", lang)} ${escapeHtml(data.top_coin_name ?? t("label.noData", lang))}`,
  ]);
}

// --- Exchanges ---

async function cmdExchanges(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getExchanges({ perPage: 10 });
  if (!Array.isArray(list) || list.length === 0) {
    return t("exchanges.none", lang);
  }
  const lines = [t("exchanges.header", lang)];
  for (const [i, e] of list.entries()) {
    lines.push(
      `${i + 1}. ${escapeHtml(e.name)} - ${t("label.trust", lang)} ${e.trust_score ?? t("label.noData", lang)} · ${t("label.volume24h", lang)} ${fmtCompact(e.trade_volume_24h_btc, lang)} BTC${e.country ? ` · ${escapeHtml(e.country)}` : ""}`,
    );
  }
  return withFooter(lines);
}

async function cmdExchangeList(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getExchangesList();
  if (!Array.isArray(list) || list.length === 0) {
    return t("exchanges.none", lang);
  }
  return withFooter([
    t("exchangelist.text", lang, { n: list.length }),
    `${t("label.example", lang)} /exchange binance`,
  ]);
}

async function cmdExchange(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  if (!COIN_ID_RE.test(id)) return usageWithPending(cmd, ctx, lang);
  const e = await getExchange(id);
  // The endpoint returns the exchange object directly, with no id
  // field: a missing exchange comes back without a name.
  if (!e?.name) {
    return t("exchange.notFound", lang, { id });
  }
  const lines = [
    `🔍 ${escapeHtml(e.name)}`,
    e.country ? `🌍 ${t("label.country", lang)}: ${escapeHtml(e.country)}` : null,
    e.year_established ? `📅 ${t("label.since", lang)} ${e.year_established}` : null,
    `⭐ ${t("label.trust", lang)}: ${e.trust_score ?? t("label.noData", lang)}`,
  ].filter(Boolean);
  if (e.url) lines.push(`🔗 ${escapeHtml(e.url)}`);
  if (e.description) lines.push(`📝 ${escapeHtml(e.description)}`);
  return withFooter(lines);
}

async function cmdExchangeTickers(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = (args[0] ?? "").toLowerCase();
  if (!COIN_ID_RE.test(id)) return usageWithPending(cmd, ctx, lang);
  const payload = await getExchangeTickers(id, { perPage: 5 });
  const tickers = payload?.tickers ?? [];
  if (tickers.length === 0) {
    return t("tickers.none", lang, { id });
  }
  const lines = [t("exchangetickers.header", lang, { name: payload.name ?? id })];
  // The tickers endpoint returns 100 rows despite per_page=5: without
  // this slice the reply is ~4k characters and Telegram rejects it.
  // Top 5 only, as the call intended.
  for (const [i, tick] of tickers.slice(0, 5).entries()) {
    lines.push(
      `${i + 1}. ${escapeHtml(tick.base)}/${escapeHtml(tick.target)} - ${t("label.last", lang)} ${fmtPrice(tick.last, lang)} · vol ${fmtCompact(tick.converted_volume?.usd ?? tick.volume ?? null, lang)}`,
    );
  }
  return withFooter(lines);
}

// --- Derivatives ---

async function cmdDerivatives(args, cmd, ctx) {
  const lang = langOf(ctx);
  const [exchanges, tickers] = await Promise.all([
    getDerivativeExchanges({ perPage: 5 }),
    getDerivatives({ perPage: 5 }),
  ]);
  if (
    (!Array.isArray(exchanges) || exchanges.length === 0) &&
    (!Array.isArray(tickers) || tickers.length === 0)
  ) {
    return t("derivatives.none", lang);
  }
  const lines = [t("derivatives.header", lang)];
  if (Array.isArray(exchanges) && exchanges.length > 0) {
    lines.push("", t("section.exchanges", lang));
    for (const [i, e] of exchanges.entries()) {
      const pairs = e.number_of_perpetual_pairs ?? "?";
      const oi = e.open_interest_btc ?? null;
      lines.push(
        `${i + 1}. ${escapeHtml(e.name)} - open interest ${oi === null ? t("label.noData", lang) : `${Number(oi).toFixed(2)} BTC`} · ${pairs} perpetual pairs`,
      );
    }
  }
  if (Array.isArray(tickers) && tickers.length > 0) {
    lines.push("", t("section.tickers", lang));
    for (const [i, tick] of tickers.entries()) {
      const price = Number(tick.last ?? NaN);
      lines.push(
        `${i + 1}. ${escapeHtml(tick.base)}/${escapeHtml(tick.target)} - ${Number.isFinite(price) ? fmtPrice(price, lang) : t("label.noData", lang)} · ${t("label.change24h", lang)} ${fmtSignedPct(tick.price_change_percentage_24h)} · ${escapeHtml(tick.contract_type ?? "unknown")}`,
      );
    }
  }
  return withFooter(lines);
}

// --- NFTs ---

async function cmdNfts(args, cmd, ctx) {
  const lang = langOf(ctx);
  const list = await getNftsList({ perPage: 5 });
  if (!Array.isArray(list) || list.length === 0) {
    return t("nfts.none", lang);
  }
  const lines = [t("nfts.header", lang)];
  for (const [i, n] of list.entries()) {
    const contract = n.contract_address ?? n.asset_platform_id ?? "?";
    lines.push(
      `${i + 1}. ${escapeHtml(n.name)} (${escapeHtml(String(n.symbol ?? "").toUpperCase())}) - ID ${escapeHtml(n.id)} · ${escapeHtml(contract)}`,
    );
  }
  return withFooter(lines);
}

async function cmdNft(args, cmd, ctx) {
  const lang = langOf(ctx);
  const id = args[0] ?? "";
  if (!id) return usageWithPending(cmd, ctx, lang);
  const n = await getNft(id);
  if (!n?.id) {
    return t("nft.notFound", lang, { id });
  }
  return withFooter([
    `🔍 ${escapeHtml(n.name)} (${escapeHtml(String(n.symbol ?? "").toUpperCase())})`,
    `📋 ${t("label.contract", lang)}: ${escapeHtml(n.contract_address ?? t("label.noData", lang))}`,
    `💰 ${t("label.floor", lang)}: ${fmtPrice(n.floor_price?.usd, lang)}`,
    `💎 ${t("label.marketCap", lang)}: ${fmtCompact(n.market_cap?.usd, lang)}`,
    `📊 ${t("label.volume24h", lang)}: ${fmtCompact(n.volume_24h?.usd, lang)}`,
    `🌐 ${t("label.platform", lang)}: ${escapeHtml(n.asset_platform_id ?? t("label.noData", lang))}`,
  ]);
}

// --- Onchain ---

async function cmdNetworks(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getOnchainNetworks();
  const list = payload?.data ?? [];
  if (!Array.isArray(list) || list.length === 0) {
    return t("networks.none", lang);
  }
  const lines = [t("networks.header", lang, { n: list.length })];
  for (const n of list.slice(0, 15)) {
    lines.push(`- ${escapeHtml(n.name ?? n.id)} (ID ${escapeHtml(n.id)})`);
  }
  return withFooter(lines);
}

async function cmdOnTokenPrice(args, cmd, ctx) {
  const lang = langOf(ctx);
  const network = (args[0] ?? "").toLowerCase();
  const addresses = (args[1] ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => ADDRESS_RE.test(a))
    .slice(0, 5);
  if (!NETWORK_RE.test(network) || addresses.length === 0) {
    return usageWithPending(cmd, ctx, lang);
  }
  const payload = await getOnchainTokenPriceMulti(network, addresses);
  // The endpoint returns { data: [token, ...] }: each token object
  // carries its own address, price, and market cap in attributes.
  const tokens = payload?.data ?? [];
  if (tokens.length === 0) {
    return t("ontokenprice.none", lang);
  }
  const lines = [t("ontokenprice.header", lang, { network })];
  for (const token of tokens.slice(0, 5)) {
    const attr = token?.attributes ?? {};
    lines.push(
      `💰 ${escapeHtml(shortAddr(attr.address))}: ${fmtPrice(attr.price_usd, lang)} · ${t("label.mc", lang)} ${fmtCompact(attr.market_cap_usd, lang)}`,
    );
  }
  return withFooter(lines);
}

async function cmdOnToken(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  const network = (args[1] ?? "solana").toLowerCase();
  if (!ADDRESS_RE.test(address) || !NETWORK_RE.test(network)) {
    return usageText(cmd, lang);
  }
  const payload = await getOnchainToken(network, address);
  const attr = payload?.data?.attributes ?? {};
  if (!attr.name) {
    return t("ontoken.notFound", lang, { network });
  }
  const poolId = payload?.data?.relationships?.top_pools?.data?.[0]?.id ?? null;
  const poolPath = poolId ? poolId.replace(`${network}_`, "") : null;
  const lines = [
    `🔍 ${escapeHtml(attr.name)} (${escapeHtml(String(attr.symbol ?? "").toUpperCase())})`,
    `💰 ${t("label.price", lang)}: ${fmtPrice(attr.price_usd, lang)}`,
    `💎 ${t("label.marketCap", lang)}: ${fmtUsd(attr.market_cap_usd, lang)}`,
    `💎 ${t("label.fdv", lang)}: ${fmtUsd(attr.fdv_usd, lang)}`,
    `📊 ${t("label.volume24h", lang)}: ${fmtUsd(attr.volume_usd?.h24, lang)}`,
    `📈 ${t("label.change24h", lang)}: ${fmtPct(attr.price_change_percentage?.h24, lang)}`,
  ];
  if (poolPath) {
    lines.push(
      `🔗 https://www.geckoterminal.com/${escapeHtml(network)}/pools/${escapeHtml(poolPath)}`,
    );
  }
  return withFooter(lines);
}

async function cmdTokenInfo(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  if (!ADDRESS_RE.test(address)) return usageText(cmd, lang);
  const info = await getTokenMetadata(address);
  const meta = info?.data?.attributes ?? {};
  if (!meta.name) {
    return t("ontoken.notFound", lang, { network: "solana" });
  }
  // The user is now looking at this token: remember it for follow-up
  // questions ("is it safe?").
  if (ctx?.chatId !== undefined && ctx?.chatId !== null) {
    setLastToken(ctx.chatId, {
      address,
      symbol: meta.symbol ?? "unknown",
      name: meta.name,
    });
  }
  const flags = securityFlags(meta);
  const holders = await getTokenHolders(address);
  const share = top10Share(holders);
  const authLine = (label, live) =>
    live === true
      ? `❌ ${label}: ${t("memo.live", lang)}`
      : live === false
        ? `✅ ${label}: ${t("memo.off", lang)}`
        : `❓ ${label}: ${t("memo.unverified", lang)}`;
  const honeypot =
    flags.isHoneypot === true
      ? `❌ ${t("memo.honeypot", lang)}: ${t("memo.honeypotYes", lang)}`
      : flags.isHoneypot === false
        ? `✅ ${t("memo.honeypot", lang)}: ${t("memo.honeypotNo", lang)}`
        : `⚠️ ${t("memo.honeypot", lang)}: ${t("memo.honeypotUnknown", lang)}`;
  return withFooter([
    t("tokeninfo.header", lang, { name: meta.name }),
    `📋 ${t("label.contract", lang)}: <code>${escapeHtml(address)}</code>`,
    authLine(t("memo.mint", lang), flags.mintAuthorityLive),
    authLine(t("memo.freeze", lang), flags.freezeAuthorityLive),
    honeypot,
    `⭐ ${t("memo.gt", lang)}: ${fmtScore(flags.gtScore, lang)}`,
    `👤 ${t("label.devHolding", lang)}: ${fmtPct(meta.developer_holding_percentage, lang)}`,
    `👥 ${t("memo.top10", lang)}: ${fmtPct(share, lang)}`,
  ]);
}

async function cmdHolders(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getTokenHolders(address);
  const holders = payload?.data?.attributes?.holders ?? [];
  if (holders.length === 0) {
    return t("holders.none", lang);
  }
  const share = top10Share(payload);
  const lines = [t("holders.header", lang, { address })];
  for (const [i, h] of holders.slice(0, 5).entries()) {
    lines.push(
      `${i + 1}. ${escapeHtml(shortAddr(h.address))} - ${fmtPct(h.percentage, lang)}`,
    );
  }
  lines.push(`👥 ${t("label.top10share", lang)}: ${fmtPct(share, lang)}`);
  return withFooter(lines);
}

async function cmdTopTraders(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getTokenTopTraders("solana", address);
  const traders = payload?.data?.attributes?.traders ?? [];
  if (traders.length === 0) {
    return t("toptraders.none", lang);
  }
  const lines = [t("toptraders.header", lang, { address })];
  for (const [i, tr] of traders.slice(0, 5).entries()) {
    // Volume is buy + sell USD; trades are buy + sell counts.
    const vol =
      Number(tr.total_buy_usd ?? NaN) + Number(tr.total_sell_usd ?? NaN);
    const count =
      Number(tr.total_buy_count ?? 0) + Number(tr.total_sell_count ?? 0);
    lines.push(
      `${i + 1}. ${escapeHtml(shortAddr(tr.address))} - vol ${fmtUsd(Number.isFinite(vol) ? vol : null, lang)} · ${count} ${t("label.trades", lang)}`,
    );
  }
  return withFooter(lines);
}

async function cmdPool(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getPoolInfo("solana", address);
  // /pools/{address}/info returns the pool's tokens, not pool-level
  // price or volume: data is [base token, quote token], each with its
  // own name, symbol, address, and GT score.
  const tokens = payload?.data ?? [];
  if (tokens.length === 0) {
    return t("pool.notFound", lang);
  }
  const lines = [
    `🔍 Pool <code>${escapeHtml(address)}</code>`,
    t("pool.tokens", lang),
  ];
  for (const token of tokens) {
    const attr = token?.attributes ?? {};
    lines.push(
      `• ${escapeHtml(attr.name ?? "?")} (${escapeHtml(String(attr.symbol ?? "").toUpperCase())}) - <code>${escapeHtml(attr.address ?? "")}</code> · ⭐ ${t("memo.gt", lang)}: ${fmtScore(attr.gt_score, lang)}`,
    );
  }
  lines.push(
    `🔗 https://www.geckoterminal.com/solana/pools/${escapeHtml(address)}`,
  );
  return withFooter(lines);
}

async function cmdOhlcv(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  const timeframe = (args[1] ?? "day").toLowerCase();
  if (!ADDRESS_RE.test(address) || !["day", "hour", "minute"].includes(timeframe)) {
    return usageWithPending(cmd, ctx, lang);
  }
  const payload = await getPoolOhlcv(address, { timeframe });
  const candles = payload?.data?.attributes?.ohlcv_list ?? [];
  if (candles.length === 0) {
    return t("ohlcv.none", lang);
  }
  const lines = [
    t("ohlcv.header", lang, { timeframe, n: Math.min(5, candles.length) }),
  ];
  for (const [ts, open, high, low, close, volume] of candles.slice(-5)) {
    lines.push(
      `${fmtDate(ts * 1000)} - O ${fmtPrice(open, lang)} · H ${fmtPrice(high, lang)} · L ${fmtPrice(low, lang)} · C ${fmtPrice(close, lang)} · vol ${fmtUsd(volume, lang)}`,
    );
  }
  return withFooter(lines);
}

function tradeLines(trades, header, lang) {
  const list = (trades ?? []).slice(0, 5);
  const lines = [header];
  for (const tr of list) {
    const attr = tr?.attributes ?? {};
    const kind = String(attr.kind ?? "").toLowerCase();
    const kindText =
      kind === "sell"
        ? t("label.sell", lang)
        : kind === "buy"
          ? t("label.buy", lang)
          : t("label.trade", lang);
    // The traded token's price: for a buy it is the token received
    // (price_to), for a sell the token given (price_from). The other
    // side's price is the counter token (usually SOL).
    const price =
      kind === "buy" ? attr.price_to_in_usd : attr.price_from_in_usd;
    lines.push(
      `${kindText} ${escapeHtml(shortAddr(attr.tx_hash ?? attr.txHash ?? ""))} - ${fmtPrice(price, lang)} · ${fmtUsd(attr.volume_in_usd, lang)} · ${ago(new Date(attr.block_timestamp ?? attr.blockTimestamp ?? Date.now()).getTime())}`,
    );
  }
  return withFooter(lines);
}

async function cmdPoolTrades(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getPoolTrades("solana", address);
  const trades = payload?.data ?? [];
  if (trades.length === 0) {
    return t("pooltrades.none", lang);
  }
  return tradeLines(trades, t("pooltrades.header", lang, { address }), lang);
}

async function cmdTokenTrades(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getTokenTrades("solana", address);
  const trades = payload?.data ?? [];
  if (trades.length === 0) {
    return t("tokentrades.none", lang);
  }
  return tradeLines(trades, t("tokentrades.header", lang, { address }), lang);
}

// /newpools renders every pool as a full due-diligence memo, the same
// template as /check (contract, price, market cap, 24h volume, top-10
// holders, mint and freeze authority, honeypot flag, GT score, and a
// 3-sentence verdict), not a short card. One buildCheckMemo per pool,
// run concurrently so the reply takes one memo's time, not five. A pool
// whose memo cannot be built (brand-new token, unreadable metadata)
// falls back to its short card, so it still shows up. No chatId is
// passed: a list must not overwrite the last-token follow-up context.
// Returns the packed messages (header + memos, each under the limit),
// which bot.js sends one by one.
async function cmdNewPools(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getOnchainNewPools("solana", { include: "base_token" });
  const pools = (payload?.data ?? []).slice(0, 5);
  if (pools.length === 0) return [t("newpools.none", lang), "", FOOTER].join("\n");
  const memos = await Promise.all(
    pools.map(async (pool) => {
      const item = poolToItem(pool);
      if (!item.tokenAddress) return coinCard(item, lang);
      try {
        return await buildCheckMemo(item.tokenAddress, lang);
      } catch {
        return coinCard(item, lang);
      }
    }),
  );
  return packMessages([t("newpools.header", lang), ...memos]);
}

async function cmdTrendingPools(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getOnchainTrendingPools("solana", {
    include: "base_token",
  });
  return poolsToMemos(
    payload?.data ?? [],
    t("trendingpools.header", lang),
    t("trendingpools.none", lang),
    lang,
  );
}

async function cmdGainers(args, cmd, ctx) {
  return topGainersAnswer(langOf(ctx));
}

async function cmdMegafilter(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await megafilterPools();
  return poolsToMemos(
    payload?.data ?? [],
    t("megafilter.header", lang),
    t("megafilter.none", lang),
    lang,
  );
}

async function cmdSearchPools(args, cmd, ctx) {
  const lang = langOf(ctx);
  const query = args.join(" ").trim();
  if (!query) return usageWithPending(cmd, ctx, lang);
  const payload = await searchPools(query);
  return poolsToMemos(
    payload?.data ?? [],
    t("searchpools.header", lang, { query }),
    t("searchpools.none", lang, { query }),
    lang,
  );
}

async function cmdOnchainCategories(args, cmd, ctx) {
  const lang = langOf(ctx);
  const payload = await getOnchainCategories();
  const list = payload?.data ?? [];
  if (!Array.isArray(list) || list.length === 0) {
    return t("onchaincategories.none", lang);
  }
  const lines = [t("onchaincategories.header", lang)];
  for (const c of list.slice(0, 10)) {
    lines.push(`- ${escapeHtml(c.name ?? c.id)}`);
  }
  return withFooter(lines);
}

// --- Wallets ---

async function cmdWallet(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  const networks = (args[1] ?? "solana").toLowerCase();
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getWalletBalances(address, { networks });
  // Shape: { data: { attributes: { total_value_usd, total_holdings,
  // balances: [{ network, address, name, symbol, balance, price_usd,
  // value_usd, ... }] } } }. An empty wallet still returns attributes
  // with totals of 0, so show the totals instead of a "not found".
  const attr = payload?.data?.attributes ?? null;
  if (!attr) {
    return t("wallet.none", lang);
  }
  const holdings = (attr.balances ?? [])
    .map((b) => ({
      name: b.name ?? "?",
      symbol: b.symbol ?? "",
      balance: Number(b.balance ?? NaN),
      value: Number(b.value_usd ?? NaN),
    }))
    .sort((a, b) => (Number.isFinite(b.value) ? b.value : 0) - (Number.isFinite(a.value) ? a.value : 0));
  const total = Number(attr.total_value_usd ?? NaN);
  const formatBalance = (n) =>
    Number.isFinite(n)
      ? n.toLocaleString("en-US", { maximumFractionDigits: 2 })
      : "?";
  const lines = [
    t("wallet.header", lang, { address }),
    `💰 ${t("label.totalValue", lang)}: ${fmtUsd(Number.isFinite(total) ? total : null, lang)} · ${attr.total_holdings ?? holdings.length} ${t("label.holdings", lang)}`,
  ];
  for (const [i, h] of holdings.slice(0, 10).entries()) {
    lines.push(
      `${i + 1}. ${escapeHtml(h.name)}${h.symbol ? ` (${escapeHtml(h.symbol)})` : ""} - ${fmtUsd(Number.isFinite(h.value) ? h.value : null, lang)} · ${formatBalance(h.balance)}`,
    );
  }
  return withFooter(lines);
}

async function cmdPnl(args, cmd, ctx) {
  const lang = langOf(ctx);
  const address = args[0] ?? "";
  const networks = (args[1] ?? "solana").toLowerCase();
  if (!ADDRESS_RE.test(address)) return usageWithPending(cmd, ctx, lang);
  const payload = await getWalletPnl(address, { networks });
  // Fields are total_realized_pnl_usd / total_unrealized_pnl_usd;
  // total PnL is their sum.
  const attr = payload?.data?.attributes ?? {};
  const realized = Number(attr.total_realized_pnl_usd ?? NaN);
  const unrealized = Number(attr.total_unrealized_pnl_usd ?? NaN);
  const total =
    Number.isFinite(realized) || Number.isFinite(unrealized)
      ? (Number.isFinite(realized) ? realized : 0) +
        (Number.isFinite(unrealized) ? unrealized : 0)
      : null;
  return withFooter([
    t("pnl.header", lang, { address }),
    `💰 ${t("label.realized", lang)}: ${fmtUsd(Number.isFinite(realized) ? realized : null, lang)}`,
    `📈 ${t("label.unrealized", lang)}: ${fmtUsd(Number.isFinite(unrealized) ? unrealized : null, lang)}`,
    `💎 ${t("label.total", lang)}: ${fmtUsd(total, lang)}`,
  ]);
}

async function cmdWalletTrades(args, cmd, ctx) {
  const lang = langOf(ctx);
  const network = (args[0] ?? "").toLowerCase();
  const address = args[1] ?? "";
  if (!NETWORK_RE.test(network) || !ADDRESS_RE.test(address)) {
    return usageWithPending(cmd, ctx, lang);
  }
  const payload = await getWalletTrades(network, address);
  const trades = payload?.data ?? [];
  if (trades.length === 0) {
    return t("wallettrades.none", lang);
  }
  return tradeLines(
    trades,
    t("wallettrades.header", lang, { address, network }),
    lang,
  );
}

async function cmdWalletTransfers(args, cmd, ctx) {
  const lang = langOf(ctx);
  const network = (args[0] ?? "").toLowerCase();
  const address = args[1] ?? "";
  if (!NETWORK_RE.test(network) || !ADDRESS_RE.test(address)) {
    return usageWithPending(cmd, ctx, lang);
  }
  const payload = await getWalletTransfers(network, address);
  const transfers = payload?.data ?? [];
  if (transfers.length === 0) {
    return t("wallettransfers.none", lang);
  }
  const lines = [t("wallettransfers.header", lang, { address, network })];
  for (const tr of transfers.slice(0, 5)) {
    const attr = tr?.attributes ?? {};
    const direction =
      String(attr.kind ?? "").toLowerCase() === "in"
        ? t("label.in", lang)
        : t("label.out", lang);
    lines.push(
      `${direction} ${escapeHtml(shortAddr(attr.tx_hash ?? attr.txHash ?? ""))} - ${fmtUsd(attr.volume_in_usd, lang)} · ${ago(new Date(attr.block_timestamp ?? attr.blockTimestamp ?? Date.now()).getTime())}`,
    );
  }
  return withFooter(lines);
}

// --- Language ---

async function cmdLanguage(args, cmd, ctx) {
  const chatId = ctx?.chatId;
  const lang = langOf(ctx);
  if (!args || args.length === 0) {
    // No argument: show the list, do not change the language. The
    // next plain message may pick a language by name.
    if (chatId !== undefined && chatId !== null) setAwaitingLanguage(chatId);
    return [t("language.list", lang), languageList()].join("\n");
  }
  const next = normalizeLanguage(args.join(" "));
  if (!next) {
    // Unknown language: show the full list instead of a bare error.
    // The next plain message may pick a language by name.
    if (chatId !== undefined && chatId !== null) setAwaitingLanguage(chatId);
    return [t("language.list", lang), languageList()].join("\n");
  }
  if (chatId !== undefined && chatId !== null) {
    setLanguage(chatId, next);
    clearAwaitingLanguage(chatId);
  }
  return t("language.set", next);
}

// --- The table: single source of truth ---

export const COMMANDS = [
  {
    name: "start",
    group: "Bot",
    short: "About this bot.",
    long: "Introduces the bot: what it screens, what it can do, and how to start.",
    usage: "/start",
    example: "/start",
    endpoint: "-",
    handler: null,
  },
  {
    name: "help",
    group: "Bot",
    short: "Full tutorial for every command.",
    long: "Sends the full tutorial for every command. Add a command name for the full detail on one command only.",
    usage: "/help [command]",
    example: "/help price",
    endpoint: "-",
    handler: null,
  },
  {
    name: "check",
    group: "Bot",
    short: "Due-diligence memo for one Solana token.",
    long: "A full memo for one Solana token: price, market cap, 24h volume, top-10 holders, mint and freeze authority, honeypot flag, GT score, and a 3-sentence verdict. The coin name links to its top GeckoTerminal pool and the contract renders monospace so it can be tapped to copy.",
    usage: "/check <solana-token-address>",
    example: "/check So11111111111111111111111111111111111111112",
    endpoint: "/onchain/networks/solana/tokens/{address}/info + /top_holders + /search/pools (memo)",
    handler: null,
  },
  {
    name: "language",
    group: "General",
    short: "Change the bot language (14 languages).",
    long: "Changes the bot language for this chat. Available languages: Arabic - العربية (ar), Chinese Simplified - 中文 (zh), English (en), French - Français (fr), German - Deutsch (de), Hindi - हिन्दी (hi), Indonesian - Bahasa Indonesia (id), Italian - Italiano (it), Japanese - 日本語 (ja), Korean - 한국어 (ko), Portuguese - Português (pt), Russian - Русский (ru), Spanish - Español (es), Turkish - Türkçe (tr). With no argument, shows the list of available languages. After the list appears, just reply with a language name to switch. Every bot reply after that uses the chosen language.",
    usage: "/language [language]",
    example: "/language spanish",
    endpoint: "-",
    handler: cmdLanguage,
  },
  {
    name: "price",
    group: "Simple prices",
    short: "Current price of one coin by CoinGecko ID.",
    long: "The current price of one coin, with its 24h change and market cap. Use a CoinGecko ID (a lowercase name), not a ticker symbol: bitcoin, not BTC. Add a second argument for another vs currency, for example eur.",
    usage: "/price <coin-id> [vs-currency]",
    example: "/price solana",
    endpoint: "/simple/price",
    handler: cmdPrice,
  },
  {
    name: "tokenprice",
    group: "Simple prices",
    short: "Token price by contract address on one platform.",
    long: "The current price of one token by its contract address on one platform (solana, ethereum, binance-smart-chain, base, and more).",
    usage: "/tokenprice <platform> <address>",
    example: "/tokenprice solana EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    endpoint: "/simple/token_price/{id}",
    handler: cmdTokenPrice,
  },
  {
    name: "currencies",
    group: "Simple prices",
    short: "All vs currencies for prices.",
    long: "Lists every vs currency the API supports for prices (usd, eur, btc, eth, and more). Use one as the second argument of /price.",
    usage: "/currencies",
    example: "/currencies",
    endpoint: "/simple/supported_vs_currencies",
    handler: cmdCurrencies,
  },
  {
    name: "coins",
    group: "Coins & markets",
    short: "Top 10 coins by market cap.",
    long: "The top 10 coins by market cap, each with price, 24h change, and market cap.",
    usage: "/coins",
    example: "/coins",
    endpoint: "/coins/markets",
    handler: cmdCoins,
  },
  {
    name: "coin",
    group: "Coins & markets",
    short: "Full detail on one coin.",
    long: "Full detail on one coin by CoinGecko ID: price, 24h change, market cap and rank, FDV, 24h volume, and all-time high.",
    usage: "/coin <coin-id>",
    example: "/coin solana",
    endpoint: "/coins/{id}",
    handler: cmdCoin,
  },
  {
    name: "tickers",
    group: "Coins & markets",
    short: "Top 5 trading pairs for one coin.",
    long: "The top 5 trading pairs for one coin by volume, with the exchange, last price, and volume per pair.",
    usage: "/tickers <coin-id>",
    example: "/tickers solana",
    endpoint: "/coins/{id}/tickers",
    handler: cmdTickers,
  },
  {
    name: "history",
    group: "Coins & markets",
    short: "Price, market cap, and volume on one date.",
    long: "The price, market cap, and 24h volume of one coin on a past date. Date format DD-MM-YYYY, for example 30-11-2026.",
    usage: "/history <coin-id> <DD-MM-YYYY>",
    example: "/history solana 30-11-2026",
    endpoint: "/coins/{id}/history",
    handler: cmdHistory,
  },
  {
    name: "chart",
    group: "Coins & markets",
    short: "Price-chart summary for one coin.",
    long: "A short summary of one coin's price chart: current price, change over the period, high, and low. Days default to 7; use 1 to 365, or max for all time.",
    usage: "/chart <coin-id> [days]",
    example: "/chart solana 30",
    endpoint: "/coins/{id}/market_chart",
    handler: cmdChart,
  },
  {
    name: "chartrange",
    group: "Coins & markets",
    short: "Price-chart summary between two dates.",
    long: "A short summary of one coin's price chart between two dates. Dates use YYYY-MM-DD, and the end date must be after the start date.",
    usage: "/chartrange <coin-id> <YYYY-MM-DD> <YYYY-MM-DD>",
    example: "/chartrange solana 2026-11-01 2026-12-01",
    endpoint: "/coins/{id}/market_chart/range",
    handler: cmdChartRange,
  },
  {
    name: "ohlc",
    group: "Coins & markets",
    short: "Last 5 OHLC candles for one coin.",
    long: "The last 5 OHLC candles (open, high, low, close) for one coin. Days default to 7; use 1 to 365, or max for all time.",
    usage: "/ohlc <coin-id> [days]",
    example: "/ohlc solana",
    endpoint: "/coins/{id}/ohlc",
    handler: cmdOhlc,
  },
  {
    name: "contract",
    group: "Coins & markets",
    short: "Coin detail by contract address.",
    long: "Full coin detail by its contract address on one platform: name, symbol, contract, price, 24h change, market cap, and 24h volume.",
    usage: "/contract <platform> <address>",
    example: "/contract solana EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    endpoint: "/coins/{id}/contract/{contract_address}",
    handler: cmdContract,
  },
  {
    name: "contractchart",
    group: "Coins & markets",
    short: "Price-chart summary for a token by address.",
    long: "A short summary of a token's price chart by its contract address on one platform: current price, change, high, and low. Days default to 7.",
    usage: "/contractchart <platform> <address> [days]",
    example: "/contractchart solana EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    endpoint: "/coins/{id}/contract/{contract_address}/market_chart",
    handler: cmdContractChart,
  },
  {
    name: "search",
    group: "Search & trending",
    short: "Search coins, exchanges, and categories.",
    long: "Searches coins, exchanges, and categories by name. For coins it shows the CoinGecko ID that /coin, /chart, and the other coin commands need.",
    usage: "/search <query>",
    example: "/search solana",
    endpoint: "/search",
    handler: cmdSearch,
  },
  {
    name: "trending",
    group: "Search & trending",
    short: "Top 7 trending coins, NFTs, and categories.",
    long: "The top 7 trending coins right now, plus the top trending NFTs and categories.",
    usage: "/trending",
    example: "/trending",
    endpoint: "/search/trending",
    handler: cmdTrending,
  },
  {
    name: "categories",
    group: "Categories & platforms",
    short: "Top 10 coin categories by market cap.",
    long: "The top 10 coin categories by market cap, each with market cap, 24h change, and its top coins.",
    usage: "/categories",
    example: "/categories",
    endpoint: "/coins/categories",
    handler: cmdCategories,
  },
  {
    name: "categorylist",
    group: "Categories & platforms",
    short: "All coin categories (count + first 20).",
    long: "Counts every coin category and shows the first 20 by name.",
    usage: "/categorylist",
    example: "/categorylist",
    endpoint: "/coins/categories/list",
    handler: cmdCategoryList,
  },
  {
    name: "platforms",
    group: "Categories & platforms",
    short: "Asset platforms, count + first 15.",
    long: "Counts every supported asset platform (chain) and shows the first 15 with their IDs. Use a platform ID as the first argument of /tokenprice and /contract.",
    usage: "/platforms",
    example: "/platforms",
    endpoint: "/asset_platforms",
    handler: cmdPlatforms,
  },
  {
    name: "global",
    group: "Global market",
    short: "Global crypto market summary.",
    long: "The global crypto market: total market cap and its 24h change, 24h volume, active cryptocurrencies, and BTC and ETH dominance.",
    usage: "/global",
    example: "/global",
    endpoint: "/global",
    handler: cmdGlobal,
  },
  {
    name: "defi",
    group: "Global market",
    short: "Global DeFi market summary.",
    long: "The global DeFi market: DeFi market cap, ETH market cap, DeFi/ETH ratio, 24h DeFi volume, DeFi dominance, and the top DeFi coin.",
    usage: "/defi",
    example: "/defi",
    endpoint: "/global/decentralized_finance_defi",
    handler: cmdDefi,
  },
  {
    name: "exchanges",
    group: "Exchanges",
    short: "Top 10 exchanges by volume.",
    long: "The top 10 exchanges by volume, each with trust score, 24h volume in BTC, and country.",
    usage: "/exchanges",
    example: "/exchanges",
    endpoint: "/exchanges",
    handler: cmdExchanges,
  },
  {
    name: "exchangelist",
    group: "Exchanges",
    short: "Count of all exchanges.",
    long: "Counts every exchange and tells you how to see its detail with /exchange.",
    usage: "/exchangelist",
    example: "/exchangelist",
    endpoint: "/exchanges/list",
    handler: cmdExchangeList,
  },
  {
    name: "exchange",
    group: "Exchanges",
    short: "Detail on one exchange.",
    long: "Detail on one exchange by ID: country, year established, trust score, website, and description.",
    usage: "/exchange <id>",
    example: "/exchange binance",
    endpoint: "/exchanges/{id}",
    handler: cmdExchange,
  },
  {
    name: "exchangetickers",
    group: "Exchanges",
    short: "Top 5 trading pairs on one exchange.",
    long: "The top 5 trading pairs on one exchange by volume, with last price and volume per pair.",
    usage: "/exchangetickers <exchange-id>",
    example: "/exchangetickers binance",
    endpoint: "/exchanges/{id}/tickers",
    handler: cmdExchangeTickers,
  },
  {
    name: "derivatives",
    group: "Derivatives",
    short: "Top derivatives exchanges and tickers.",
    long: "The top 5 derivatives exchanges (open interest and perpetual pairs) and the top 5 derivatives tickers (price, 24h change, contract type).",
    usage: "/derivatives",
    example: "/derivatives",
    endpoint: "/derivatives/exchanges + /derivatives",
    handler: cmdDerivatives,
  },
  {
    name: "nfts",
    group: "NFTs",
    short: "First 5 NFT collections.",
    long: "The first 5 NFT collections, each with ID, symbol, contract, and platform. Use the ID with /nft for detail.",
    usage: "/nfts",
    example: "/nfts",
    endpoint: "/nfts/list",
    handler: cmdNfts,
  },
  {
    name: "nft",
    group: "NFTs",
    short: "Detail on one NFT collection.",
    long: "Detail on one NFT collection by ID: contract, floor price, market cap, 24h volume, and platform.",
    usage: "/nft <id>",
    example: "/nft cryptopunks",
    endpoint: "/nfts/{id}",
    handler: cmdNft,
  },
  {
    name: "networks",
    group: "Onchain (Solana)",
    short: "Onchain networks, count + first 15.",
    long: "Counts every onchain network and shows the first 15 with their IDs. Use a network ID as the first argument of /ontokenprice, /wallettrades, and /wallettransfers.",
    usage: "/networks",
    example: "/networks",
    endpoint: "/onchain/networks",
    handler: cmdNetworks,
  },
  {
    name: "ontokenprice",
    group: "Onchain (Solana)",
    short: "Live price of up to 5 tokens on one network.",
    long: "Live onchain prices for up to 5 token addresses on one network, each with market cap. Separate addresses with commas, no spaces.",
    usage: "/ontokenprice <network> <address,...>",
    example:
      "/ontokenprice solana So11111111111111111111111111111111111111112,EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    endpoint: "/onchain/networks/{network}/tokens/multi",
    handler: cmdOnTokenPrice,
  },
  {
    name: "ontoken",
    group: "Onchain (Solana)",
    short: "Onchain data for one token.",
    long: "Onchain data for one token: price, market cap, FDV, 24h volume and change, plus a link to its top GeckoTerminal pool. Network defaults to solana.",
    usage: "/ontoken <address> [network]",
    example: "/ontoken So11111111111111111111111111111111111111112",
    endpoint: "/onchain/networks/{network}/tokens/{address}",
    handler: cmdOnToken,
  },
  {
    name: "tokeninfo",
    group: "Onchain (Solana)",
    short: "Security flags for one Solana token.",
    long: "Security flags for one Solana token: mint and freeze authority, honeypot flag, GT score, developer holding, and top-10 holder share. The same security rows as in /check.",
    usage: "/tokeninfo <address>",
    example: "/tokeninfo So11111111111111111111111111111111111111112",
    endpoint: "/onchain/networks/solana/tokens/{address}/info",
    handler: cmdTokenInfo,
  },
  {
    name: "holders",
    group: "Onchain (Solana)",
    short: "Top 5 holders of one Solana token.",
    long: "The top 5 holders of one Solana token with their shares, plus the total top-10 share. Holder data can lag for tokens created minutes ago.",
    usage: "/holders <address>",
    example: "/holders So11111111111111111111111111111111111111112",
    endpoint: "/onchain/networks/solana/tokens/{address}/top_holders",
    handler: cmdHolders,
  },
  {
    name: "toptraders",
    group: "Onchain (Solana)",
    short: "Top 5 traders of one Solana token.",
    long: "The top 5 traders of one Solana token by volume, with trade counts when available.",
    usage: "/toptraders <address>",
    example: "/toptraders So11111111111111111111111111111111111111112",
    endpoint: "/onchain/networks/solana/tokens/{address}/top_traders",
    handler: cmdTopTraders,
  },
  {
    name: "pool",
    group: "Onchain (Solana)",
    short: "Tokens in one Solana pool.",
    long: "The tokens in one Solana pool by pool address: each token's name, symbol, contract, and GT score, plus a GeckoTerminal link. The pool-info endpoint returns the pool's tokens, not pool-level price or volume.",
    usage: "/pool <pool-address>",
    example: "/pool CMUtVQkd96VqPWkpLKSXe2jacxemRTH5YKk54q3t1Zog",
    endpoint: "/onchain/networks/solana/pools/{pool}/info",
    handler: cmdPool,
  },
  {
    name: "ohlcv",
    group: "Onchain (Solana)",
    short: "Last 5 OHLCV candles for one pool.",
    long: "The last 5 OHLCV candles (open, high, low, close, volume) for one Solana pool. Timeframe day, hour, or minute; default day.",
    usage: "/ohlcv <pool-address> [day|hour|minute]",
    example: "/ohlcv CMUtVQkd96VqPWkpLKSXe2jacxemRTH5YKk54q3t1Zog",
    endpoint: "/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}",
    handler: cmdOhlcv,
  },
  {
    name: "pooltrades",
    group: "Onchain (Solana)",
    short: "Last 5 trades in one Solana pool.",
    long: "The last 5 trades in one Solana pool: buy or sell, volume in USD, and how long ago.",
    usage: "/pooltrades <pool-address>",
    example: "/pooltrades CMUtVQkd96VqPWkpLKSXe2jacxemRTH5YKk54q3t1Zog",
    endpoint: "/onchain/networks/solana/pools/{pool}/trades",
    handler: cmdPoolTrades,
  },
  {
    name: "tokentrades",
    group: "Onchain (Solana)",
    short: "Last 5 trades for one Solana token.",
    long: "The last 5 trades for one Solana token across its pools: buy or sell, volume in USD, and how long ago.",
    usage: "/tokentrades <address>",
    example: "/tokentrades So11111111111111111111111111111111111111112",
    endpoint: "/onchain/networks/solana/tokens/{address}/trades",
    handler: cmdTokenTrades,
  },
  {
    name: "newpools",
    group: "Onchain (Solana)",
    short: "5 newest Solana pools.",
    long: "The 5 newest Solana pools, each as a full due-diligence memo: contract, price, market cap, 24h volume, top-10 holders, mint and freeze authority, honeypot flag, GT score, and a 3-sentence verdict.",
    usage: "/newpools",
    example: "/newpools",
    endpoint: "/onchain/networks/solana/new_pools",
    handler: cmdNewPools,
  },
  {
    name: "trendingpools",
    group: "Onchain (Solana)",
    short: "Top 5 trending Solana pools.",
    long: "The top 5 trending Solana pools, each as a full due-diligence memo: contract, price, market cap, 24h volume, top-10 holders, mint and freeze authority, honeypot flag, GT score, and a 3-sentence verdict.",
    usage: "/trendingpools",
    example: "/trendingpools",
    endpoint: "/onchain/networks/solana/trending_pools",
    handler: cmdTrendingPools,
  },
  {
    name: "gainers",
    group: "Onchain (Solana)",
    short: "Top 5 rising Solana pools, last 24h.",
    long: "The top 5 rising Solana pools of the last 24 hours, with real volume, real trades, and a sane 24h change (pools whose first number is absurd are dropped).",
    usage: "/gainers",
    example: "/gainers",
    endpoint: "/onchain/pools/megafilter (sort h24_price_change_percentage_desc)",
    handler: cmdGainers,
  },
  {
    name: "megafilter",
    group: "Onchain (Solana)",
    short: "New Solana pools, scout filter, top 5.",
    long: "New Solana pools of the last 24 hours with a reserve of $10k or more, newest first: the same filter the daily scout brief uses. Each pool as a full due-diligence memo: contract, price, market cap, 24h volume, top-10 holders, mint and freeze authority, honeypot flag, GT score, and a 3-sentence verdict.",
    usage: "/megafilter",
    example: "/megafilter",
    endpoint: "/onchain/pools/megafilter",
    handler: cmdMegafilter,
  },
  {
    name: "searchpools",
    group: "Onchain (Solana)",
    short: "Search Solana pools by name or symbol.",
    long: "Searches Solana pools by token name or symbol and shows the top 5, each as a full due-diligence memo: contract, price, market cap, 24h volume, top-10 holders, mint and freeze authority, honeypot flag, GT score, and a 3-sentence verdict.",
    usage: "/searchpools <query>",
    example: "/searchpools SOL",
    endpoint: "/onchain/search/pools",
    handler: cmdSearchPools,
  },
  {
    name: "onchaincategories",
    group: "Onchain (Solana)",
    short: "Top 10 onchain categories.",
    long: "The top 10 onchain categories by name.",
    usage: "/onchaincategories",
    example: "/onchaincategories",
    endpoint: "/onchain/categories",
    handler: cmdOnchainCategories,
  },
  {
    name: "wallet",
    group: "Wallets",
    short: "Token balances of one wallet.",
    long: "Token balances of one wallet across networks: total value, total holdings, and the top 10 holdings by value. Network defaults to solana; give a comma list for other networks, for example eth,base.",
    usage: "/wallet <address> [networks]",
    example: "/wallet Bj2b8snWGC74RmUEe9VAy5C8Tfs2dtgMfVkK2qFSzvVo",
    endpoint: "/onchain/wallets/{address}/balances",
    handler: cmdWallet,
  },
  {
    name: "pnl",
    group: "Wallets",
    short: "Realized and unrealized PnL of one wallet.",
    long: "Realized, unrealized, and total profit and loss of one wallet across networks. Network defaults to solana.",
    usage: "/pnl <address> [networks]",
    example: "/pnl Bj2b8snWGC74RmUEe9VAy5C8Tfs2dtgMfVkK2qFSzvVo",
    endpoint: "/onchain/wallets/{address}/pnl",
    handler: cmdPnl,
  },
  {
    name: "wallettrades",
    group: "Wallets",
    short: "Last 5 trades of one wallet on one network.",
    long: "The last 5 trades of one wallet on one network: buy or sell, volume in USD, and how long ago.",
    usage: "/wallettrades <network> <address>",
    example: "/wallettrades solana Bj2b8snWGC74RmUEe9VAy5C8Tfs2dtgMfVkK2qFSzvVo",
    endpoint: "/onchain/networks/{network}/wallets/{address}/trades",
    handler: cmdWalletTrades,
  },
  {
    name: "wallettransfers",
    group: "Wallets",
    short: "Last 5 transfers of one wallet on one network.",
    long: "The last 5 token transfers of one wallet on one network: in or out, volume in USD, and how long ago.",
    usage: "/wallettransfers <network> <address>",
    example: "/wallettransfers solana Bj2b8snWGC74RmUEe9VAy5C8Tfs2dtgMfVkK2qFSzvVo",
    endpoint: "/onchain/networks/{network}/wallets/{address}/transfers",
    handler: cmdWalletTransfers,
  },
];

export const COMMAND_MAP = new Map(COMMANDS.map((c) => [c.name, c]));

export const GROUP_ORDER = [
  "Bot",
  "General",
  "Simple prices",
  "Coins & markets",
  "Search & trending",
  "Categories & platforms",
  "Global market",
  "Exchanges",
  "Derivatives",
  "NFTs",
  "Onchain (Solana)",
  "Wallets",
];

export function getCommand(name) {
  return COMMAND_MAP.get(name) ?? null;
}

// Alias used by bot.js parseCommand.
export function findCommand(name) {
  return getCommand(name);
}

// --- /help: built from the table, never a second hardcoded copy ---

export function helpMessages(lang = "en") {
  const parts = [t("help.intro", lang)];
  for (const group of GROUP_ORDER) {
    const entries = COMMANDS.filter((c) => c.group === group);
    if (entries.length === 0) continue;
    const lines = [`${groupName(group, lang)}:`];
    for (const cmd of entries) {
      const text = commandText(cmd, lang);
      lines.push(`/${cmd.name} - ${text.short}`);
      lines.push(`  ${t("label.usage", lang)} ${escapeHtml(cmd.usage)}`);
      lines.push(`  ${t("label.example", lang)} ${escapeHtml(cmd.example)}`);
    }
    parts.push(lines.join("\n"));
  }
  parts.push(`${t("help.tips", lang)}\n\n${COINGECKO_FOOTER}`);
  return packMessages(parts);
}

export function helpForCommand(name, lang = "en") {
  const cmd = getCommand(name);
  if (!cmd) {
    return t("unknown.command", lang, { cmd: name });
  }
  const text = commandText(cmd, lang);
  const lines = [
    `/${cmd.name}`,
    text.long,
    `${t("label.usage", lang)} ${escapeHtml(cmd.usage)}`,
    `${t("label.example", lang)} ${escapeHtml(cmd.example)}`,
    `${t("label.data", lang)} ${escapeHtml(cmd.endpoint)}`,
    "",
    FOOTER,
  ];
  return lines.join("\n");
}

const MAX_MESSAGE_LENGTH = 4000;

// Sections are packed into as few messages as fit: consecutive parts
// are joined with a blank line while the total stays under the limit.
// A single part that is too long on its own is split on newlines,
// never in the middle of a line.
export function packMessages(parts) {
  const messages = [];
  let current = "";
  const flush = () => {
    if (current) messages.push(current);
    current = "";
  };
  const addLine = (line) => {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > MAX_MESSAGE_LENGTH) {
      flush();
      current = line;
    } else {
      current = candidate;
    }
  };
  for (const part of parts) {
    const candidate = current ? `${current}\n\n${part}` : part;
    if (candidate.length <= MAX_MESSAGE_LENGTH) {
      current = candidate;
      continue;
    }
    flush();
    if (part.length <= MAX_MESSAGE_LENGTH) {
      current = part;
    } else {
      for (const line of part.split("\n")) addLine(line);
    }
  }
  flush();
  return messages;
}

// --- Dispatcher ---

// ctx is { lang, chatId }. /start, /help, and /check are handled by
// bot.js; every other table entry runs its handler here. Unknown slash
// commands answer short, never with a stack trace.
export async function dispatchCommand(name, args, ctx = {}) {
  const lang = langOf(ctx);
  const cmd = getCommand(name);
  if (!cmd) {
    return t("unknown.command", lang, { cmd: name });
  }
  if (!cmd.handler) return null;
  try {
    return await cmd.handler(args, cmd, ctx);
  } catch (error) {
    return t("command.failed", lang, { command: name, error: error.message });
  }
}

// The menu is global, not per chat, so its descriptions stay English.
export function menuCommands() {
  return COMMANDS.map((cmd) => ({
    command: cmd.name,
    description: cmd.short,
  }));
}

// Registers the menu with Telegram. Takes the bot token (never
// logged), posts setMyCommands, returns { ok, count } or { ok, error }.
export async function registerCommands(botToken) {
  const commands = menuCommands();
  const url = `https://api.telegram.org/bot${botToken}/setMyCommands`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commands }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Telegram ${response.status}: ${body.slice(0, 200)}`);
    }
    return { ok: true, count: commands.length };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}
