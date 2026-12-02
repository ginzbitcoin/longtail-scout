// Live handler test: feeds fake updates through handleUpdate, using the
// real CoinGecko, Upstage, and Telegram APIs.
// Usage: node scripts/test-handler.mjs <solana-token-address>
// Sends the real /check memo to TELEGRAM_CHAT_ID (the user's chat).
// First runs pure parseCommand checks (no network).
import { handleUpdate, parseCommand } from "../src/bot.js";
import { config } from "../src/config.js";

const cases = [
  ["/check B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111", "check", "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111"],
  ["/check@longtailscout_bot B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111", "check", "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111"],
  ["/check", "check", ""],
  ["/start", "start", ""],
  ["/help", "help", ""],
  ["hello", null, null],
  ["/unknown", null, null],
];
for (const [input, command, arg] of cases) {
  const parsed = parseCommand(input);
  if ((parsed?.command ?? null) !== command || (parsed?.arg ?? null) !== arg) {
    console.error(`parseCommand failed for ${JSON.stringify(input)}: got ${JSON.stringify(parsed)}`);
    process.exit(1);
  }
}
console.log(`parseCommand: ${cases.length}/${cases.length} cases passed.`);

const address = process.argv[2];
if (!address) {
  console.error("Usage: node scripts/test-handler.mjs <solana-token-address>");
  process.exit(1);
}
if (!config.telegramChatId) {
  console.error("Missing required environment variable: TELEGRAM_CHAT_ID");
  process.exit(1);
}

await handleUpdate({
  update_id: 1,
  message: {
    message_id: 1,
    chat: { id: Number(config.telegramChatId) },
    text: `/check ${address}`,
  },
});
console.log("Test update handled: /check memo sent.");
