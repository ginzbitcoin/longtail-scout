// Command-question routing tests: a free-text question about a slash
// command must be answered from the COMMANDS table (explanation +
// usage + example), never by the model, in any language. Also covers
// the literal "\n" fix in model output (chatReply and writeVerdict).
// No live calls except through the stubbed fetch below: the command
// answers are pure, and the "\n" tests use canned completions.
// Usage: python3 /tmp/run-handler-test.py node scripts/test-command-questions.mjs
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleChatText,
  routeChatText,
  findMentionedCommand,
  suggestCommands,
} from "../src/chat.js";
import { chatReply, writeVerdict } from "../src/llm.js";

let failures = 0;
function check(label, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${extra ? ` :: ${extra}` : ""}`);
  if (!ok) failures += 1;
}

// No network at all for the command answers: if the code called the
// LLM, this stub throws and the test fails. Proves the routing never
// reaches the model for command questions.
const realFetch = globalThis.fetch;
globalThis.fetch = async () => {
  throw new Error("network should not be called for command questions");
};

try {
  // 1. Screenshot case 1 (Indonesian): /megafilter exists, so the
  // answer is its full detail, not "I don't have it".
  {
    const reply = await handleChatText(
      "command atau slash /megafilter itu untuk apa?",
      "id",
    );
    check(
      "id /megafilter: full detail with usage + example",
      reply.includes("/megafilter") &&
        reply.includes("Cara pakai: /megafilter") &&
        reply.includes("Contoh: /megafilter") &&
        reply.includes("Pool Solana baru"),
      reply.slice(0, 120),
    );
    check(
      "id /megafilter: no false 'does not exist'",
      !reply.includes("tidak ada") &&
        !reply.includes("tidak kenal") &&
        !reply.includes("don't know"),
    );
  }

  // 2. Screenshot case 2 (Indonesian): /wallet exists too.
  {
    const reply = await handleChatText("kalau /wallet untuk apa?", "id");
    check(
      "id /wallet: full detail with usage + example",
      reply.includes("/wallet") &&
        reply.includes("Cara pakai: /wallet &lt;address&gt;") &&
        reply.includes("Contoh: /wallet Bj2b8snWGC74RmUEe9VAy5C8Tfs2dtgMfVkK2qFSzvVo"),
      reply.slice(0, 120),
    );
    check(
      "id /wallet: no false 'does not exist'",
      !reply.includes("tidak ada") && !reply.includes("tidak kenal"),
    );
  }

  // 3. English follow-up (20:11 WIB): "so what is /megafilter" must
  // route to the EXISTING command answer. /megafilter is in the table,
  // so "unknown command + suggestions" would be wrong here.
  {
    check(
      "en 'so what is /megafilter' routes to command",
      routeChatText("so what is /megafilter") === "command",
    );
    const reply = await handleChatText("so what is /megafilter", "en");
    check(
      "en /megafilter: explanation + usage + example",
      reply.includes("/megafilter") &&
        reply.includes("Usage: /megafilter") &&
        reply.includes("Example: /megafilter") &&
        reply.includes("New Solana pools of the last 24 hours"),
      reply.slice(0, 120),
    );
    check(
      "en /megafilter: no false 'does not exist'",
      !reply.includes("don't have") &&
        !reply.includes("don't know") &&
        !reply.includes("does not exist"),
    );
  }

  // 4. Existing command in English, French, Japanese.
  {
    const reply = await handleChatText("what is /check for?", "en");
    check(
      "en /check: explanation + usage + example",
      reply.includes("/check") &&
        reply.includes("Usage: /check &lt;solana-token-address&gt;") &&
        reply.includes(
          "Example: /check So11111111111111111111111111111111111111112",
        ),
    );
  }
  {
    const reply = await handleChatText("à quoi sert /check ?", "fr");
    check(
      "fr /check: answered in French with usage + example",
      reply.includes("/check") &&
        reply.includes("Usage : /check") &&
        reply.includes("Exemple : /check"),
      reply.slice(0, 120),
    );
  }
  {
    const reply = await handleChatText("/check とは何ですか", "ja");
    check(
      "ja /check: answered in Japanese with usage + example",
      reply.includes("/check") &&
        reply.includes("使い方： /check") &&
        reply.includes("例： /check"),
      reply.slice(0, 120),
    );
  }

  // 5. First command mentioned wins.
  {
    const reply = await handleChatText("what is /coins and /check?", "en");
    check(
      "first mentioned command wins (/coins, not /check)",
      reply.includes("/coins") &&
        reply.includes("The top 10 coins by market cap") &&
        !reply.includes("/check"),
      reply.slice(0, 120),
    );
  }

  // 6. Genuinely unknown commands: "does not exist" + closest real
  // commands with examples + /help pointer.
  {
    const reply = await handleChatText("what is /foobar for?", "en");
    check(
      "en unknown /foobar: not-found line + suggestions + /help",
      reply.includes("don't know /foobar") &&
        reply.includes("Try these instead:") &&
        reply.includes("/check") &&
        reply.includes("/coins") &&
        reply.includes("/gainers") &&
        reply.includes("/help"),
      reply.slice(0, 200),
    );
  }
  {
    const reply = await handleChatText("apa itu /dompetku?", "id");
    check(
      "id unknown /dompetku: not-found line + suggestions + /help",
      reply.includes("tidak kenal /dompetku") &&
        reply.includes("Coba perintah ini:") &&
        reply.includes("/check") &&
        reply.includes("/help"),
      reply.slice(0, 200),
    );
  }

  // 7. Suggestion picking: no keyword match falls back to the three
  // core commands; a wallet-like name suggests the wallet commands.
  {
    // "superfilter" does not exist and shares no keyword with any
    // command, so the fallback fires. (/megafilter itself would match
    // its own table entry, which is correct: it exists.)
    const names = suggestCommands(
      "superfilter",
      "so what is /superfilter",
    ).map((c) => c.name);
    check(
      "suggest /superfilter (no match): fallback check, coins, gainers",
      JSON.stringify(names) ===
        JSON.stringify(["check", "coins", "gainers"]),
      names.join(","),
    );
  }
  {
    const names = suggestCommands(
      "walletwatch",
      "what is /walletwatch for?",
    ).map((c) => c.name);
    check(
      "suggest /walletwatch: wallet commands first",
      names[0] === "wallet",
      names.join(","),
    );
  }

  // 8. findMentionedCommand: first token, lowercased, URLs ignored.
  check(
    "findMentionedCommand picks first, lowercased",
    findMentionedCommand("what is /Coins and /check?") === "coins",
  );
  check(
    "findMentionedCommand ignores https:// URLs",
    findMentionedCommand("is https://example.com a scam?") === null,
  );
  check(
    "findMentionedCommand none without slash",
    findMentionedCommand("what is a wallet?") === null,
  );
} finally {
  globalThis.fetch = realFetch;
}

// 9. Literal "\n" in model output becomes real newlines, in both the
// free-chat path and the verdict path. Canned completions, no network.
{
  const stubFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "{}",
    json: async () => ({
      choices: [
        {
          message: {
            content: "Line one.\\n\\nLine two with a /help pointer.",
          },
        },
      ],
    }),
  });
  globalThis.fetch = stubFetch;
  try {
    const reply = await chatReply({ system: "x", user: "y" });
    check(
      "chatReply: literal \\n becomes real newlines",
      reply.includes("\n") && !reply.includes("\\n"),
      JSON.stringify(reply),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
}
{
  const stubFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "{}",
    json: async () => ({
      choices: [
        {
          message: {
            content:
              "Sentence one.\\nSentence two.\\nSentence three.",
          },
        },
      ],
    }),
  });
  globalThis.fetch = stubFetch;
  try {
    const verdict = await writeVerdict({
      title: "Test",
      data: { price: 1 },
      lang: "en",
    });
    check(
      "writeVerdict: literal \\n becomes real newlines",
      verdict.includes("\n") && !verdict.includes("\\n"),
      JSON.stringify(verdict),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
}

// 10. Test-chat state untouched (these tests never pass a chat id).
{
  const logsDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "logs",
  );
  const stateFiles = [
    "chat-languages.json",
    "last-token.json",
    "pending-language.json",
    "pending-command.json",
  ];
  let clean = true;
  for (const file of stateFiles) {
    try {
      const data = JSON.parse(readFileSync(join(logsDir, file), "utf8"));
      if (data["999999999"] !== undefined) clean = false;
    } catch {
      // Missing file is clean.
    }
  }
  check("test-chat state untouched (no 999999999 entries)", clean);
}

if (failures > 0) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
} else {
  console.log("\nAll command-question tests passed.");
}
