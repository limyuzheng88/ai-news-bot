import type { Item } from "./types";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…",
  laquo: "«", raquo: "»", middot: "·", bull: "•", copy: "©", reg: "®", trade: "™", eacute: "é",
};

function codePoint(n: number, fallback: string): string {
  try {
    return String.fromCodePoint(n);
  } catch {
    return fallback;
  }
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k.startsWith("#x")) return codePoint(parseInt(k.slice(2), 16), m);
    if (k.startsWith("#")) return codePoint(parseInt(k.slice(1), 10), m);
    return m;
  });
}

const stripCdata = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
const stripTags = (s: string) => s.replace(/<[^>]*>/g, " ");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const cleanText = (s: string) => squash(decodeEntities(stripTags(stripCdata(s))));

const attrRegexes = new Map<string, RegExp>();
function attr(tag: string, name: string): string | undefined {
  let re = attrRegexes.get(name);
  if (!re) {
    re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
    attrRegexes.set(name, re);
  }
  const m = tag.match(re);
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

/** Max HTML parsed per page, to stay inside the Workers free plan's 10 ms CPU budget. */
export const MAX_LISTING_HTML = 300_000;
export const MAX_ARTICLE_HTML = 120_000;

/** Drops <head> and anything past `max` characters. */
export function trimHtml(html: string, max: number): string {
  const body = html.search(/<body\b/i);
  return (body >= 0 ? html.slice(body) : html).slice(0, max);
}

/** Path segments that usually hold articles, even outside the listing page's own path (e.g. OpenAI /news → /index/slug). */
const ARTICLE_SEGMENTS = new Set(["news", "blog", "blogs", "research", "index", "posts", "articles", "the-batch", "engineering"]);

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
export function extractArticleLinks(rawHtml: string, pageUrl: string): Item[] {
  const html = trimHtml(rawHtml, MAX_LISTING_HTML);
  const page = new URL(pageUrl);
  const listPath = trimSlash(page.pathname);
  const prefix = listPath === "/" ? "/" : listPath + "/";
  const out: Item[] = [];
  const index = new Map<string, Item>();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  const origin = page.origin;
  while ((m = re.exec(html))) {
    const href = attr(m[1], "href");
    if (!href || href[0] === "#" || /^(mailto|tel|javascript):/i.test(href)) continue;
    let url: string | undefined;
    let pathname: string;
    if (href[0] === "/" && href[1] !== "/") {
      // Fast path for site-relative links (most of them): avoid URL parsing, which dominates CPU time.
      pathname = trimSlash(href.split(/[?#]/, 1)[0]);
      url = origin + pathname;
    } else {
      url = normaliseUrl(href, pageUrl);
      if (!url) continue;
      const u = new URL(url);
      if (bareHost(u.hostname) !== bareHost(page.hostname)) continue;
      pathname = u.pathname;
    }
    if (pathname === listPath) continue;
    const segs = pathname.split("/").filter(Boolean);
    const underListing = listPath !== "/" && pathname.startsWith(prefix);
    const articleStyle = segs.length >= 2 && ARTICLE_SEGMENTS.has(segs[0].toLowerCase());
    if (!underListing && !articleStyle) continue;
    if (segs.some((seg) => SKIP_SEGMENTS.has(seg.toLowerCase()))) continue;
    const existing = index.get(url);
    if (existing) {
      if (!existing.title) existing.title = cleanText(m[2]);
      continue;
    }
    const item = { url, title: cleanText(m[2]) };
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
  let h = trimHtml(html, MAX_ARTICLE_HTML).replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, " ");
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
