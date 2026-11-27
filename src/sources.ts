import { extractArticleLinks, extractTitle, findFeedLink, isFeed, parseFeed } from "./parse";
import type { Item, Source } from "./types";

const UA = "Mozilla/5.0 (compatible; ai-news-bot/1.0; +https://github.com)";
const TIMEOUT_MS = 10_000;

export async function get(url: string): Promise<{ body: string; contentType: string }> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/rss+xml,application/atom+xml,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return { body: await res.text(), contentType: res.headers.get("content-type") ?? "" };
}

const newId = () => crypto.randomUUID().slice(0, 8);

export async function resolveSource(url: string, name?: string): Promise<Source> {
  const { body, contentType } = await get(url);
  const base = { id: newId(), url, addedAt: new Date().toISOString() };
  if (isFeed(contentType, body)) {
    return { ...base, kind: "feed", feedUrl: url, name: name || extractTitle(body) || new URL(url).hostname };
  }
  const feedUrl = findFeedLink(body, url);
  const pageName = name || extractTitle(body) || new URL(url).hostname;
  if (feedUrl) return { ...base, kind: "feed", feedUrl, name: pageName };
  return { ...base, kind: "page", name: pageName };
}

/** Items in the order the site lists them (normally newest first). */
export async function fetchItems(source: Source): Promise<Item[]> {
  const target = source.kind === "feed" && source.feedUrl ? source.feedUrl : source.url;
  const { body } = await get(target);
  return source.kind === "feed" ? parseFeed(body) : extractArticleLinks(body, source.url);
}
