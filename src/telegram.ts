import type { Env, Item, Source, Summary } from "./types";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function formatPost(source: Source, item: Item, sum: Summary | null): string {
  const lines = [
    `<b><a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a></b>`,
    `<i>${escapeHtml(source.name)}</i>`,
  ];
  if (sum) {
    lines.push("", escapeHtml(sum.summary), "", `💡 <b>Key concept:</b> ${escapeHtml(sum.concept)}`);
  }
  return lines.join("\n");
}

export async function sendMessage(env: Env, chatId: string, html: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML" }),
    });
    if (!res.ok) console.warn("telegram error", res.status, (await res.text()).slice(0, 300));
    return res.ok;
  } catch (e) {
    console.warn("telegram failed", String(e));
    return false;
  }
}
