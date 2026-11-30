import { ensureSeeded, runCheck } from "./check";
import { normaliseUrl } from "./parse";
import { resolveSource } from "./sources";
import { deleteSeen, getSources, saveSources } from "./store";
import { escapeHtml } from "./telegram";
import type { Env } from "./types";

export const CHAT_CHECK_MAX_ITEMS = 3;

export const HELP = [
  "<b>AI news bot</b> — I check your sources every 3 hours and send new posts with a short summary.",
  "",
  "/add &lt;link&gt; [name] — follow a site or RSS feed (https:// optional)",
  "/list — show your sources",
  "/remove &lt;number&gt; — stop following a source (number from /list)",
  "/check — check all sources now",
  "/help — this message",
].join("\n");

/** Turns what the user typed into a web address, adding https:// when it's missing. */
export function toWebUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (!u.hostname.includes(".") || u.hostname.startsWith(".") || u.hostname.endsWith(".")) return undefined;
    // Keep what they typed (no added trailing slash), except for a bare domain.
    return raw.replace(/^(https?:\/\/[^/?#]+)$/i, "$1/");
  } catch {
    return undefined;
  }
}

const same = (a: string, b: string) => normaliseUrl(a, a) === normaliseUrl(b, b);

export async function handleCommand(env: Env, text: string): Promise<string> {
  const [rawCmd, ...args] = text.trim().split(/\s+/);
  const cmd = rawCmd.toLowerCase().replace(/@\S+$/, "");

  switch (cmd) {
    case "/list": {
      const sources = await ensureSeeded(env);
      if (!sources.length) return "You have no sources yet. Add one with /add &lt;url&gt;";
      return [
        "<b>Your sources</b>",
        ...sources.map((s, i) => `${i + 1}. <b>${escapeHtml(s.name)}</b> (${s.kind === "feed" ? "RSS" : "page"})\n   ${escapeHtml(s.url)}`),
      ].join("\n");
    }

    case "/add": {
      const url = toWebUrl(args[0]);
      if (!url) return "Please send a web link, e.g.\n/add anthropic.com/news\n/add https://huggingface.co/blog";
      const sources = await ensureSeeded(env);
      const dup = sources.find((s) => same(s.url, url) || (s.feedUrl && same(s.feedUrl, url)));
      if (dup) return `You already follow that as <b>${escapeHtml(dup.name)}</b>.`;
      let source;
      try {
        source = await resolveSource(url, args.slice(1).join(" ") || undefined);
      } catch (e) {
        return `I couldn't open that link (${escapeHtml(e instanceof Error ? e.message : String(e))}). Check it and try again.`;
      }
      await saveSources(env, [...sources, source]);
      const r = await runCheck(env, { onlySourceId: source.id });
      const how = source.kind === "feed" ? "via its RSS feed" : "by scanning the page for new articles";
      const sample = r.sent ? "I've sent the latest post as a sample." : "I couldn't find any posts on it yet; I'll keep checking.";
      return `Added <b>${escapeHtml(source.name)}</b> (${how}). ${sample}`;
    }

    case "/remove": {
      const sources = await getSources(env);
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1 || n > sources.length) {
        return `Send the number shown in /list, e.g. /remove 2 (you have ${sources.length} source${sources.length === 1 ? "" : "s"}).`;
      }
      const [removed] = sources.splice(n - 1, 1);
      await saveSources(env, sources);
      await deleteSeen(env, removed.id);
      return `Removed <b>${escapeHtml(removed.name)}</b>.`;
    }

    case "/check": {
      // Kept small so the reply fits in the time Cloudflare allows after answering Telegram.
      const r = await runCheck(env, { maxItems: CHAT_CHECK_MAX_ITEMS });
      const lines = [r.sent ? `Sent ${r.sent} new post${r.sent === 1 ? "" : "s"}.` : "No new posts right now."];
      if (r.sent >= CHAT_CHECK_MAX_ITEMS) lines.push("Any others will arrive with the next scheduled check.");
      if (r.errors.length) lines.push("", "Couldn't check:", ...r.errors.map((e) => `• ${escapeHtml(e)}`));
      return lines.join("\n");
    }

    default:
      return HELP;
  }
}
