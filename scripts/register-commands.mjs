// Registers the Telegram command menu from the COMMANDS table.
// Usage: npm run register:commands
// The token comes from TELEGRAM_BOT_TOKEN in the environment (or .env).
// It is never printed or logged.
import { config } from "../src/config.js";
import { registerCommands, COMMANDS } from "../src/commands.js";

if (!config.telegramBotToken) {
  console.error("Missing required environment variable: TELEGRAM_BOT_TOKEN");
  process.exit(1);
}

const result = await registerCommands(config.telegramBotToken);
if (!result.ok) {
  console.error(`Menu not registered: ${result.error}`);
  process.exit(1);
}
console.log(`Registered ${result.count} commands.`);
