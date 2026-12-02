// One coin card, shared by the daily brief (src/scout.js) and the
// chat gainers answer (src/chat.js). Same fields, same symbols, same
// blank-line separation between cards. The card never invents a figure:
// a missing market cap renders as "no data", and the FDV is used only
// when the market cap is missing, labeled as FDV.
import { fmtPct, fmtPrice, fmtUsd } from "./format.js";
import { escapeHtml } from "./telegram.js";

export function coinCard(item) {
  const hasMc = item.marketCapUsd !== null && item.marketCapUsd !== undefined;
  const mcValue = hasMc ? item.marketCapUsd : (item.fdvUsd ?? null);
  const mcLabel = hasMc
    ? "M. Cap"
    : item.fdvUsd !== null && item.fdvUsd !== undefined
      ? "FDV"
      : "M. Cap";
  const lines = [
    `🔍 ${escapeHtml(item.name)}: <code>${escapeHtml(item.tokenAddress)}</code>`,
    `💰 Price: ${fmtPrice(item.priceUsd)}`,
    `📈 24h: ${fmtPct(item.priceChange24hPct)}`,
    `💎 ${mcLabel}: ${fmtUsd(mcValue)}`,
    `📊 Liq: ${fmtUsd(item.reserveUsd)}`,
  ];
  if (item.poolAddress) {
    lines.push(
      `🔗 https://www.geckoterminal.com/solana/pools/${item.poolAddress}`,
    );
  }
  return lines;
}

// Joins cards with exactly one blank line between them.
export function joinCards(cards) {
  const lines = [];
  for (const card of cards) {
    if (lines.length > 0) lines.push("");
    lines.push(...card);
  }
  return lines;
}
