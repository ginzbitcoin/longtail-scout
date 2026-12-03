# Longtail Scout

A new-pool scout agent for Solana. It screens new pools via the CoinGecko
onchain API, drops pools with live mint authority, thin liquidity, or
concentrated holders, and posts a short daily brief with reasons to
Telegram. An LLM writes each verdict in plain language, every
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
- An API key from an LLM provider with an OpenAI-compatible chat API,
  for the plain-language verdicts and chat replies. Pick any provider
  you like and get a key from its console.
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
   - `LLM_API_KEY`: your LLM provider API key, from your provider's
     console.
   - `LLM_BASE_URL`: your provider's chat completions base URL. Leave
     it unset to use the built-in default.
   - `LLM_MODEL`: your provider's chat model id.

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

## Web

The same scout also runs as a website, no Telegram needed. The page
shows the latest daily brief and a check form: paste a Solana token
address and get the same due-diligence memo as `/check`.

```bash
npm run scout:dry   # generate the first brief (writes logs/scout-<date>.json)
npm run web         # start the server on http://localhost:3000
```

Open http://localhost:3000 in a browser. The brief on the page comes
from the latest scout run log in `logs/`; run the scout (or the daily
cron) to refresh it. `PORT=4000 npm run web` starts it on another port.

### How the connection works

Your browser talks to your server, and your server talks to CoinGecko
and your LLM provider. Your API keys stay on the server and never reach
the browser: the page and the API answers contain only token data, never
a key. The website needs the CoinGecko key and, for the verdicts, an
LLM provider key. It does not need the Telegram bot token.

### Run the website on a VPS

Same pattern as the bot: copy the project, fill in `.env` (mode 600),
and run it as a user service.

```bash
# on the server, in ~/longtail-scout
# write ~/.config/systemd/user/longtail-scout-web.service with:
#   WorkingDirectory=/home/ubuntu/longtail-scout
#   ExecStart=/usr/bin/node src/server.js
#   EnvironmentFile=/home/ubuntu/longtail-scout/.env
#   Restart=always
systemctl --user daemon-reload
systemctl --user enable --now longtail-scout-web.service
# a domain with HTTPS goes through a reverse proxy in front of
# http://127.0.0.1:3000; no DNS change is made by this repo.
```

The bot and the website can run side by side on the same server: the
bot answers on Telegram, the website answers on port 3000.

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
- Website: the same brief and `/check` memo in a browser
  (`npm run web`, http://localhost:3000, see the Web section).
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
npm run web         # start the website on http://localhost:3000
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
# daily brief, 09:00 UTC
# crontab: TZ=UTC, then
# 0 9 * * * cd ~/longtail-scout && /usr/bin/node src/scout.js >> ~/longtail-scout/logs/scout-cron.log 2>&1
```

Built to survive a flaky connection to Telegram: every reply is retried
up to 3 times (1 second, then 2 seconds apart) when a send fails with a
network error or a 5xx response, so a single dropped connection never
surfaces as a failed command. The poll loop also rides out Telegram
outages (it logs the error and retries after 5 seconds), and
Restart=always brings the process back if it ever exits. Nothing extra
to configure: the retry lives in src/telegram.js and ships with the code.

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

Demo video (2:01, within the 3-minute limit): [Watch on YouTube](https://www.youtube.com/watch?v=Kx0kDTAI3uQ)

Screenshots from the live bot:

![Daily brief: new Solana pools with full due-diligence memos (the same list /newpools returns, and the same content the 09:00 AM brief sends)](docs/screenshots/01-daily-brief.png)

![/check on Wrapped SOL: price, market cap, 24h volume, holders, mint and freeze authority, honeypot flag, GT score, and a 3-sentence verdict](docs/screenshots/02-check-sol.png)

![Plain-words chat: "show me the newest Solana pools" returns the list](docs/screenshots/03-plain-words.png)

![The public repo: README, setup, and attribution](docs/screenshots/04-github-readme.png)

## License

Longtail Scout is free to use under the MIT License. See `LICENSE`.

[Powered by CoinGecko](https://www.coingecko.com/)
[Data by CoinGecko API](https://www.coingecko.com/)
