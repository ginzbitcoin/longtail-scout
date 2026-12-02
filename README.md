# Longtail Scout

A new-pool scout agent for Solana. It screens new pools via the CoinGecko
onchain API, drops pools with live mint authority, thin liquidity, or
concentrated holders, and posts a short daily brief with reasons to
Telegram. Upstage (Solar) writes each verdict in plain language, every
figure linked to the data.

Built for the **Long Tail hackathon** (CoinGecko API x Superteam, AI Agents
track), 1-15 Dec 2026.

## Features

- Daily scout: new Solana pools from the last 24 hours, screened by the
  CoinGecko megafilter, enriched with token info and top holders.
- `/check` memo: on-demand due-diligence for one Solana token address
  (`node src/check.js <address>`).
- Mover watch ("Why did it move?") is a stretch goal, not built yet.

## Setup

Requirements: Node.js 18 or newer. No dependencies to install.

```bash
cp .env.example .env
# Fill in your own keys in .env. Never commit .env.
npm run scout:dry   # print one brief to the console, no Telegram send
npm run scout       # send the daily brief to Telegram
node src/check.js <solana-token-address>
```

## How CoinGecko API is used

CoinGecko data drives the product. Every figure in the brief comes from
these endpoints (Pro API, Analyst plan and above):

- `GET /onchain/pools/megafilter` — server-side screening of new Solana
  pools (age, reserve, volume, sort by creation time).
- `GET /onchain/networks/solana/new_pools` — new pools feed, last 48 hours
  (fallback when the megafilter is unavailable).
- `GET /onchain/networks/solana/tokens/{address}` — token market data and
  security flags (mint authority, freeze authority).
- `GET /onchain/networks/solana/tokens/{address}/holders` — top holders,
  used to drop pools with concentrated holders.
- `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}` — price
  history for the due-diligence memo.

A JSON log of every run is written to `logs/`, so every number in the
brief can be traced back to the data behind it.

## How Solana is used

Everything the agent watches is on Solana: new Solana liquidity pools,
Solana token addresses, Solana holder distribution. The scout only screens
the `solana` network.

## Demo

TODO: video (max 3 minutes) and screenshots.

Powered by CoinGecko
