// Live chat-context tests, run through the transient test driver
// (vault surrogates for the CoinGecko + LLM keys):
//   python3 /tmp/run-handler-test.py node scripts/test-chat-context.mjs
// Verifies the last-token relevance gate end to end with live
// CoinGecko figures and a live LLM reply: a general question with a
// token stored gets a prompt and a reply with no trace of that token,
// while a follow-up about the token keeps it. The script exits 1 when
// any test failed, so the failure list is visible in the output.
import { handleChatText, chatSystemPrompt } from "../src/chat.js";
import { clearLastToken, setLastToken } from "../src/i18n.js";

const VIDA = "4HBzGFUY8UKwEoaE2Fh6w2aLsmNcAf9ohSqAyJtQpump";
const TEST_CHAT_ID = 999999999;

let failures = 0;
function check(label, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${extra ? ` :: ${extra}` : ""}`);
  if (!ok) failures += 1;
}

setLastToken(TEST_CHAT_ID, {
  address: VIDA,
  symbol: "VIDA",
  name: "VIDA",
});
try {
  const generalPrompt = await chatSystemPrompt("en", TEST_CHAT_ID, "the purpose?");
  check(
    "live gate: general prompt has no VIDA",
    !generalPrompt.includes("VIDA") && !generalPrompt.includes(VIDA),
    generalPrompt.slice(0, 120),
  );
  const safePrompt = await chatSystemPrompt("en", TEST_CHAT_ID, "is it safe?");
  check(
    "live gate: follow-up prompt names VIDA",
    safePrompt.includes("VIDA") && safePrompt.includes(VIDA),
    safePrompt.slice(safePrompt.indexOf("The user is currently")),
  );
  const generalReply = await handleChatText("the purpose?", "en", TEST_CHAT_ID);
  check(
    "live reply: purpose answer offers no token",
    !generalReply.includes("VIDA") && !generalReply.includes(VIDA),
    generalReply.slice(0, 200),
  );
  check(
    "live reply: purpose answer is about the bot",
    /screen|pool|solana/i.test(generalReply),
    generalReply.slice(0, 200),
  );
  const safeReply = await handleChatText("is it safe?", "en", TEST_CHAT_ID);
  check(
    "live reply: safety follow-up names VIDA",
    safeReply.includes("VIDA"),
    safeReply.slice(0, 200),
  );
} finally {
  clearLastToken(TEST_CHAT_ID);
}

if (failures > 0) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}
console.log("\nAll live chat-context tests passed.");
