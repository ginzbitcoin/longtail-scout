// Telegram Bot API client (plain fetch, no dependencies).
// Sends the daily brief to the configured chat. In dry-run mode the caller
// prints instead of sending.
// Messages are sent with parse_mode HTML so a token contract can be
// wrapped in <code>: Telegram renders it monospace and a tap copies it
// (the desktop Ctrl+Shift+M look). Every dynamic value that goes into a
// message must pass through escapeHtml first, or one stray "<" breaks
// the whole send with a 400.
// Attribution footer for every bot reply: a link to CoinGecko. It renders
// as a tappable link in Telegram (parse_mode HTML). bot.js appends it
// exactly once per complete reply (on the last part of a multi-part
// reply); content builders (memo.js, commands.js, chat.js) must never
// add it, or a 5-memo answer carries five footers. If a send fails
// with a 400, the plain-text retry in sendMessage strips the tags, so
// the user still sees exactly "Powered by CoinGecko".
export const COINGECKO_FOOTER =
  '<a href="https://www.coingecko.com/">Powered by CoinGecko</a>';

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export async function sendMessage({ botToken, chatId, text }) {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const htmlBody = JSON.stringify({
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
  // Transient send failures are retried: network drops between the
  // VPS and api.telegram.org ("fetch failed") and HTTP 5xx, up to 3
  // attempts total with a 1s then 2s backoff. Without this, one drop
  // made a command look failed even though it had already run (the
  // caller reports any send error as a command failure). A 400 is
  // not retried: the plain-text fallback below handles it. 401/403
  // and other 4xx fail at once.
  const RETRY_DELAYS_MS = [1000, 2000];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: htmlBody,
      });
    } catch (error) {
      lastError = error;
      if (attempt < 3) await sleep(RETRY_DELAYS_MS[attempt - 1]);
      continue;
    }
    if (response.ok) return response.json();
    const body = await response.text().catch(() => "");
    // A 400 here is usually a broken HTML entity in the text. The
    // user must never get silence because of it: retry once as plain
    // text, so the message still arrives (without formatting).
    if (response.status === 400) {
      const plain = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: text.replaceAll(/<[^>]*>/g, ""),
          disable_web_page_preview: true,
        }),
      });
      if (plain.ok) return plain.json();
      throw new Error(`Telegram ${response.status}: ${body.slice(0, 200)}`);
    }
    if (response.status >= 500 && attempt < 3) {
      lastError = new Error(
        `Telegram ${response.status}: ${body.slice(0, 200)}`,
      );
      await sleep(RETRY_DELAYS_MS[attempt - 1]);
      continue;
    }
    throw new Error(`Telegram ${response.status}: ${body.slice(0, 200)}`);
  }
  throw lastError;
}

// Typing indicator for replies that take seconds (free chat, memos).
// Best-effort: a failed action never blocks the reply, so this never
// throws. Telegram shows "typing..." for about 5 seconds, so the
// caller re-sends it while still working.
export async function sendChatAction({ botToken, chatId, action = "typing" }) {
  const url = `https://api.telegram.org/bot${botToken}/sendChatAction`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
