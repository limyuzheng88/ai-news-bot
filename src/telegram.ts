import type { Env, Item, Source, Summary } from "./types";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** Field caps keep the escaped message well under Telegram's 4096-character limit. */
export function formatPost(source: Source, item: Item, sum: Summary | null): string {
  const lines = [
    `<b><a href="${escapeHtml(clip(item.url, 1000))}">${escapeHtml(clip(item.title, 250))}</a></b>`,
    `<i>${escapeHtml(clip(source.name, 100))}</i>`,
  ];
  if (sum) {
    lines.push("", escapeHtml(clip(sum.summary, 900)), "", `💡 <b>Key concept:</b> ${escapeHtml(clip(sum.concept, 500))}`);
  }
  return lines.join("\n");
}

export type SendStatus = "sent" | "rejected" | "failed";

/** "rejected" = Telegram refused this message for good (4xx other than rate limiting); "failed" = try again later. */
export async function sendMessageStatus(env: Env, chatId: string, html: string, extra: Record<string, unknown> = {}): Promise<SendStatus> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML", ...extra }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return "sent";
    console.error("telegram error: message not delivered", res.status, (await res.text()).slice(0, 300));
    return res.status >= 400 && res.status < 500 && res.status !== 429 ? "rejected" : "failed";
  } catch (e) {
    console.error("telegram error: message not delivered", String(e));
    return "failed";
  }
}

export async function sendMessage(env: Env, chatId: string, html: string, extra: Record<string, unknown> = {}): Promise<boolean> {
  return (await sendMessageStatus(env, chatId, html, extra)) === "sent";
}
