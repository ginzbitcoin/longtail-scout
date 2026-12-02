// One coin card, shared by the daily brief (src/scout.js) and the
// short-card fallback in the shared pool-list renderer (src/memo.js).
// Same fields, same symbols, same blank-line separation between cards.
// The card never invents a figure: a missing market cap renders as
// "no data", and the FDV is used only when the market cap is missing,
// labeled as FDV.
import { fmtPct, fmtPrice, fmtUsd } from "./format.js";
import { escapeHtml } from "./telegram.js";
import { t } from "./i18n.js";

export function coinCard(item, lang = "en") {
  const hasMc = item.marketCapUsd !== null && item.marketCapUsd !== undefined;
  const mcValue = hasMc ? item.marketCapUsd : (item.fdvUsd ?? null);
  const mcLabel = hasMc
    ? t("card.mcap", lang)
    : item.fdvUsd !== null && item.fdvUsd !== undefined
      ? t("card.fdv", lang)
      : t("card.mcap", lang);
  const lines = [
    `🔍 ${escapeHtml(item.name)}: <code>${escapeHtml(item.tokenAddress)}</code>`,
    `💰 ${t("card.price", lang)}: ${fmtPrice(item.priceUsd, lang)}`,
    `📈 ${t("card.change24h", lang)}: ${fmtPct(item.priceChange24hPct, lang)}`,
    `💎 ${mcLabel}: ${fmtUsd(mcValue, lang)}`,
    `📊 ${t("card.liq", lang)}: ${fmtUsd(item.reserveUsd, lang)}`,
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
