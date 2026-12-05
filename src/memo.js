// Memo engine shared by the CLI (src/check.js) and the Telegram bot
// (src/bot.js). Builds one due-diligence memo for a Solana token address:
// token info + token metadata (/info) + top holders, then an LLM writes
// a short memo from the data only.
import { config } from "./config.js";
import {
  getTokenInfo,
  getTokenMetadata,
  getTokenHolders,
  securityFlags,
  top10Share,
} from "./coingecko.js";
import { writeVerdict } from "./llm.js";
import { escapeHtml } from "./telegram.js";
import { coinCard } from "./cards.js";
import { fmtPct, fmtPrice, fmtScore, fmtUsd, round1, roundSig3, roundUsd } from "./format.js";
import { t, setLastToken } from "./i18n.js";

// One line per fact, each with its own symbol, so the memo reads as a
// checklist instead of one dense paragraph. The contract sits in <code>:
// Telegram renders it monospace and a tap copies it. The verdict is
// exactly 3 sentences by prompt (trading, safety, bottom line), so each
// sentence gets its own line with the matching symbol. Labels render in
// the chat's language (lang); data values never change.
function authorityLine(label, live, lang) {
  if (live === true) return `❌ ${label}: ${t("memo.live", lang)}`;
  if (live === false) return `✅ ${label}: ${t("memo.off", lang)}`;
  return `❓ ${label}: ${t("memo.unverified", lang)}`;
}

function honeypotLine(isHoneypot, lang) {
  if (isHoneypot === true) return `❌ ${t("memo.honeypot", lang)}: ${t("memo.honeypotYes", lang)}`;
  if (isHoneypot === false) return `✅ ${t("memo.honeypot", lang)}: ${t("memo.honeypotNo", lang)}`;
  return `⚠️ ${t("memo.honeypot", lang)}: ${t("memo.honeypotUnknown", lang)}`;
}

const VERDICT_MARKS = ["📊", "🛡️", "🎯"];

export function formatMemo(data, memo, lang = "en") {
  // The coin name links to its top GeckoTerminal pool, so tapping the
  // name opens the chart. Falls back to plain text when the pool
  // address could not be read.
  const name = escapeHtml(data.name);
  const title = data.poolAddress
    ? `<a href="https://www.geckoterminal.com/solana/pools/${escapeHtml(data.poolAddress)}">${name}</a>`
    : name;
  // Market cap falls back to FDV when the market cap is missing
  // (brand-new tokens), labeled FDV, so the line still carries a
  // figure instead of "no data". Same fallback the short card uses.
  const hasMc =
    data.market_cap_usd !== null && data.market_cap_usd !== undefined;
  const mcValue = hasMc ? data.market_cap_usd : (data.fdv_usd ?? null);
  const mcLabel = hasMc
    ? t("memo.mc", lang)
    : data.fdv_usd !== null && data.fdv_usd !== undefined
      ? t("memo.fdv", lang)
      : t("memo.mc", lang);
  const lines = [
    `🔍 ${t("memo.title", lang)}: ${title} (${escapeHtml(data.symbol)})`,
    `📋 ${t("memo.contract", lang)}: <code>${escapeHtml(data.address)}</code>`,
    `💰 ${t("memo.price", lang)}: ${fmtPrice(data.price_usd, lang)}`,
    `💎 ${mcLabel}: ${fmtUsd(mcValue, lang)}`,
    `📊 ${t("memo.volume24h", lang)}: ${fmtUsd(data.volume_24h_usd, lang)}`,
    `👥 ${t("memo.top10", lang)}: ${fmtPct(data.top10_share_pct, lang)}`,
    authorityLine(t("memo.mint", lang), data.mint_authority_live, lang),
    authorityLine(t("memo.freeze", lang), data.freeze_authority_live, lang),
    honeypotLine(data.is_honeypot, lang),
    `⭐ ${t("memo.gt", lang)}: ${fmtScore(data.gt_score, lang)}`,
  ];
  if (memo) {
    const sentences = escapeHtml(memo)
      .split(/(?<=\.)\s+/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    lines.push("");
    for (const [index, sentence] of sentences.entries()) {
      lines.push(`${VERDICT_MARKS[index] ?? "💬"} ${sentence}`);
    }
  }
  return lines.join("\n");
}

export async function buildCheckMemo(address, lang = "en", opts = {}) {
  const info = await getTokenInfo(address);
  const attributes = info?.data?.attributes ?? {};
  // Top pool from the include=top_pools relationship: "solana_<pool>".
  const topPoolId =
    info?.data?.relationships?.top_pools?.data?.[0]?.id ?? "";
  const poolAddress =
    typeof topPoolId === "string" && topPoolId.startsWith("solana_")
      ? topPoolId.slice("solana_".length)
      : null;
  const metadata = await getTokenMetadata(address);
  const flags = securityFlags(metadata);
  let share = null;
  try {
    share = top10Share(await getTokenHolders(address));
  } catch {
    share = null;
  }
  if (share === null && flags.distributionTop10 !== null) {
    share = Number(flags.distributionTop10);
  }

  const data = {
    address,
    poolAddress,
    name: attributes.name ?? "unknown",
    symbol: attributes.symbol ?? "unknown",
    price_usd: roundSig3(attributes.price_usd ?? null),
    market_cap_usd: roundUsd(attributes.market_cap_usd ?? null),
    fdv_usd: roundUsd(attributes.fdv_usd ?? null),
    volume_24h_usd: roundUsd(attributes.volume_usd?.h24 ?? null),
    price_change_24h_pct: round1(attributes.price_change_percentage?.h24 ?? null),
    top10_share_pct: round1(share),
    mint_authority_live: flags.mintAuthorityLive,
    freeze_authority_live: flags.freezeAuthorityLive,
    is_honeypot: flags.isHoneypot,
    gt_score: round1(flags.gtScore),
    developer_holding_pct: round1(flags.developerHoldingPercentage),
  };

  // The user is now looking at this token: remember it for follow-up
  // questions ("is it safe?"), when the caller knows the chat.
  if (opts.chatId !== undefined && opts.chatId !== null) {
    setLastToken(opts.chatId, {
      address,
      symbol: data.symbol,
      name: data.name,
    });
  }

  let memo = "";
  if (config.llmApiKey) {
    memo = await writeVerdict({
      title: `Due-diligence memo for ${data.name} (${address})`,
      data,
      lang,
    });
  }

  return formatMemo(data, memo, lang);
}

const MAX_MESSAGE_LENGTH = 4000;

// Sections are packed into as few messages as fit: consecutive parts
// are joined with a blank line while the total stays under the limit.
// A single part that is too long on its own is split on newlines,
// never in the middle of a line. A part may be an array of lines (a
// short-card fallback): it is joined first, so cards never render
// comma-separated.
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
  for (const raw of parts) {
    const part = Array.isArray(raw) ? raw.join("\n") : raw;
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

// A megafilter/new-pools/trending pool payload turned into a card item.
// The single converter for every pool list (commands.js and chat.js
// used to mirror it).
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

// The one shared pool-list renderer: /newpools, /trendingpools,
// /megafilter, /searchpools and the chat gainers answer all render
// every pool as a full due-diligence memo, the same template as /check
// (contract, price, market cap, 24h volume, top-10 holders, mint and
// freeze authority, honeypot flag, GT score, and a 3-sentence verdict),
// not a short card. Same filter, order and top-5 count as the caller
// passes in; only the per-pool rendering lives here. One
// buildCheckMemo per pool, run concurrently so the reply takes one
// memo's time, not five. A pool whose memo cannot be built falls back
// to its short card, so it still shows up. No chatId is passed: a list
// must not overwrite the last-token follow-up context. Returns the
// packed messages (header + memos, each under the limit), which bot.js
// sends one by one. No footer here: bot.js appends exactly one
// "Powered by CoinGecko" to the whole reply at send time.
export async function poolsToMemos(pools, header, emptyText, lang) {
  const list = (pools ?? []).slice(0, 5);
  if (list.length === 0) return emptyText;
  const memos = await Promise.all(
    list.map(async (pool) => {
      const item = poolToItem(pool);
      if (!item.tokenAddress) return coinCard(item, lang).join("\n");
      try {
        return await buildCheckMemo(item.tokenAddress, lang);
      } catch {
        return coinCard(item, lang).join("\n");
      }
    }),
  );
  return packMessages([header, ...memos]);
}
