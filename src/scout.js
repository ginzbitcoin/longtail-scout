// Daily new-pool scout (Blueprint 1, the core of Blueprint 4).
// 1. Fetch new Solana pools via the megafilter (last 24h, min $10k reserve).
// 2. Enrich each pool with token metadata (/info) + top holders.
// 3. Drop obvious risks: live mint authority, live freeze authority,
//    honeypot flag, thin liquidity, concentrated holders, no trades.
//    A flag that cannot be read is "unknown": the pool is NOT silently
//    passed as clean, it goes to a separate review list. Holder data lags
//    for tokens created minutes ago (top_holders can return empty).
// 4. An LLM writes a short verdict per passing pool from the data only.
// 5. Post the brief to Telegram, or print it in dry-run mode.
// A JSON log of every run is written to logs/ so every figure in the
// brief can be traced back to the data behind it.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import {
  megafilterPools,
  getTokenMetadata,
  getTokenHolders,
  securityFlags,
  top10Share,
} from "./coingecko.js";
import { writeVerdict } from "./llm.js";
import { sendMessage, escapeHtml, COINGECKO_FOOTER } from "./telegram.js";
import { round1, roundSig3, roundUsd } from "./format.js";
import { coinCard } from "./cards.js";
import { getLanguage, t } from "./i18n.js";

// Diagnostic drop reasons, rendered in the brief's language. Reasons
// that carry a dynamic error suffix ("... unreadable: <error>") have no
// translation and fall back to the English string.
const REASON_ID = {
  "no base token address": "tidak ada alamat base token",
  "live mint authority": "otoritas mint aktif",
  "live freeze authority": "otoritas freeze aktif",
  "honeypot flag": "flag honeypot",
  "thin liquidity": "likuiditas tipis",
  "concentrated holders": "pemegang terkonsentrasi",
  "no trades": "tidak ada trade",
  "mint authority unverified": "otoritas mint belum terverifikasi",
  "freeze authority unverified": "otoritas freeze belum terverifikasi",
  "holder share unverified": "pangsa holder belum terverifikasi",
  "honeypot status unknown": "status honeypot tidak diketahui",
};

function reasonText(reason, lang) {
  if (lang === "id") return REASON_ID[reason] ?? reason;
  return reason;
}

const MAX_POOLS = 20;
const MAX_PASSED = 5;
const RESERVE_USD_MIN = 10000;
const TOP10_SHARE_MAX = 50;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function baseTokenAddress(pool) {
  const rel = pool?.relationships?.base_token?.data?.id ?? "";
  if (typeof rel === "string" && rel.startsWith("solana_")) {
    return rel.slice("solana_".length);
  }
  return pool?.attributes?.base_token_address ?? null;
}

function poolReserveUsd(pool) {
  const a = pool?.attributes ?? {};
  const value = Number(a.reserve_in_usd ?? NaN);
  return Number.isFinite(value) ? value : null;
}

function poolTxns24h(pool) {
  const a = pool?.attributes ?? {};
  const txns = a.transactions?.h24;
  if (!txns) return null;
  return Number(txns.buys ?? 0) + Number(txns.sells ?? 0);
}

async function enrich(pool) {
  const address = baseTokenAddress(pool);
  const attributes = pool?.attributes ?? {};
  const item = {
    poolAddress: attributes.address ?? null,
    tokenAddress: address,
    name: attributes.name ?? "unknown",
    reserveUsd: poolReserveUsd(pool),
    txns24h: poolTxns24h(pool),
    priceUsd: attributes.base_token_price_usd ?? null,
    volume24hUsd: attributes.volume_usd?.h24 ?? null,
    priceChange24hPct: attributes.price_change_percentage?.h24 ?? null,
    marketCapUsd: attributes.market_cap_usd ?? null,
    fdvUsd: attributes.fdv_usd ?? null,
    mintAuthorityLive: null,
    freezeAuthorityLive: null,
    isHoneypot: null,
    gtScore: null,
    developerHoldingPercentage: null,
    top10Share: null,
    dropped: [],
    review: [],
  };
  if (!address) {
    item.dropped.push("no base token address");
    return item;
  }
  try {
    const metadata = await getTokenMetadata(address);
    const flags = securityFlags(metadata);
    item.mintAuthorityLive = flags.mintAuthorityLive;
    item.freezeAuthorityLive = flags.freezeAuthorityLive;
    item.isHoneypot = flags.isHoneypot;
    item.gtScore = flags.gtScore;
    item.developerHoldingPercentage = flags.developerHoldingPercentage;
    if (flags.distributionTop10 !== null) {
      item.top10Share = Number(flags.distributionTop10);
    }
  } catch (error) {
    item.review.push(`token metadata unreadable: ${error.message.slice(0, 80)}`);
  }
  try {
    const holders = await getTokenHolders(address);
    const share = top10Share(holders);
    if (share !== null) item.top10Share = share;
  } catch (error) {
    item.review.push(`holders unreadable: ${error.message.slice(0, 80)}`);
  }
  if (item.mintAuthorityLive === true) item.dropped.push("live mint authority");
  if (item.freezeAuthorityLive === true) {
    item.dropped.push("live freeze authority");
  }
  if (item.isHoneypot === true) item.dropped.push("honeypot flag");
  if (item.reserveUsd !== null && item.reserveUsd < RESERVE_USD_MIN) {
    item.dropped.push("thin liquidity");
  }
  if (item.top10Share !== null && item.top10Share > TOP10_SHARE_MAX) {
    item.dropped.push("concentrated holders");
  }
  if (item.txns24h === 0) item.dropped.push("no trades");
  if (item.mintAuthorityLive === null) {
    item.review.push("mint authority unverified");
  }
  if (item.freezeAuthorityLive === null) {
    item.review.push("freeze authority unverified");
  }
  if (item.top10Share === null) item.review.push("holder share unverified");
  if (item.isHoneypot === null) item.review.push("honeypot status unknown");
  return item;
}

async function main() {
  // The brief renders in the stored language of its target chat
  // (TELEGRAM_CHAT_ID), English by default.
  const lang = getLanguage(config.telegramChatId);
  const payload = await megafilterPools({
    page: 1,
    poolCreatedHourMax: 24,
    reserveInUsdMin: RESERVE_USD_MIN,
    sort: "pool_created_at_desc",
  });
  const pools = (payload?.data ?? []).slice(0, MAX_POOLS);
  const items = [];
  for (const pool of pools) items.push(await enrich(pool));
  const passed = items.filter((i) => i.dropped.length === 0);
  const dropped = items.filter((i) => i.dropped.length > 0);
  const review = items.filter(
    (i) => i.dropped.length === 0 && i.review.length > 0,
  );

  // Rank the top 5 by verified data first: a pool with confirmed flags
  // outranks one with only unknowns, then by 24h transactions.
  const verifiedCount = (item) =>
    (item.mintAuthorityLive !== null ? 1 : 0) +
    (item.freezeAuthorityLive !== null ? 1 : 0) +
    (item.top10Share !== null ? 1 : 0) +
    (item.isHoneypot !== null ? 1 : 0);
  const ranked = [...passed].sort(
    (a, b) =>
      verifiedCount(b) - verifiedCount(a) ||
      (b.txns24h ?? 0) - (a.txns24h ?? 0),
  );
  const blocks = [];
  const shown = ranked.slice(0, MAX_PASSED);
  for (const item of shown) {
    let verdict = "";
    if (config.llmApiKey) {
      try {
        verdict = await writeVerdict({
          title: `Pool ${item.name} (${item.tokenAddress})`,
          data: {
            reserve_usd: roundUsd(item.reserveUsd),
            volume_24h_usd: roundUsd(item.volume24hUsd),
            price_usd: roundSig3(item.priceUsd),
            txns_24h: item.txns24h,
            top10_share_pct: round1(item.top10Share),
            mint_authority_live: item.mintAuthorityLive,
            freeze_authority_live: item.freezeAuthorityLive,
            is_honeypot: item.isHoneypot,
            gt_score: round1(item.gtScore),
            developer_holding_pct: round1(item.developerHoldingPercentage),
          },
          lang,
        });
      } catch (error) {
        verdict = t("scout.verdictUnavailable", lang, {
          error: error.message.slice(0, 80),
        });
      }
    }
    // One card per coin: contract, price, 24h change, market cap (or
    // FDV when the market cap is missing), liquidity, pool link, then
    // the verdict. A blank line separates one coin from the next.
    // The verdict is model text: escape it, or one stray "<" breaks
    // the whole send under parse_mode HTML.
    const block = coinCard(item, lang);
    if (verdict) block.push(escapeHtml(verdict));
    blocks.push(block);
  }
  const lines = [t("scout.header", lang), ""];
  for (const block of blocks) {
    if (lines.length > 2) lines.push("");
    lines.push(...block);
  }
  lines.push("");
  lines.push(
    t("scout.screened", lang, {
      total: items.length,
      passed: passed.length,
      dropped: dropped.length,
      review: review.length,
    }),
  );
  if (dropped.length > 0) {
    const reasons = {};
    for (const item of dropped) {
      for (const reason of item.dropped) reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
    lines.push(
      t("scout.dropped", lang, {
        reasons: Object.entries(reasons)
          .map(([r, n]) => `${reasonText(r, lang)} (${n})`)
          .join(", "),
      }),
    );
  }
  lines.push(COINGECKO_FOOTER);

  const brief = lines.join("\n");
  const stamp = new Date().toISOString().slice(0, 10);
  mkdirSync(join(root, "logs"), { recursive: true });
  writeFileSync(
    join(root, "logs", `scout-${stamp}.json`),
    JSON.stringify({ at: new Date().toISOString(), items }, null, 2),
  );

  if (config.dryRun || !config.telegramBotToken || !config.telegramChatId) {
    // Console only: strip the <code> tags Telegram would render.
    console.log(brief.replaceAll(/<\/?code>/g, ""));
    return;
  }
  await sendMessage({
    botToken: config.telegramBotToken,
    chatId: config.telegramChatId,
    text: brief,
  });
  console.log("Brief sent to Telegram.");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
