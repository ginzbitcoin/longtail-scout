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
import { escapeHtml, COINGECKO_FOOTER } from "./telegram.js";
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
  const lines = [
    `🔍 ${t("memo.title", lang)}: ${title} (${escapeHtml(data.symbol)})`,
    `📋 ${t("memo.contract", lang)}: <code>${escapeHtml(data.address)}</code>`,
    `💰 ${t("memo.price", lang)}: ${fmtPrice(data.price_usd, lang)}`,
    `💎 ${t("memo.mc", lang)}: ${fmtUsd(data.market_cap_usd, lang)}`,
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
  lines.push("");
  lines.push(COINGECKO_FOOTER);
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
