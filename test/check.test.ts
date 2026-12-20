import { describe, it, expect, vi, afterEach } from "vitest";
import { runCheck, DEFAULT_SOURCES, intervalFromCron } from "../src/check";
import { resolveSource } from "../src/sources";
import { getSeen, getSources, saveSources, saveSeen } from "../src/store";
import { makeEnv, mockFetch } from "./helpers";
import type { Source } from "../src/types";

afterEach(() => vi.unstubAllGlobals());

const blog: Source = { id: "b", name: "Blog", url: "https://blog.ex/posts", kind: "page", addedAt: "t" };
const links = (n: number) => Array.from({ length: n }, (_, i) => `<a href="/posts/p${n - i}">Post ${n - i}</a>`).join("");
const gemini = () =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary":"S","concept":"C: x"}' }] } }] }));

function setup(listing: () => Response | string) {
  const sent: string[] = [];
  const m = mockFetch({
    "https://blog.ex/posts/p": () => new Response("<title>Article</title><p>body</p>"),
    "https://blog.ex/posts": () => (typeof listing() === "string" ? new Response(listing() as string) : (listing() as Response)),
    "https://generativelanguage.googleapis.com/": gemini,
    "https://api.telegram.org/": async (req) => {
      sent.push(((await req.json()) as any).text);
      return new Response('{"ok":true}');
    },
  });
  vi.stubGlobal("fetch", m.fn);
  return { sent, calls: m.calls };
}

describe("runCheck", () => {
  it("seeds the default sources on first ever run", async () => {
    const env = makeEnv();
    setup(() => "");
    await runCheck(env);
    expect((await getSources(env)).map((s) => s.name)).toEqual(DEFAULT_SOURCES.map((s) => s.name));
    // removing everything later must not re-seed
    await saveSources(env, []);
    await runCheck(env);
    expect(await getSources(env)).toEqual([]);
  });

  it("first time a source is checked: sends only the newest post and marks all seen", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    const { sent } = setup(() => links(10));
    const r = await runCheck(env);
    expect(r.sent).toBe(1);
    expect(sent[0]).toContain("https://blog.ex/posts/p10");
    expect((await getSeen(env, "b")).length).toBe(10);
  });

  it("sends a new post with summary, then nothing on the next run", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    const { sent } = setup(() => links(2));
    expect((await runCheck(env)).sent).toBe(1);
    expect(sent[0]).toContain("p2");
    expect(sent[0]).toContain("💡");
    expect((await runCheck(env)).sent).toBe(0);
  });

  it("sends at most 3 per source per run, oldest first, leaving the rest for later", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    const { sent } = setup(() => links(6)); // p2..p6 new
    expect((await runCheck(env)).sent).toBe(3);
    expect(sent.map((t) => t.match(/p\d/)![0])).toEqual(["p2", "p3", "p4"]);
    expect((await runCheck(env)).sent).toBe(2);
  });

  it("treats a sudden flood of 'new' links (site redesign) as a reset, sending nothing", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/old"]);
    setup(() => links(30));
    expect((await runCheck(env)).sent).toBe(0);
    expect((await getSeen(env, "b")).length).toBe(31);
  });

  it("one failing source does not stop others", async () => {
    const env = makeEnv();
    const broken: Source = { ...blog, id: "x", name: "Broken", url: "https://down.ex/news" };
    await saveSources(env, [broken, blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    const { sent } = setup(() => links(2));
    const r = await runCheck(env);
    expect(r.sent).toBe(1);
    expect(r.errors[0]).toContain("Broken");
    expect(sent.length).toBe(1);
  });

  it("still sends title + link when Gemini fails", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    const { sent } = setup(() => links(2));
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", (i: any, init?: any) =>
      String(i instanceof Request ? i.url : i).startsWith("https://generativelanguage") ? Promise.resolve(new Response("", { status: 429 })) : base(i, init));
    expect((await runCheck(env)).sent).toBe(1);
    expect(sent[0]).not.toContain("💡");
  });
});

describe("resolveSource", () => {
  it("recognises a direct feed url", async () => {
    vi.stubGlobal("fetch", mockFetch({ "https://openai.com/news/rss.xml": () => new Response(`<rss><channel><title>OpenAI News</title></channel></rss>`, { headers: { "content-type": "application/rss+xml" } }) }).fn);
    const s = await resolveSource("https://openai.com/news/rss.xml");
    expect(s).toMatchObject({ kind: "feed", feedUrl: "https://openai.com/news/rss.xml", name: "OpenAI News" });
  });
  it("discovers a feed advertised by a normal page", async () => {
    vi.stubGlobal("fetch", mockFetch({ "https://ex.com/blog": () => new Response(`<head><title>Ex Blog</title><link rel="alternate" type="application/atom+xml" href="/blog/atom.xml"></head>`, { headers: { "content-type": "text/html" } }) }).fn);
    expect(await resolveSource("https://ex.com/blog", "Mine")).toMatchObject({ kind: "feed", feedUrl: "https://ex.com/blog/atom.xml", name: "Mine" });
  });
  it("falls back to page scanning", async () => {
    vi.stubGlobal("fetch", mockFetch({ "https://www.anthropic.com/news": () => new Response(`<title>Newsroom \\ Anthropic</title>`, { headers: { "content-type": "text/html" } }) }).fn);
    expect(await resolveSource("https://www.anthropic.com/news")).toMatchObject({ kind: "page", name: "Newsroom \\ Anthropic" });
  });
  it("throws a readable error when the site cannot be reached", async () => {
    vi.stubGlobal("fetch", mockFetch({}).fn);
    await expect(resolveSource("https://nope.ex/")).rejects.toThrow(/404/);
  });
});

describe("runCheck — review fixes", () => {
  const feedSrc: Source = { id: "f", name: "Big Feed", url: "https://feed.ex/", feedUrl: "https://feed.ex/rss.xml", kind: "feed", addedAt: "t" };
  const rss = (n: number) =>
    `<rss><channel>${Array.from({ length: n }, (_, i) => `<item><title>Item ${n - i}</title><link>https://feed.ex/i${n - i}</link></item>`).join("")}</channel></rss>`;

  it("a feed listing more than 300 items keeps delivering new posts", async () => {
    const env = makeEnv();
    await saveSources(env, [feedSrc]);
    let n = 350;
    const sent: string[] = [];
    vi.stubGlobal("fetch", mockFetch({
      "https://feed.ex/rss.xml": () => new Response(rss(n), { headers: { "content-type": "application/rss+xml" } }),
      "https://feed.ex/i": () => new Response("<p>body</p>"),
      "https://generativelanguage.googleapis.com/": gemini,
      "https://api.telegram.org/": async (req) => { sent.push(((await req.json()) as any).text); return new Response("{}"); },
    }).fn);
    expect((await runCheck(env)).sent).toBe(1); // sample
    expect((await runCheck(env)).sent).toBe(0); // nothing new
    n = 351;
    expect((await runCheck(env)).sent).toBe(1);
    expect(sent.at(-1)).toContain("https://feed.ex/i351");
    expect((await runCheck(env)).sent).toBe(0);
  });

  it("records each delivered post immediately, so a run cut short never resends", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    const seenAtSecondSend: string[][] = [];
    let sends = 0;
    vi.stubGlobal("fetch", mockFetch({
      "https://blog.ex/posts/p": () => new Response("<p>x</p>"),
      "https://blog.ex/posts": () => new Response(links(3)),
      "https://generativelanguage.googleapis.com/": gemini,
      "https://api.telegram.org/": async () => {
        if (++sends === 2) seenAtSecondSend.push(await getSeen(env, "b"));
        return new Response("{}");
      },
    }).fn);
    await runCheck(env);
    expect(seenAtSecondSend[0]).toContain("https://blog.ex/posts/p2");
  });

  it("a post Telegram permanently rejects (HTTP 400) is not retried forever", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    vi.stubGlobal("fetch", mockFetch({
      "https://blog.ex/posts/p": () => new Response("<p>x</p>"),
      "https://blog.ex/posts": () => new Response(links(2)),
      "https://generativelanguage.googleapis.com/": gemini,
      "https://api.telegram.org/": () => new Response('{"ok":false}', { status: 400 }),
    }).fn);
    await runCheck(env);
    expect(await getSeen(env, "b")).toContain("https://blog.ex/posts/p2");
  });

  it("respects a smaller maxItems (used by /check from chat)", async () => {
    const env = makeEnv();
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    setup(() => links(4));
    expect((await runCheck(env, { maxItems: 1 })).sent).toBe(1);
  });
});

describe("runCheck — rotation (keeps each scheduled run inside the CPU budget)", () => {
  const a: Source = { ...blog, id: "a", name: "A", url: "https://a.ex/posts" };
  const b: Source = { ...blog, id: "b", name: "B", url: "https://b.ex/posts" };
  const c: Source = { ...blog, id: "c", name: "C", url: "https://c.ex/posts" };
  const MIN = 60_000;
  const t0 = Date.UTC(2026, 11, 20, 0, 0); // a run on a 15-minute boundary

  async function hostsChecked(env: ReturnType<typeof makeEnv>, runs: number[], intervalMinutes: number) {
    const m = mockFetch({ "https://a.ex/posts": () => new Response(""), "https://b.ex/posts": () => new Response(""), "https://c.ex/posts": () => new Response("") });
    vi.stubGlobal("fetch", m.fn);
    const order: string[] = [];
    for (const at of runs) {
      const before = m.calls.length;
      await runCheck(env, { rotate: true, at, intervalMinutes });
      order.push(...m.calls.slice(before).map((r) => new URL(r.url).hostname));
    }
    return order;
  }

  it("every 15 minutes, each run checks the next single source in turn", async () => {
    const env = makeEnv();
    await saveSources(env, [a, b, c]);
    const runs = [0, 15, 30, 45, 60].map((m) => t0 + m * MIN);
    const order = await hostsChecked(env, runs, 15);
    expect(order.length).toBe(5);
    expect(new Set(order.slice(0, 3)).size).toBe(3); // all three sources within three runs
    expect(order[3]).toBe(order[0]);
    expect(order[4]).toBe(order[1]);
  });

  it("still takes turns correctly if the schedule is hourly", async () => {
    const env = makeEnv();
    await saveSources(env, [a, b, c]);
    const order = await hostsChecked(env, [0, 60, 120].map((m) => t0 + m * MIN), 60);
    expect(new Set(order).size).toBe(3);
  });

  it("works out the turn from the clock, without writing to storage", async () => {
    const env = makeEnv();
    await saveSources(env, [a, b]);
    const kv = env.STATE as unknown as { writes: number };
    const before = kv.writes;
    await hostsChecked(env, [t0, t0 + 15 * MIN], 15);
    expect(kv.writes).toBe(before);
  });
});

describe("intervalFromCron", () => {
  it("reads the check interval from the schedule", () => {
    expect(intervalFromCron("*/15 * * * *")).toBe(15);
    expect(intervalFromCron("0 * * * *")).toBe(60);
    expect(intervalFromCron("5 */3 * * *")).toBe(180);
    expect(intervalFromCron("weird")).toBe(60);
  });
});
