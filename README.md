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
  CoinGecko megafilter, enriched with token info and top holders. Each
  coin in the brief is one card: contract address, price, 24h change,
  market cap (or FDV when the market cap is missing), liquidity, a
  GeckoTerminal pool link, then a 3-sentence verdict. Cards are
  separated by one blank line.
- Telegram bot: /start, /help, and /check <solana-token-address> for an
  on-demand due-diligence memo in the chat (`npm run bot`, or
  `npm run bot:once` for one poll round from a 1-minute cron).
- Chat mode: no slash needed. Paste a token address, name a token, or
  ask for the rising tokens ("give me accurate data on the tokens going
  up") and the bot answers from live CoinGecko data. The bot never gives
  buy advice and never predicts prices.
- `/check` memo: the same memo from the command line
  (`node src/check.js <address>`).
- Mover watch ("Why did it move?") is a stretch goal, not built yet.

## Setup

Requirements: Node.js 18 or newer. No dependencies to install.

```bash
cp .env.example .env
# Fill in your own keys in .env. Never commit .env.
npm run scout:dry   # print one brief to the console, no Telegram send
npm run scout       # send the daily brief to Telegram
npm run bot         # answer /start, /help, /check in Telegram (long polling)
npm run bot:once    # process pending updates once, then exit (cron mode)
node src/check.js <solana-token-address>
npm run test:chat   # simulated chat turns, printed to the console
```

## Run 24/7 on a VPS

Copy the project to the server, fill in `.env` (mode 600), and run the
bot as a user service so it restarts itself and survives reboots:

```bash
# on the server, in ~/longtail-scout
mkdir -p ~/.config/systemd/user
# write ~/.config/systemd/user/longtail-scout.service with:
#   WorkingDirectory=/home/ubuntu/longtail-scout
#   ExecStart=/usr/bin/node src/bot.js
#   EnvironmentFile=/home/ubuntu/longtail-scout/.env
#   Restart=always
systemctl --user daemon-reload
systemctl --user enable --now longtail-scout.service
# daily brief, 09:00 Asia/Jakarta
# crontab: TZ=Asia/Jakarta, then
# 0 9 * * * cd ~/longtail-scout && /usr/bin/node src/scout.js >> ~/longtail-scout/logs/scout-cron.log 2>&1
```

## How CoinGecko API is used

CoinGecko data drives the product. Every figure in the brief comes from
these endpoints (Pro API, Analyst plan and above):

- `GET /onchain/pools/megafilter` — server-side screening of new Solana
  pools (age, reserve, volume, sort by creation time). The chat gainers
  answer reuses it with `sort=h24_price_change_percentage_desc`, a
  reserve floor and ceiling, and a 24h volume floor, plus a client-side
  sanity cap that drops absurd 24h prints (first-trade artifacts on
  newborn pools) and pools with almost no trades.
- `GET /onchain/networks/solana/new_pools` — new pools feed, last 48 hours
  (fallback when the megafilter is unavailable).
- `GET /onchain/networks/solana/tokens/{address}` — token market data
  (price, market cap, FDV, volume, price change).
- `GET /onchain/networks/solana/tokens/{address}/info` — security flags:
  mint authority, freeze authority, honeypot flag, GT score, developer
  holding, holder distribution.
- `GET /onchain/networks/solana/tokens/{address}/top_holders` — top
  holders, used to drop pools with concentrated holders.
- `GET /onchain/search/pools` — pool search by token name or symbol, used
  by chat mode when the user names a token instead of pasting an address.
- `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}` — price
  history for the due-diligence memo.

A JSON log of every run is written to `logs/`, so every number in the
brief can be traced back to the data behind it.

## How Solana is used

Everything the agent watches is on Solana: new Solana liquidity pools,
Solana token addresses, Solana holder distribution. The scout only screens
the `solana` network.

## Demo

TODO: video (max 3 minutes: 90s scout, 60s /check and chat, 30s
intro/outro) and 2-4 screenshots from the bot chat.

Powered by CoinGecko
