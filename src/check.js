// On-demand due-diligence memo (Blueprint 2, the /check command).
// Usage: node src/check.js <solana-token-address>
// The memo engine: token info + token metadata (/info) + top holders,
// then Upstage writes a short memo from the data only.
// TODO: ticker search (resolve a ticker to an address) is not wired yet;
// pass a token address for now.
import { config } from "./config.js";
import {
  getTokenInfo,
  getTokenMetadata,
  getTokenHolders,
  securityFlags,
  top10Share,
} from "./coingecko.js";
import { writeVerdict } from "./upstage.js";

const address = process.argv[2];
if (!address) {
  console.error("Usage: node src/check.js <solana-token-address>");
  process.exit(1);
}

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
  price_usd: attributes.price_usd ?? null,
  market_cap_usd: attributes.market_cap_usd ?? null,
  fdv_usd: attributes.fdv_usd ?? null,
  volume_24h_usd: attributes.volume_usd?.h24 ?? null,
  price_change_24h_pct: attributes.price_change_percentage?.h24 ?? null,
  top10_share_pct: share,
  mint_authority_live: flags.mintAuthorityLive,
  freeze_authority_live: flags.freezeAuthorityLive,
  is_honeypot: flags.isHoneypot,
  gt_score: flags.gtScore,
  developer_holding_pct: flags.developerHoldingPercentage,
};

let memo = "";
if (config.upstageApiKey) {
  memo = await writeVerdict({
    title: `Due-diligence memo for ${data.name} (${address})`,
    data,
  });
}

console.log(`Due diligence: ${data.name} (${data.symbol})`);
console.log(`Price $${data.price_usd ?? "no data"} | MC $${data.market_cap_usd ?? "no data"} | 24h volume $${data.volume_24h_usd ?? "no data"}`);
console.log(`Top-10 holders ${data.top10_share_pct ?? "no data"}% | Mint authority live: ${data.mint_authority_live ?? "unverified"} | Freeze authority live: ${data.freeze_authority_live ?? "unverified"} | Honeypot: ${data.is_honeypot ?? "unknown"} | GT score: ${data.gt_score ?? "no data"}`);
if (memo) console.log(memo);
console.log("Powered by CoinGecko");
