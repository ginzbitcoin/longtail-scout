// Simulated chat turns: prints the bot's reply for each sample message.
// No Telegram send. Usage: npm run test:chat
import { handleChatText } from "../src/chat.js";

const samples = [
  "berikan saya data akurat token yang naik",
  "hello, what can you do?",
  "BUFFET",
  "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111",
  "should I buy BUFFET?",
];

for (const text of samples) {
  console.log(`\n=== USER: ${text} ===\n`);
  try {
    console.log(await handleChatText(text));
  } catch (error) {
    console.log(`ERROR: ${error.message}`);
  }
}
