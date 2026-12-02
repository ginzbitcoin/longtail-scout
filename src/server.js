// Minimal website for Longtail Scout (zero dependencies, Node.js http only).
// Serves one page and two JSON endpoints. Nothing else is served from disk:
// there is no static file route, so .env and every other file return 404.
// API keys stay server-side: the page and the API answers contain only
// token data, never a key. The Telegram bot token is not used here at all.
// Usage: npm run web (or node src/server.js), then open
// http://localhost:3000. PORT and HOST override the listen address.
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { buildCheckMemo } from "./memo.js";
import { writeVerdict } from "./llm.js";
import { round1, roundSig3, roundUsd } from "./format.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const logsDir = join(root, "logs");
const pagePath = join(root, "public", "index.html");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_PASSED = 5;

// Defense in depth: error messages from upstream APIs are sliced and
// scrubbed, so a key can never leak into an API answer even if an
// upstream error ever echoed one back.
const SECRETS = [
  config.coingeckoApiKey,
  config.llmApiKey,
  config.telegramBotToken,
].filter((value) => value && value.length >= 8);

function scrub(text) {
  let out = String(text ?? "");
  for (const secret of SECRETS) out = out.split(secret).join("[redacted]");
  return out;
}

// --- Daily brief: read from the latest scout run log in logs/ ---
// The log stores the screened items (scout.js writes one JSON log per
// run). Verdicts are not in the log, so they are written on demand with
// the same data shape scout.js uses, then cached in memory per log run
// so a second page load costs no extra LLM call.

function latestScoutLog() {
  if (!existsSync(logsDir)) return null;
  const files = readdirSync(logsDir)
    .filter((name) => /^scout-\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
    .reverse();
  if (files.length === 0) return null;
  try {
    return JSON.parse(readFileSync(join(logsDir, files[0]), "utf8"));
  } catch {
    return null;
  }
}

// Same ranking rule as the Telegram brief (src/scout.js): pools with
// confirmed flags outrank ones with only unknowns, then by 24h trades.
const verifiedCount = (item) =>
  (item.mintAuthorityLive !== null ? 1 : 0) +
  (item.freezeAuthorityLive !== null ? 1 : 0) +
  (item.top10Share !== null ? 1 : 0) +
  (item.isHoneypot !== null ? 1 : 0);

const verdictCache = new Map();

async function briefJson() {
  const log = latestScoutLog();
  if (!log || !Array.isArray(log.items) || log.items.length === 0) {
    return {
      at: null,
      counts: null,
      coins: [],
      note: "No scout run yet. Run npm run scout:dry once to generate the daily brief.",
    };
  }
  const items = log.items;
  const passed = items.filter((i) => (i.dropped || []).length === 0);
  const dropped = items.filter((i) => (i.dropped || []).length > 0);
  const review = items.filter(
    (i) => (i.dropped || []).length === 0 && (i.review || []).length > 0,
  );
  const ranked = [...passed].sort(
    (a, b) =>
      verifiedCount(b) - verifiedCount(a) ||
      (b.txns24h ?? 0) - (a.txns24h ?? 0),
  );
  const coins = [];
  for (const item of ranked.slice(0, MAX_PASSED)) {
    let verdict = "";
    if (config.llmApiKey) {
      const cacheKey = `${log.at}:${item.tokenAddress}`;
      if (verdictCache.has(cacheKey)) {
        verdict = verdictCache.get(cacheKey);
      } else {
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
            lang: "en",
          });
        } catch {
          verdict = "";
        }
        verdictCache.set(cacheKey, verdict);
      }
    }
    coins.push({
      name: item.name ?? "unknown",
      tokenAddress: item.tokenAddress,
      poolAddress: item.poolAddress,
      priceUsd: roundSig3(item.priceUsd),
      priceChange24hPct: round1(item.priceChange24hPct),
      marketCapUsd: roundUsd(item.marketCapUsd),
      fdvUsd: roundUsd(item.fdvUsd),
      reserveUsd: roundUsd(item.reserveUsd),
      volume24hUsd: roundUsd(item.volume24hUsd),
      txns24h: item.txns24h ?? null,
      mintAuthorityLive: item.mintAuthorityLive ?? null,
      freezeAuthorityLive: item.freezeAuthorityLive ?? null,
      isHoneypot: item.isHoneypot ?? null,
      gtScore: round1(item.gtScore),
      top10Share: round1(item.top10Share),
      verdict,
    });
  }
  return {
    at: log.at ?? null,
    counts: {
      total: items.length,
      passed: passed.length,
      dropped: dropped.length,
      review: review.length,
    },
    coins,
    note: null,
  };
}

// --- Token check: reuse the memo engine (src/memo.js) ---
// buildCheckMemo returns the same formatted memo /check sends on
// Telegram. The page gets it two ways: plain text, and HTML with the
// memo's own <code> and pool-link tags. Every dynamic value in that
// HTML is escaped by memo.js (escapeHtml), so it is safe to render.

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function checkJson(address) {
  const memo = await buildCheckMemo(address, "en");
  const plain = memo
    .replaceAll(/<\/?code>/g, "")
    .replaceAll(/<a\b[^>]*>/g, "")
    .replaceAll(/<\/a>/g, "");
  return { address, memo: plain, memoHtml: memo.replaceAll("\n", "<br>") };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

// Fails fast when the page file is missing, instead of serving 500s.
const page = readFileSync(pagePath, "utf8");

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed. Use GET." });
      return;
    }
    if (url.pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(page),
      });
      res.end(page);
      return;
    }
    if (url.pathname === "/api/brief") {
      sendJson(res, 200, await briefJson());
      return;
    }
    if (url.pathname === "/api/check") {
      const address = (url.searchParams.get("address") ?? "").trim();
      if (!address) {
        sendJson(res, 400, {
          error:
            "Missing address query parameter. Use /api/check?address=<solana-token-address>.",
        });
        return;
      }
      if (!ADDRESS_RE.test(address)) {
        sendJson(res, 400, {
          error: "Not a Solana token address. Paste a base58 token address.",
        });
        return;
      }
      try {
        sendJson(res, 200, await checkJson(address));
      } catch (error) {
        sendJson(res, 502, {
          error: `Check failed: ${scrub(error.message).slice(0, 200)}`,
        });
      }
      return;
    }
    sendJson(res, 404, { error: "Not found." });
  } catch (error) {
    sendJson(res, 500, {
      error: `Server error: ${scrub(error.message).slice(0, 200)}`,
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Longtail Scout website on http://${HOST}:${PORT}`);
});
