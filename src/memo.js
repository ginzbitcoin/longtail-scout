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
import { fmtPct, fmtPrice, fmtScore, fmtUsd, round1, roundSig3, roundUsd } from "./format.js";

export async function buildCheckMemo(address) {
  const info = await getTokenInfo(address);
  const attributes = info?.data?.attributes ?? {};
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

  const lines = [
    `Due diligence: ${data.name} (${data.symbol})`,
    `Price ${fmtPrice(data.price_usd)} | MC ${fmtUsd(data.market_cap_usd)} | 24h volume ${fmtUsd(data.volume_24h_usd)}`,
    `Top-10 holders ${fmtPct(data.top10_share_pct)} | Mint authority live: ${data.mint_authority_live ?? "unverified"} | Freeze authority live: ${data.freeze_authority_live ?? "unverified"} | Honeypot: ${data.is_honeypot ?? "unknown"} | GT score: ${fmtScore(data.gt_score)}`,
  ];
  if (memo) lines.push(memo);
  lines.push("Powered by CoinGecko");
  return lines.join("\n");
}
