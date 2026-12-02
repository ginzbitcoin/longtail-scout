// Live audit of all 50 commands in the COMMANDS table (user order,
// 2 Dec 2026): for each command, run it with its table example
// arguments and check (a) the call returns data, not an error or a
// usage reply, (b) the output template matches the command's function
// (token/pool due-diligence output follows the VIDA memo format; list
// output follows its own card format), (c) the table short/long and
// usage/example describe the real behavior. Prints one table row per
// command plus a snippet, so the template/function judgment can be
// read off the evidence. Exits 1 if any command's call fails.
// Usage: python3 /tmp/run-handler-test.py node scripts/test-audit-commands.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMANDS,
  dispatchCommand,
  helpMessages,
  helpForCommand,
} from "../src/commands.js";
import { buildCheckMemo } from "../src/memo.js";
import { withSingleFooter } from "../src/bot.js";
import { t, getLanguage, setLanguage } from "../src/i18n.js";

const TEST_CHAT_ID = 999999999;
const LOGS = join(dirname(fileURLToPath(import.meta.url)), "..", "logs");
const STATE_FILES = [
  "chat-languages.json",
  "last-token.json",
  "pending-language.json",
  "pending-command.json",
];
function removeTestChat() {
  for (const file of STATE_FILES) {
    try {
      const path = join(LOGS, file);
      const data = JSON.parse(readFileSync(path, "utf8"));
      delete data[String(TEST_CHAT_ID)];
      writeFileSync(path, JSON.stringify(data, null, 2));
    } catch {
      // No file yet, or nothing to remove.
    }
  }
}

// The VIDA memo markers (English): a full due-diligence memo must
// carry all of them. A short card fallback carries none of them. The
// footer is not a marker: builders carry no footer, the send layer
// (withSingleFooter in bot.js) adds exactly one per complete reply.
const MEMO_MARKERS = [
  "Contract:",
  "Price:",
  "MC:",
  "24h volume:",
  "Top-10 holders:",
  "Mint authority",
  "Freeze authority",
  "Honeypot",
  "GT score:",
];
const VERDICT_MARKS = ["📊", "🛡️", "🎯"];

function memoCheck(text) {
  const missing = MEMO_MARKERS.filter((m) => !text.includes(m));
  const verdicts = VERDICT_MARKS.filter((m) => text.includes(m)).length;
  return { missing, verdicts };
}

function callFailed(joined) {
  return (
    joined.length === 0 ||
    joined.includes("Could not run") ||
    joined.startsWith("Could not") ||
    joined.includes("command.failed") ||
    joined.includes("Failed to execute")
  );
}

function isUsageReply(cmd, joined) {
  // The usage reply is just the usage + example lines, nothing else.
  return (
    joined.trim().startsWith(cmd.usage) &&
    joined.includes(cmd.example) &&
    joined.length < 400
  );
}

const results = [];
function record(name, call, template, notes, snippet) {
  results.push({ name, call, template, notes, snippet });
  const one = String(snippet ?? "").replace(/\n/g, " | ").slice(0, 160);
  console.log(
    `${name} | call: ${call} | template: ${template} | ${notes} | ${one}`,
  );
}

async function runOne(cmd) {
  const ctx = { lang: "en", chatId: TEST_CHAT_ID };
  const args = cmd.example
    .split(/\s+/)
    .slice(1)
    .filter(Boolean);
  let reply;
  try {
    reply = await dispatchCommand(cmd.name, args, ctx);
  } catch (error) {
    record(cmd.name, "FAIL", "-", `threw: ${error.message}`, "");
    return;
  }
  if (reply === null || reply === undefined) {
    record(cmd.name, "FAIL", "-", "handler returned null", "");
    return;
  }
  const parts = Array.isArray(reply) ? reply : [reply];
  const joined = parts.join("\n");
  if (callFailed(joined)) {
    record(cmd.name, "FAIL", "-", "error reply", joined);
    return;
  }
  if (isUsageReply(cmd, joined)) {
    record(
      cmd.name,
      "FAIL",
      "-",
      "usage reply: example args rejected",
      joined,
    );
    return;
  }
  const notes = [];
  let template = "OK";
  if (joined.includes("\\n")) {
    template = "CHECK";
    notes.push("literal \\n in output");
  }
  if (joined.includes("undefined") || joined.includes("NaN")) {
    template = "CHECK";
    notes.push("undefined/NaN in output");
  }
  // The final reply carries exactly one footer, added by the send
  // layer (withSingleFooter); the raw reply carries none.
  const finalJoined = withSingleFooter(reply);
  const finalText = (
    Array.isArray(finalJoined) ? finalJoined : [finalJoined]
  ).join("\n");
  if ((finalText.match(/Powered by CoinGecko/g) ?? []).length !== 1) {
    notes.push("final reply footer count is not 1");
  }
  // A single-string reply over the Telegram limit can never be sent:
  // the send fails with a 400. (Array replies are packed parts, each
  // under the limit by construction.)
  if (!Array.isArray(reply) && joined.length > 4000) {
    template = "CHECK";
    notes.push(`reply ${joined.length} chars, over the 4000 limit`);
  }
  if (parts.length > 1) notes.push(`${parts.length} messages`);
  if (joined.length === 0) notes.push("empty reply");
  record(cmd.name, "OK", template, notes.join("; ") || "-", joined);
}

async function main() {
  console.log(
    "command | call | template | notes | snippet (first 160 chars)",
  );
  for (const cmd of COMMANDS) {
    if (cmd.name === "start") {
      const reply = withSingleFooter(t("start.text", "en"));
      record(
        "start",
        reply.includes("Long Tail Scout") ? "OK" : "FAIL",
        reply.includes("Powered by CoinGecko") ? "OK" : "CHECK",
        "bot.js built-in",
        reply,
      );
      continue;
    }
    if (cmd.name === "help") {
      const messages = helpMessages("en");
      const detail = helpForCommand("price", "en");
      const ok =
        messages.length >= 2 &&
        messages.length <= 6 &&
        messages.every((m) => m.length <= 4000) &&
        detail.includes("/simple/price");
      record(
        "help",
        ok ? "OK" : "FAIL",
        "OK",
        `${messages.length} messages, /help price detail OK`,
        messages[0],
      );
      continue;
    }
    if (cmd.name === "check") {
      const address = cmd.example.split(/\s+/)[1];
      let memo;
      try {
        memo = await buildCheckMemo(address, "en", {
          chatId: TEST_CHAT_ID,
        });
      } catch (error) {
        record("check", "FAIL", "-", `threw: ${error.message}`, "");
        continue;
      }
      const { missing, verdicts } = memoCheck(memo);
      record(
        "check",
        callFailed(memo) ? "FAIL" : "OK",
        missing.length === 0 && verdicts === 3 ? "OK" : "CHECK",
        missing.length === 0
          ? `full memo, ${verdicts}/3 verdict lines`
          : `missing memo markers: ${missing.join(", ")}`,
        memo,
      );
      continue;
    }
    if (cmd.name === "language") {
      const set = await dispatchCommand("language", ["spanish"], {
        lang: "en",
        chatId: TEST_CHAT_ID,
      });
      const list = await dispatchCommand("language", [], {
        lang: "es",
        chatId: TEST_CHAT_ID,
      });
      const back = await dispatchCommand("language", ["English"], {
        lang: "es",
        chatId: TEST_CHAT_ID,
      });
      const ok =
        typeof set === "string" &&
        set.length > 0 &&
        typeof list === "string" &&
        list.includes("Español") &&
        getLanguage(TEST_CHAT_ID) === "en";
      record(
        "language",
        ok ? "OK" : "FAIL",
        "OK",
        "set es, list shown, reset en",
        back,
      );
      continue;
    }
    if (cmd.name === "newpools") {
      let reply;
      try {
        reply = await dispatchCommand("newpools", [], {
          lang: "en",
          chatId: TEST_CHAT_ID,
        });
      } catch (error) {
        record("newpools", "FAIL", "-", `threw: ${error.message}`, "");
        continue;
      }
      const parts = Array.isArray(reply) ? reply : [reply];
      const joined = parts.join("\n");
      if (callFailed(joined)) {
        record("newpools", "FAIL", "-", "error reply", joined);
        continue;
      }
      // Split into memo blocks on the memo title line. A short-card
      // fallback has no "Due diligence:" title; it carries
      // " / SOL: <code>" instead, so memos + cards = pools shown.
      // (packMessages may fit everything in one message, so counting
      // parts tells nothing; count the blocks inside the text.)
      const marker = "\n🔍 Due diligence:";
      const blocks = joined
        .split(marker)
        .slice(1)
        .map((b) => `🔍 Due diligence:${b}`);
      const cards = (joined.match(/\/ SOL: <code>/g) ?? []).length;
      let full = 0;
      const missingAll = [];
      for (const memo of blocks) {
        const { missing, verdicts } = memoCheck(memo);
        if (missing.length === 0 && verdicts === 3) full += 1;
        else missingAll.push(missing.join(","));
      }
      record(
        "newpools",
        "OK",
        full === blocks.length && blocks.length > 0 ? "OK" : "CHECK",
        `${parts.length} messages, ${blocks.length + cards} pools, ${full}/${blocks.length} full memos` +
          (cards > 0 ? `, ${cards} short-card fallback` : "") +
          (missingAll.length > 0 ? `; missing: ${missingAll[0]}` : ""),
        joined,
      );
      continue;
    }
    await runOne(cmd);
  }

  const failed = results.filter((r) => r.call !== "OK");
  const checkTemplate = results.filter((r) => r.template === "CHECK");
  console.log(
    `\n${results.length} commands: ${results.length - failed.length} calls OK, ${failed.length} calls failed; ${checkTemplate.length} template CHECK.`,
  );
  if (failed.length > 0) {
    console.log(`Failed calls: ${failed.map((r) => r.name).join(", ")}`);
  }
  removeTestChat();
  // The language reset above already restored en; verify the state
  // files hold no test-chat entries.
  let dirty = false;
  for (const file of STATE_FILES) {
    try {
      const data = JSON.parse(readFileSync(join(LOGS, file), "utf8"));
      if (data[String(TEST_CHAT_ID)] !== undefined) dirty = true;
    } catch {
      // Missing file is clean.
    }
  }
  console.log(dirty ? "State NOT clean (test chat leftovers)." : "State clean.");
  if (failed.length > 0) process.exit(1);
}

await main();
