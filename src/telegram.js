// Telegram Bot API client (plain fetch, no dependencies).
// Sends the daily brief to the configured chat. In dry-run mode the caller
// prints instead of sending.
// Messages are sent with parse_mode HTML so a token contract can be
// wrapped in <code>: Telegram renders it monospace and a tap copies it
// (the desktop Ctrl+Shift+M look). Every dynamic value that goes into a
// message must pass through escapeHtml first, or one stray "<" breaks
// the whole send with a 400.
// Attribution footer for every bot reply: a link to CoinGecko. It renders
// as a tappable link in Telegram (parse_mode HTML). If a send fails with
// a 400, the plain-text retry in sendMessage strips the tags, so the
// user still sees exactly "Powered by CoinGecko".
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
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  if (!response.ok) {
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
    }
    throw new Error(`Telegram ${response.status}: ${body.slice(0, 200)}`);
  }
  return response.json();
}
