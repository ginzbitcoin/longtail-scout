# Longtail Scout

A new-pool scout agent for Solana. It screens new pools via the CoinGecko
onchain API, drops pools with live mint authority, thin liquidity, or
concentrated holders, and posts a short daily brief with reasons to
Telegram. Upstage (Solar) writes each verdict in plain language, every
figure linked to the data.

Built for the **Long Tail hackathon** (CoinGecko API x Superteam, AI Agents
track), 1-15 Dec 2026.

## Run it yourself

The code is free to use under the MIT license (see `LICENSE`). You bring
your own API keys and hosting: they are not included and not free. The
bot needs three keys and a machine to run on.

### What you need

- Node.js 18 or newer. No dependencies to install.
- A Telegram bot token, free from [@BotFather](https://t.me/BotFather)
  (send `/newbot` and follow its questions).
- A CoinGecko API key (Pro API, Analyst plan or above). The megafilter
  endpoint used by the scout needs the Analyst plan or above.
- An Upstage API key (Solar) for the plain-language verdicts and chat
  replies.
- A machine that stays on if you want the bot 24/7: any VPS or
  always-on computer. The section "Run 24/7 on a VPS" below is the
  hosting guide.

### Steps

1. Clone the repo:

   ```bash
   git clone https://github.com/ginzbitcoin/longtail-scout.git
   cd longtail-scout
   ```

2. Copy the example environment file and fill in your own keys:

   ```bash
   cp .env.example .env
   ```

   Never commit `.env`. It holds your keys.

   - `COINGECKO_API_KEY`: your CoinGecko Pro API key, from the
     CoinGecko dashboard (API section).
   - `TELEGRAM_BOT_TOKEN`: the token @BotFather gave you for your bot.
   - `TELEGRAM_CHAT_ID`: the Telegram chat that receives the daily
     scout brief. Send a message to your bot, then open
     `https://api.telegram.org/bot<your-token>/getUpdates` in a browser
     and read the `chat.id` from the result.
   - `UPSTAGE_API_KEY`: your Upstage API key, from the Upstage console.
   - `UPSTAGE_MODEL`: leave the default, `solar-pro-4-260806`.

3. Start the bot:

   ```bash
   npm run bot
   ```

   To print one daily brief to the console without sending it to
   Telegram, run `npm run scout:dry` first.

4. Open Telegram, find your bot, and send `/start`. Then try
   `/check <solana-token-address>` for a due-diligence memo, or
   `/language` to switch the bot's language.

### Changing the API keys later

Edit the values in `.env` and restart the bot (`npm run bot` again,
or `systemctl --user restart longtail-scout.service` on the VPS). No
code change is needed to swap keys.

### How the Telegram connection works

The bot polls Telegram for new messages (long polling), so it needs no
webhook and no public URL. The daily brief goes to `TELEGRAM_CHAT_ID`,
and anyone can chat with the bot in their own Telegram chat, each in
their own language (see `/language`).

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

- `GET /onchain/pools/megafilter`: server-side screening of new Solana
  pools (age, reserve, volume, sort by creation time). The chat gainers
  answer reuses it with `sort=h24_price_change_percentage_desc`, a
  reserve floor and ceiling, and a 24h volume floor, plus a client-side
  sanity cap that drops absurd 24h prints (first-trade artifacts on
  newborn pools) and pools with almost no trades.
- `GET /onchain/networks/solana/new_pools`: new pools feed, last 48 hours
  (fallback when the megafilter is unavailable).
- `GET /onchain/networks/solana/tokens/{address}`: token market data
  (price, market cap, FDV, volume, price change).
- `GET /onchain/networks/solana/tokens/{address}/info`: security flags:
  mint authority, freeze authority, honeypot flag, GT score, developer
  holding, holder distribution.
- `GET /onchain/networks/solana/tokens/{address}/top_holders`: top
  holders, used to drop pools with concentrated holders.
- `GET /onchain/search/pools`: pool search by token name or symbol, used
  by chat mode when the user names a token instead of pasting an address.
- `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}`: price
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

## License

Longtail Scout is free to use under the MIT License. See `LICENSE`.

Powered by CoinGecko
Data by CoinGecko API
