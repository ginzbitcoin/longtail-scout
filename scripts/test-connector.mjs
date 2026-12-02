// Smoke test for the CoinGecko connector. Needs COINGECKO_API_KEY in .env.
// Prints one line per endpoint: ok + a small sample. Never prints the key.
import {
  getNewPoolsSolana,
  megafilterPools,
  getTokenInfo,
  getTokenMetadata,
  getTokenHolders,
} from "../src/coingecko.js";

const results = [];

function baseTokenAddress(pool) {
  const rel = pool?.relationships?.base_token?.data?.id ?? "";
  if (typeof rel === "string" && rel.startsWith("solana_")) {
    return rel.slice("solana_".length);
  }
  return pool?.attributes?.base_token_address ?? null;
}

const pools = await getNewPoolsSolana({ page: 1 }).catch((error) => {
  results.push(["new_pools solana", "FAIL", error.message.slice(0, 120)]);
  return null;
});
if (pools) {
  results.push([
    "new_pools solana",
    "ok",
    `items=${(pools.data ?? []).length}`,
  ]);
}

try {
  const mega = await megafilterPools({
    page: 1,
    poolCreatedHourMax: 24,
    reserveInUsdMin: 10000,
  });
  const reserves = (mega.data ?? []).map(
    (p) => p?.attributes?.reserve_in_usd ?? 0,
  );
  const minReserve = reserves.length > 0 ? Math.min(...reserves) : 0;
  results.push([
    "megafilter solana 24h",
    "ok",
    `items=${(mega.data ?? []).length} min_reserve=${minReserve}`,
  ]);
} catch (error) {
  results.push(["megafilter solana 24h", "FAIL", error.message.slice(0, 120)]);
}

const first = pools?.data?.[0];
const address = first ? baseTokenAddress(first) : null;
if (address) {
  try {
    const info = await getTokenInfo(address);
    results.push([
      `token_info ${address.slice(0, 8)}...`,
      "ok",
      `name=${info?.data?.attributes?.name ?? "?"}`,
    ]);
  } catch (error) {
    results.push([
      `token_info ${address.slice(0, 8)}...`,
      "FAIL",
      error.message.slice(0, 120),
    ]);
  }
  try {
    const meta = await getTokenMetadata(address);
    const a = meta?.data?.attributes ?? {};
    results.push([
      `token_metadata ${address.slice(0, 8)}...`,
      "ok",
      `mint=${a.mint_authority} freeze=${a.freeze_authority} honeypot=${a.is_honeypot}`,
    ]);
  } catch (error) {
    results.push([
      `token_metadata ${address.slice(0, 8)}...`,
      "FAIL",
      error.message.slice(0, 120),
    ]);
  }
  try {
    const holders = await getTokenHolders(address);
    const list = holders?.data?.attributes?.holders ?? [];
    results.push([
      `token_holders ${address.slice(0, 8)}...`,
      "ok",
      `holders=${list.length}`,
    ]);
  } catch (error) {
    results.push([
      `token_holders ${address.slice(0, 8)}...`,
      "FAIL",
      error.message.slice(0, 120),
    ]);
  }
} else {
  results.push(["token_info", "SKIP", "no token address in new-pools response"]);
  results.push(["token_metadata", "SKIP", "no token address in new-pools response"]);
  results.push(["token_holders", "SKIP", "no token address in new-pools response"]);
}

for (const [name, status, detail] of results) {
  console.log(`${status} ${name} ${detail}`);
}
if (results.some((r) => r[1] === "FAIL")) process.exit(1);
