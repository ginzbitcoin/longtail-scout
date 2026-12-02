// On-demand due-diligence memo (Blueprint 2, the /check command).
// Usage: node src/check.js <solana-token-address>
// The memo engine lives in src/memo.js (shared with the Telegram bot).
// TODO: ticker search (resolve a ticker to an address) is not wired yet;
// pass a token address for now.
import { buildCheckMemo } from "./memo.js";

const address = process.argv[2];
if (!address) {
  console.error("Usage: node src/check.js <solana-token-address>");
  process.exit(1);
}

console.log(
  (await buildCheckMemo(address))
    .replaceAll(/<\/?code>/g, "")
    .replaceAll(/<a\b[^>]*>/g, "")
    .replaceAll(/<\/a>/g, ""),
);
