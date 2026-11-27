import { extractTitle, htmlToText } from "./parse";
import { fetchItems, get } from "./sources";
import { getSeen, getSources, saveSeen, saveSources } from "./store";
import { summarize, MAX_ARTICLE_CHARS } from "./summarize";
import { formatPost, sendMessage } from "./telegram";
import type { Env, Item, Source } from "./types";

export const MAX_ITEMS_PER_SOURCE = 3;
export const MAX_ITEMS_PER_RUN = 8;
/** More "new" links than this at once means the site changed layout: mark them seen instead of sending. */
export const FLOOD_THRESHOLD = 15;
/** Cloudflare free plan allows 50 outbound requests per run; keep headroom. */
const SUBREQUEST_BUDGET = 45;
const REQUESTS_PER_ITEM = 3; // article + Gemini + Telegram
const SEEDED_KEY = "seeded";

export const DEFAULT_SOURCES: Source[] = [
  { id: "openai", name: "OpenAI News", url: "https://openai.com/news/", feedUrl: "https://openai.com/news/rss.xml", kind: "feed", addedAt: "2026-11-27T00:00:00Z" },
  { id: "anthropic", name: "Anthropic News", url: "https://www.anthropic.com/news", kind: "page", addedAt: "2026-11-27T00:00:00Z" },
  { id: "thebatch", name: "The Batch", url: "https://www.deeplearning.ai/the-batch/", kind: "page", addedAt: "2026-11-27T00:00:00Z" },
];

export interface CheckResult {
  sent: number;
  errors: string[];
}

async function ensureSeeded(env: Env): Promise<Source[]> {
  const sources = await getSources(env);
  if (sources.length || (await env.STATE.get(SEEDED_KEY))) return sources;
  await saveSources(env, DEFAULT_SOURCES);
  await env.STATE.put(SEEDED_KEY, "1");
  return DEFAULT_SOURCES;
}

async function deliver(env: Env, source: Source, item: Item): Promise<boolean> {
  let title = item.title;
  let text = "";
  try {
    const { body } = await get(item.url);
    text = htmlToText(body, MAX_ARTICLE_CHARS);
    if (source.kind === "page") title = extractTitle(body) ?? title;
  } catch (e) {
    console.warn("article fetch failed", item.url, String(e));
  }
  const full = { ...item, title };
  const sum = text ? await summarize(env, full, text) : null;
  return sendMessage(env, env.ALLOWED_CHAT_ID, formatPost(source, full, sum));
}

export async function runCheck(env: Env, opts: { onlySourceId?: string } = {}): Promise<CheckResult> {
  let sources = await ensureSeeded(env);
  if (opts.onlySourceId) sources = sources.filter((s) => s.id === opts.onlySourceId);

  const result: CheckResult = { sent: 0, errors: [] };
  let budget = Math.min(MAX_ITEMS_PER_RUN, Math.floor((SUBREQUEST_BUDGET - sources.length) / REQUESTS_PER_ITEM));

  for (const source of sources) {
    try {
      const items = await fetchItems(source);
      const seen = await getSeen(env, source.id);
      const seenSet = new Set(seen);
      const fresh = items.filter((i) => !seenSet.has(i.url));
      if (!fresh.length) continue;

      let toSend: Item[];
      let markSeen: Item[] = [];
      if (!seen.length || fresh.length > FLOOD_THRESHOLD) {
        // First check of this source (or a layout change): absorb everything, sample the newest on first check.
        markSeen = [...fresh].reverse();
        toSend = !seen.length ? fresh.slice(0, 1) : [];
      } else {
        toSend = fresh.slice(-MAX_ITEMS_PER_SOURCE).reverse(); // oldest unseen first
      }

      const delivered: string[] = [];
      for (const item of toSend) {
        if (budget <= 0) break;
        budget--;
        if (await deliver(env, source, item)) {
          delivered.push(item.url);
          result.sent++;
        }
      }
      const newSeen = [...markSeen.map((i) => i.url), ...delivered.filter((u) => !markSeen.some((i) => i.url === u))];
      if (newSeen.length) await saveSeen(env, source.id, [...seen, ...newSeen]);
    } catch (e) {
      result.errors.push(`${source.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return result;
}
