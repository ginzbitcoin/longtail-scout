// CoinGecko Pro API client (Analyst plan and above).
// Base: https://pro-api.coingecko.com/api/v3
// Auth: x-cg-pro-api-key header. The key comes from COINGECKO_API_KEY
// (see .env.example). It is never logged.
// Endpoints verified LIVE on 2 Dec 2026 with the hackathon Analyst key:
//   GET /onchain/pools/megafilter (Analyst+)
//   GET /onchain/networks/solana/new_pools (48h window)
//   GET /onchain/networks/solana/tokens/{address}
//   GET /onchain/networks/solana/tokens/{address}/info (security metadata)
//   GET /onchain/networks/solana/tokens/{address}/top_holders
//   GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}
// Live corrections (2 Dec 2026):
// - Megafilter uses the ORIGINAL parameter names (reserve_in_usd_min,
//   h24_volume_usd_min, pool_created_hour_min/max). The renamed forms on
//   the 23 Nov 2026 docs page (reserve_usd_min, volume_24h_usd_min,
//   pool_age_min/max) are IGNORED by the live API: both renames returned
//   pools with reserve 0.0. With reserve_in_usd_min=10000 every pool in
//   the batch was >= $10k (min $110,580).
// - Mint/freeze authority do NOT come from Token Info. They come from the
//   /info endpoint (mint_authority / freeze_authority, "yes" or "no").
// - Top holders live at /top_holders (not /holders, which 404s). The
//   list is data.attributes.holders[], percentage is a string. For a
//   token created minutes ago the list can be EMPTY: holder data lags
//   (Beta). Treat empty as unknown, never as clean.
import { config } from "./config.js";

const BASE = "https://pro-api.coingecko.com/api/v3";
const MAX_RETRIES = 2;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(path, params = {}) {
  const url = new URL(BASE + path);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const response = await fetch(url, {
      headers: {
        "x-cg-pro-api-key": config.coingeckoApiKey,
        Accept: "application/json",
      },
    });
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after") || "60");
      lastError = new Error(
        `CoinGecko rate limit (429). Retry after ${retryAfter}s.`,
      );
      if (attempt < MAX_RETRIES) {
        await sleep(Math.min(retryAfter, 60) * 1000);
        continue;
      }
      throw lastError;
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `CoinGecko ${response.status} on ${path}: ${body.slice(0, 200)}`,
      );
    }
    return response.json();
  }
  throw lastError;
}

// New pools on Solana, latest first. The feed covers the last 48 hours.
// Docs: /onchain/networks/{network}/new_pools
export async function getNewPoolsSolana({ page = 1 } = {}) {
  return request("/onchain/networks/solana/new_pools", { page });
}

// Megafilter: server-side pool screening across networks and DEXs.
// Analyst plan and above. Live parameter names (verified 2 Dec 2026):
// networks, sort (pool_created_at_desc), pool_created_hour_min/max
// (hours), reserve_in_usd_min/max, h24_volume_usd_min/max,
// fdv_usd_min/max.
// checks=no_honeypot was tested live 2 Dec 2026 and is NOT used: it
// returns 0 pools for the last-24h window, because new pools carry
// honeypot status "unknown" and the check drops unknowns too. The
// scout drops only a confirmed honeypot flag instead.
export async function megafilterPools({
  page = 1,
  networks = "solana",
  sort = "pool_created_at_desc",
  poolCreatedHourMin,
  poolCreatedHourMax,
  reserveInUsdMin,
  reserveInUsdMax,
  h24VolumeUsdMin,
  h24VolumeUsdMax,
  fdvUsdMin,
} = {}) {
  return request("/onchain/pools/megafilter", {
    page,
    networks,
    sort,
    pool_created_hour_min: poolCreatedHourMin,
    pool_created_hour_max: poolCreatedHourMax,
    reserve_in_usd_min: reserveInUsdMin,
    reserve_in_usd_max: reserveInUsdMax,
    h24_volume_usd_min: h24VolumeUsdMin,
    h24_volume_usd_max: h24VolumeUsdMax,
    fdv_usd_min: fdvUsdMin,
  });
}

// Token search by name or symbol (GeckoTerminal search).
// Docs: /onchain/search/pools
export async function searchPools(query, { network = "solana" } = {}) {
  return request("/onchain/search/pools", { query, network });
}

// Top rising Solana pools: server-side sort by 24h price change, with
// floors that keep the list honest (real reserve, real 24h volume).
// The sanity cap for absurd 24h prints lives in src/chat.js, not here.
export async function topGainersPools({
  page = 1,
  poolCreatedHourMax = 24,
  reserveInUsdMin = 10000,
  reserveInUsdMax = 10000000,
  h24VolumeUsdMin = 10000,
} = {}) {
  return megafilterPools({
    page,
    sort: "h24_price_change_percentage_desc",
    poolCreatedHourMax,
    reserveInUsdMin,
    reserveInUsdMax,
    h24VolumeUsdMin,
  });
}

// Token market data for one Solana token address.
// Docs: /onchain/networks/{network}/tokens/{address}, include=top_pools.
export async function getTokenInfo(address, { include = "top_pools" } = {}) {
  return request(`/onchain/networks/solana/tokens/${address}`, { include });
}

// Token security metadata: mint authority, freeze authority, honeypot flag,
// GT score, developer holding, holder distribution. Values are strings:
// mint_authority / freeze_authority are "yes" or "no"; is_honeypot can be
// "unknown" for very new tokens.
// Docs: /onchain/networks/{network}/tokens/{address}/info
export async function getTokenMetadata(address) {
  return request(`/onchain/networks/solana/tokens/${address}/info`);
}

// Top holders for one Solana token address.
// Docs: /onchain/networks/{network}/tokens/{address}/top_holders
// holders=max returns up to 40 for Solana (default 10). The list is
// data.attributes.holders[], each with rank, address, percentage (string).
export async function getTokenHolders(address, { holders = "max" } = {}) {
  return request(`/onchain/networks/solana/tokens/${address}/top_holders`, {
    holders,
  });
}

// OHLCV candles for one pool. Timeframe: second, minute, hour, day.
// Response rows: [timestamp, open, high, low, close, volume].
export async function getPoolOhlcv(
  poolAddress,
  { timeframe = "hour", aggregate = 1, limit = 24, currency = "usd" } = {},
) {
  return request(
    `/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}`,
    { aggregate, limit, currency },
  );
}

// Reads security flags from a /info payload. "no" means revoked/absent
// (not live), "yes" means live, anything else is unknown.
export function securityFlags(metadata) {
  const attributes = metadata?.data?.attributes ?? {};
  const readAuthority = (value) => {
    if (value === "no" || value === false) return false;
    if (value === "yes" || value === true) return true;
    return null;
  };
  const honeypot = attributes.is_honeypot;
  return {
    mintAuthorityLive: readAuthority(attributes.mint_authority),
    freezeAuthorityLive: readAuthority(attributes.freeze_authority),
    isHoneypot:
      honeypot === true || honeypot === "yes"
        ? true
        : honeypot === false || honeypot === "no"
          ? false
          : null,
    gtScore: attributes.gt_score ?? null,
    developerHoldingPercentage:
      attributes.developer_holding_percentage ?? null,
    distributionTop10:
      attributes.holders?.distribution_percentage?.top_10 ?? null,
  };
}

// Top-10 holder share from a /top_holders payload. Returns null when the
// list is empty or a percentage is missing.
export function top10Share(holdersPayload) {
  const holders = holdersPayload?.data?.attributes?.holders ?? [];
  if (!Array.isArray(holders) || holders.length === 0) return null;
  let sum = 0;
  for (const holder of holders.slice(0, 10)) {
    const pct = Number(holder?.percentage);
    if (!Number.isFinite(pct)) return null;
    sum += pct;
  }
  return sum;
}
