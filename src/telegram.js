// Telegram Bot API client (plain fetch, no dependencies).
// Sends the daily brief to the configured chat. In dry-run mode the caller
// prints instead of sending.
// Messages are sent with parse_mode HTML so a token contract can be
// wrapped in <code>: Telegram renders it monospace and a tap copies it
// (the desktop Ctrl+Shift+M look). Every dynamic value that goes into a
// message must pass through escapeHtml first, or one stray "<" breaks
// the whole send with a 400.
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
    throw new Error(`Telegram ${response.status}: ${body.slice(0, 200)}`);
  }
  return response.json();
}
