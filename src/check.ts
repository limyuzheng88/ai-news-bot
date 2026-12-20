import { extractTitle, htmlToText } from "./parse";
import { fetchItems, get } from "./sources";
import { getSeen, getSources, saveSeen, saveSources } from "./store";
import { summarize, MAX_ARTICLE_CHARS } from "./summarize";
import { formatPost, sendMessageStatus, type SendStatus } from "./telegram";
import { getOwnerChatId } from "./owner";
import type { Env, Item, Source } from "./types";

export const MAX_ITEMS_PER_SOURCE = 3;
export const MAX_ITEMS_PER_RUN = 8;
/** More "new" links than this at once means the site changed layout: mark them seen instead of sending. */
export const FLOOD_THRESHOLD = 15;
/** Cloudflare free plan allows 50 outbound requests per run; keep headroom. */
const SUBREQUEST_BUDGET = 45;
const REQUESTS_PER_ITEM = 6; // article + up to 4 Gemini calls (2 models x 2 tries) + Telegram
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

/** Adds the starter sources the very first time the bot is used (never again after you remove them). */
export async function ensureSeeded(env: Env): Promise<Source[]> {
  const sources = await getSources(env);
  if (sources.length || (await env.STATE.get(SEEDED_KEY))) return sources;
  await saveSources(env, DEFAULT_SOURCES);
  await env.STATE.put(SEEDED_KEY, "1");
  return DEFAULT_SOURCES;
}

async function deliver(env: Env, chatId: string, source: Source, item: Item): Promise<SendStatus> {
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
  return sendMessageStatus(env, chatId, formatPost(source, full, sum));
}

// Minutes between runs, read from the schedule: every-N-minutes, hourly at a fixed
// minute, or every-N-hours at a fixed minute. Anything else counts as 60.
export function intervalFromCron(cron: string): number {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || parts.slice(2).some((p) => p !== "*")) return 60;
  const [min, hour] = parts;
  const everyMin = min.match(/^\*\/(\d+)$/);
  if (everyMin && hour === "*") return Number(everyMin[1]);
  if (/^\d+$/.test(min)) {
    if (hour === "*") return 60;
    const everyHour = hour.match(/^\*\/(\d+)$/);
    if (everyHour) return Number(everyHour[1]) * 60;
  }
  return 60;
}

export interface CheckOptions {
  /** Check just this source (used right after /add). */
  onlySourceId?: string;
  /** Max posts to deliver in this run. */
  maxItems?: number;
  /** Check one source per run, taking turns (used by the scheduled runs to stay within the CPU limit). */
  rotate?: boolean;
  /** With rotate: when this run was scheduled (ms). Whose turn it is comes from the clock. */
  at?: number;
  /** With rotate: minutes between scheduled runs (see intervalFromCron). */
  intervalMinutes?: number;
}

export async function runCheck(env: Env, opts: CheckOptions = {}): Promise<CheckResult> {
  // A freshly deployed copy has nobody to send to until its owner taps the setup link.
  const chatId = await getOwnerChatId(env);
  if (!chatId) return { sent: 0, errors: [] };
  let sources = await ensureSeeded(env);
  if (opts.onlySourceId) sources = sources.filter((s) => s.id === opts.onlySourceId);
  if (opts.rotate && sources.length) {
    // Run number since 1970 at this interval: consecutive runs take consecutive turns,
    // with nothing to store (saves a KV write every run).
    const slot = Math.floor((opts.at ?? Date.now()) / ((opts.intervalMinutes ?? 15) * 60_000));
    sources = [sources[slot % sources.length]];
  }

  const result: CheckResult = { sent: 0, errors: [] };
  const cap = opts.maxItems ?? MAX_ITEMS_PER_RUN;
  let budget = Math.min(cap, Math.floor((SUBREQUEST_BUDGET - sources.length) / REQUESTS_PER_ITEM));

  for (const source of sources) {
    try {
      const items = await fetchItems(source);
      const seen = await getSeen(env, source.id);
      const seenSet = new Set(seen);
      const fresh = items.filter((i) => !seenSet.has(i.url));
      if (!fresh.length) continue;

      // "Seen" is rebuilt from what the source lists right now, so a feed listing more
      // items than SEEN_CAP never forgets (and re-discovers) its own older posts.
      const listedSet = new Set(items.map((i) => i.url));
      const persist = async () => {
        const listedSeen = [...items].reverse().map((i) => i.url).filter((u) => seenSet.has(u));
        const history = seen.filter((u) => !listedSet.has(u));
        await saveSeen(env, source.id, [...history, ...listedSeen], listedSeen.length);
      };

      let toSend: Item[];
      if (!seen.length || fresh.length > FLOOD_THRESHOLD) {
        // First check of this source (or a layout change): absorb everything; on a first check, sample the newest.
        fresh.forEach((i) => seenSet.add(i.url));
        await persist();
        toSend = !seen.length ? fresh.slice(0, 1) : [];
      } else {
        toSend = fresh.slice(-MAX_ITEMS_PER_SOURCE).reverse(); // oldest unseen first
      }

      for (const item of toSend) {
        if (budget <= 0) break;
        budget--;
        const status = await deliver(env, chatId, source, item);
        if (status === "sent") result.sent++;
        if (status !== "failed" && !seenSet.has(item.url)) {
          // Saved after every post, so a run that is cut short never sends it twice.
          seenSet.add(item.url);
          await persist();
        }
      }
    } catch (e) {
      result.errors.push(`${source.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return result;
}
