// Memo engine shared by the CLI (src/check.js) and the Telegram bot
// (src/bot.js). Builds one due-diligence memo for a Solana token address:
// token info + token metadata (/info) + top holders, then Upstage writes
// a short memo from the data only.
import { config } from "./config.js";
import {
  getTokenInfo,
  getTokenMetadata,
  getTokenHolders,
  securityFlags,
  top10Share,
} from "./coingecko.js";
import { writeVerdict } from "./upstage.js";
import { escapeHtml } from "./telegram.js";
import { fmtPct, fmtPrice, fmtScore, fmtUsd, round1, roundSig3, roundUsd } from "./format.js";

// One line per fact, each with its own symbol, so the memo reads as a
// checklist instead of one dense paragraph. The contract sits in <code>:
// Telegram renders it monospace and a tap copies it. The verdict is
// exactly 3 sentences by prompt (trading, safety, bottom line), so each
// sentence gets its own line with the matching symbol.
function authorityLine(label, live) {
  if (live === true) return `❌ ${label}: live`;
  if (live === false) return `✅ ${label}: off`;
  return `❓ ${label}: unverified`;
}

function honeypotLine(isHoneypot) {
  if (isHoneypot === true) return "❌ Honeypot: yes";
  if (isHoneypot === false) return "✅ Honeypot: no";
  return "⚠️ Honeypot: unknown";
}

const VERDICT_MARKS = ["📊", "🛡️", "🎯"];

export function formatMemo(data, memo) {
  // The coin name links to its top GeckoTerminal pool, so tapping the
  // name opens the chart. Falls back to plain text when the pool
  // address could not be read.
  const name = escapeHtml(data.name);
  const title = data.poolAddress
    ? `<a href="https://www.geckoterminal.com/solana/pools/${escapeHtml(data.poolAddress)}">${name}</a>`
    : name;
  const lines = [
    `🔍 Due diligence: ${title} (${escapeHtml(data.symbol)})`,
    `📋 Contract: <code>${escapeHtml(data.address)}</code>`,
    `💰 Price: ${fmtPrice(data.price_usd)}`,
    `💎 MC: ${fmtUsd(data.market_cap_usd)}`,
    `📊 24h volume: ${fmtUsd(data.volume_24h_usd)}`,
    `👥 Top-10 holders: ${fmtPct(data.top10_share_pct)}`,
    authorityLine("Mint authority", data.mint_authority_live),
    authorityLine("Freeze authority", data.freeze_authority_live),
    honeypotLine(data.is_honeypot),
    `⭐ GT score: ${fmtScore(data.gt_score)}`,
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
  lines.push("Powered by CoinGecko");
  return lines.join("\n");
}

export async function buildCheckMemo(address) {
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

  let memo = "";
  if (config.upstageApiKey) {
    memo = await writeVerdict({
      title: `Due-diligence memo for ${data.name} (${address})`,
      data,
    });
  }

  return formatMemo(data, memo);
}
