import type { Item } from "./types";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return m;
  });
}

const stripCdata = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
const stripTags = (s: string) => s.replace(/<[^>]*>/g, " ");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const cleanText = (s: string) => squash(decodeEntities(stripTags(stripCdata(s))));

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? decodeEntities(m[1] ?? m[2]) : undefined;
}

export function isFeed(contentType: string, body: string): boolean {
  if (/(rss|atom)\+xml|application\/xml|text\/xml/i.test(contentType)) return true;
  const head = body.slice(0, 1000);
  return /<rss\b|<feed\b[^>]*xmlns|<rdf:RDF\b/i.test(head);
}

export function findFeedLink(html: string, baseUrl: string): string | undefined {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = attr(tag, "rel") ?? "";
    const type = attr(tag, "type") ?? "";
    const href = attr(tag, "href");
    if (/alternate/i.test(rel) && /(rss|atom)\+xml/i.test(type) && href) {
      try {
        return new URL(href, baseUrl).toString();
      } catch {
        /* ignore malformed */
      }
    }
  }
  return undefined;
}

function firstTag(block: string, name: string): string | undefined {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : undefined;
}

/** Parses RSS <item>s or Atom <entry>s, in document order. */
export function parseFeed(xml: string): Item[] {
  const items: Item[] = [];
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks) {
    const title = cleanText(firstTag(b, "title") ?? "");
    let url = cleanText(firstTag(b, "link") ?? "");
    if (!url) {
      const links = b.match(/<link\b[^>]*>/gi) ?? [];
      const pick =
        links.find((l) => /rel\s*=\s*["']alternate["']/i.test(l)) ??
        links.find((l) => !/\brel\s*=/i.test(l)) ??
        links[0];
      url = pick ? attr(pick, "href") ?? "" : "";
    }
    if (!url) url = cleanText(firstTag(b, "guid") ?? "");
    if (/^https?:\/\//i.test(url)) items.push({ url, title: title || url });
  }
  return items;
}

const SKIP_SEGMENTS = new Set([
  "page", "tag", "tags", "category", "categories", "topic", "topics", "author", "authors",
  "about", "search", "subscribe", "feed", "rss", "login", "signup",
]);

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
const bareHost = (h: string) => h.replace(/^www\./, "");

/** Canonical form used for links found on pages: origin + path, no query/fragment/trailing slash. */
export function normaliseUrl(href: string, base: string): string | undefined {
  try {
    const u = new URL(href, base);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return u.origin + trimSlash(u.pathname);
  } catch {
    return undefined;
  }
}

/** Links on a listing page that point to articles under that page's path, on the same site. */
export function extractArticleLinks(html: string, pageUrl: string): Item[] {
  const page = new URL(pageUrl);
  const listPath = trimSlash(page.pathname);
  const prefix = listPath === "/" ? "/" : listPath + "/";
  const out: Item[] = [];
  const index = new Map<string, Item>();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = attr(m[1], "href");
    if (!href) continue;
    const url = normaliseUrl(href, pageUrl);
    if (!url) continue;
    const u = new URL(url);
    if (bareHost(u.hostname) !== bareHost(page.hostname)) continue;
    if (!u.pathname.startsWith(prefix) || u.pathname === listPath) continue;
    const rest = u.pathname.slice(prefix.length).split("/").filter(Boolean);
    if (!rest.length || rest.some((seg) => SKIP_SEGMENTS.has(seg.toLowerCase()))) continue;
    const text = cleanText(m[2]);
    const existing = index.get(url);
    if (existing) {
      if (!existing.title) existing.title = text;
      continue;
    }
    const item = { url, title: text };
    index.set(url, item);
    out.push(item);
  }
  for (const it of out) {
    if (!it.title) it.title = decodeURIComponent(it.url.split("/").pop() ?? it.url).replace(/[-_]+/g, " ");
  }
  return out;
}

/** Readable text for summarising: prefers <article>/<main>, drops scripts and markup. */
export function htmlToText(html: string, max: number): string {
  let h = html.replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, " ");
  const main = firstTag(h, "article") ?? firstTag(h, "main");
  if (main && main.length > 500) h = main;
  return cleanText(h).slice(0, max);
}

export function extractTitle(html: string): string | undefined {
  const og = (html.match(/<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*>/i) ?? [])[0];
  const ogContent = og ? attr(og, "content") : undefined;
  if (ogContent && ogContent.trim()) return squash(ogContent);
  const t = firstTag(html, "title");
  return t && cleanText(t) ? cleanText(t) : undefined;
}
