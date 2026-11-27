import { describe, it, expect, vi, afterEach } from "vitest";
import { runCheck, DEFAULT_SOURCES } from "../src/check";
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
