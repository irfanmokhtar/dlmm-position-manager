// Server-only Telegram delivery. Optional: if TELEGRAM_BOT_TOKEN or
// TELEGRAM_CHAT_ID is unset, sends are skipped (alert evaluation and
// persistence do not depend on delivery).
if (typeof window !== "undefined") {
  throw new Error("lib/telegram.ts must never be imported on the client");
}

export function telegramConfigured(): boolean {
  return Boolean(
    process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim(),
  );
}

export async function sendTelegram(text: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      console.error("[telegram] send failed:", res.status, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("[telegram] send failed:", e);
    return false;
  }
}
