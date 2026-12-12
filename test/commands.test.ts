import { describe, it, expect, vi, afterEach } from "vitest";
import { handleCommand, handleMessage } from "../src/commands";
import worker from "../src/index";
import { getSources, saveSources, getSeen, saveSeen } from "../src/store";
import { makeEnv, mockFetch } from "./helpers";
import type { Source } from "../src/types";

afterEach(() => vi.unstubAllGlobals());

const s = (id: string, name: string, url: string): Source => ({ id, name, url, kind: "page", addedAt: "t" });
const seededEnv = async () => {
  const env = makeEnv();
  await env.STATE.put("seeded", "1");
  return env;
};

describe("handleCommand", () => {
  it("/list with no sources", async () => {
    expect(await handleCommand(await seededEnv(), "/list")).toMatch(/no sources/i);
  });
  it("/list numbers sources", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "A & Co", "https://a.com"), s("b", "B", "https://b.com")]);
    const out = await handleCommand(env, "/list");
    expect(out).toContain("1. <b>A &amp; Co</b>");
    expect(out).toContain("2. <b>B</b>");
  });
  it("/add rejects a non-URL", async () => {
    expect(await handleCommand(await seededEnv(), "/add hello")).toMatch(/http/i);
  });
  it("/add rejects a duplicate", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "A", "https://a.com/news")]);
    expect(await handleCommand(env, "/add https://a.com/news/")).toMatch(/already/i);
  });
  it("/add resolves, saves and sends a sample", async () => {
    const env = await seededEnv();
    const sent: string[] = [];
    vi.stubGlobal("fetch", mockFetch({
      "https://ex.com/blog/p1": () => new Response("<title>P1</title>"),
      "https://ex.com/blog": () => new Response(`<title>Ex</title><a href="/blog/p1">P1</a>`, { headers: { "content-type": "text/html" } }),
      "https://generativelanguage.googleapis.com/": () => new Response("{}"),
      "https://api.telegram.org/": async (r) => { sent.push(((await r.json()) as any).text); return new Response("{}"); },
    }).fn);
    const out = await handleCommand(env, "/add https://ex.com/blog My Blog");
    expect(out).toContain("My Blog");
    expect((await getSources(env))[0]).toMatchObject({ name: "My Blog", kind: "page" });
    expect(sent.length).toBe(1);
  });
  it("/remove with out-of-range or non-numeric index changes nothing", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "A", "https://a.com")]);
    expect(await handleCommand(env, "/remove 9")).toMatch(/\/list/);
    expect(await handleCommand(env, "/remove x")).toMatch(/\/list/);
    expect((await getSources(env)).length).toBe(1);
  });
  it("/remove deletes the source and its history", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "A", "https://a.com"), s("b", "B", "https://b.com")]);
    await saveSeen(env, "a", ["u"]);
    expect(await handleCommand(env, "/remove 1")).toContain("A");
    expect((await getSources(env)).map((x) => x.id)).toEqual(["b"]);
    expect(await getSeen(env, "a")).toEqual([]);
  });
  it("/help and unknown text show help; @botname suffix is accepted", async () => {
    const env = await seededEnv();
    expect(await handleCommand(env, "/help")).toContain("/add");
    expect(await handleCommand(env, "hi")).toContain("/add");
    expect(await handleCommand(env, "/list@MyAiBot")).toMatch(/no sources/i);
  });
});

describe("worker fetch", () => {
  const update = (chatId: number, text: string) => ({ update_id: 1, message: { chat: { id: chatId }, text } });
  const post = (body: unknown, secret?: string) =>
    new Request("https://w.dev/", { method: "POST", body: JSON.stringify(body), headers: secret ? { "x-telegram-bot-api-secret-token": secret } : {} });
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;

  it("rejects a wrong webhook secret with 401", async () => {
    const res = await worker.fetch(post(update(42, "/list"), "nope"), await seededEnv(), ctx);
    expect(res.status).toBe(401);
  });
  it("ignores messages from other chats", async () => {
    const m = mockFetch({ "https://api.telegram.org/": () => new Response("{}") });
    vi.stubGlobal("fetch", m.fn);
    const res = await worker.fetch(post(update(999, "/list"), "hook-secret"), await seededEnv(), ctx);
    expect(res.status).toBe(200);
    await Promise.all(pending);
    expect(m.calls.length).toBe(0);
  });
  it("replies to the owner's command", async () => {
    const sent: any[] = [];
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": async (r) => { sent.push(await r.json()); return new Response("{}"); } }).fn);
    const res = await worker.fetch(post(update(42, "/list"), "hook-secret"), await seededEnv(), ctx);
    expect(res.status).toBe(200);
    await Promise.all(pending);
    expect(sent[0]).toMatchObject({ chat_id: "42" });
  });
  it("answers GET / with ok", async () => {
    const res = await worker.fetch(new Request("https://w.dev/"), await seededEnv(), ctx);
    expect(await res.text()).toBe("ok");
  });
});

describe("commands — review fixes", () => {
  it("/list before the first scheduled check shows the three starter sources", async () => {
    const out = await handleCommand(makeEnv(), "/list");
    expect(out).toContain("OpenAI News");
    expect(out).toContain("The Batch");
  });
  it("an internal error is reported with HTML escaped so Telegram accepts it", async () => {
    const env = await seededEnv();
    (env.STATE as any).get = async () => { throw new Error("bad <thing> & co"); };
    const sent: any[] = [];
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": async (r) => { sent.push(await r.json()); return new Response("{}"); } }).fn);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    const req = new Request("https://w.dev/", { method: "POST", body: JSON.stringify({ message: { chat: { id: 42 }, text: "/list" } }), headers: { "x-telegram-bot-api-secret-token": "hook-secret" } });
    await worker.fetch(req, env, ctx);
    await Promise.all(pending);
    expect(sent[0].text).toContain("bad &lt;thing&gt; &amp; co");
  });
});

describe("/add without https://", () => {
  const stubSite = (sent: string[] = []) =>
    vi.stubGlobal("fetch", mockFetch({
      "https://ex.com/blog/p1": () => new Response("<title>P1</title>"),
      "https://ex.com/blog": () => new Response(`<title>Ex</title><a href="/blog/p1">P1</a>`, { headers: { "content-type": "text/html" } }),
      "https://www.ex.com/news": () => new Response(`<title>Ex News</title>`, { headers: { "content-type": "text/html" } }),
      "https://generativelanguage.googleapis.com/": () => new Response("{}"),
      "https://api.telegram.org/": async (r) => { sent.push(((await r.json()) as any).text); return new Response("{}"); },
    }).fn);

  it("adds https:// to a bare address", async () => {
    const env = await seededEnv();
    stubSite();
    const out = await handleCommand(env, "/add ex.com/blog");
    expect(out).toContain("Added");
    expect((await getSources(env))[0].url).toBe("https://ex.com/blog");
  });
  it("accepts a www. address with a custom name", async () => {
    const env = await seededEnv();
    stubSite();
    await handleCommand(env, "/add www.ex.com/news Ex News Desk");
    expect((await getSources(env))[0]).toMatchObject({ url: "https://www.ex.com/news", name: "Ex News Desk" });
  });
  it("still accepts full http(s) links unchanged", async () => {
    const env = await seededEnv();
    stubSite();
    await handleCommand(env, "/add https://ex.com/blog");
    expect((await getSources(env))[0].url).toBe("https://ex.com/blog");
  });
  it("spots a duplicate typed without https://", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "A", "https://a.com/news")]);
    expect(await handleCommand(env, "/add a.com/news")).toMatch(/already/i);
  });
  it("rejects things that are not web addresses", async () => {
    const env = await seededEnv();
    for (const bad of ["/add hello", "/add ftp://ex.com/x", "/add localhost/news"]) {
      expect(await handleCommand(env, bad)).toMatch(/link/i);
    }
    expect(await getSources(env)).toEqual([]);
  });
});

describe("menu commands that need input (/add, /remove with nothing after them)", () => {
  it("/add alone asks for the link and waits; the next message is used as the link", async () => {
    const env = await seededEnv();
    vi.stubGlobal("fetch", mockFetch({
      "https://ex.com/blog/p1": () => new Response("<title>P1</title>"),
      "https://ex.com/blog": () => new Response(`<title>Ex</title><a href="/blog/p1">P1</a>`, { headers: { "content-type": "text/html" } }),
      "https://generativelanguage.googleapis.com/": () => new Response("{}"),
      "https://api.telegram.org/": () => new Response("{}"),
    }).fn);
    const ask = await handleMessage(env, "/add");
    expect(ask.html).toMatch(/link/i);
    expect(ask.awaitInput).toBeTruthy();
    expect(await getSources(env)).toEqual([]);
    const done = await handleMessage(env, "ex.com/blog My Blog");
    expect(done.html).toContain("Added");
    expect((await getSources(env))[0]).toMatchObject({ url: "https://ex.com/blog", name: "My Blog" });
    // the wait is over: a further plain message just shows help
    expect((await handleMessage(env, "ex.com/other")).html).toContain("/add");
  });

  it("/remove alone lists the sources and asks for a number; the next message picks one", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "Alpha", "https://a.com"), s("b", "Beta", "https://b.com")]);
    const ask = await handleMessage(env, "/remove");
    expect(ask.html).toContain("1. <b>Alpha</b>");
    expect(ask.html).toMatch(/number/i);
    expect(ask.awaitInput).toBeTruthy();
    expect((await handleMessage(env, "2")).html).toContain("Removed <b>Beta</b>");
    expect((await getSources(env)).map((x) => x.id)).toEqual(["a"]);
  });

  it("/remove alone with no sources doesn't wait for input", async () => {
    const env = await seededEnv();
    const r = await handleMessage(env, "/remove");
    expect(r.awaitInput).toBeUndefined();
    expect(r.html).toMatch(/no sources/i);
  });

  it("'cancel' stops waiting without doing anything", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "Alpha", "https://a.com")]);
    await handleMessage(env, "/remove");
    expect((await handleMessage(env, "cancel")).html).toMatch(/cancel/i);
    expect((await handleMessage(env, "1")).html).toContain("/add"); // no longer waiting
    expect((await getSources(env)).length).toBe(1);
  });

  it("sending a different command stops waiting", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "Alpha", "https://a.com")]);
    await handleMessage(env, "/remove");
    await handleMessage(env, "/list");
    expect((await handleMessage(env, "1")).html).toContain("/add");
    expect((await getSources(env)).length).toBe(1);
  });

  it("/add with the link included still works in one go", async () => {
    const env = await seededEnv();
    await saveSources(env, [s("a", "A", "https://a.com/news")]);
    const r = await handleMessage(env, "/add a.com/news");
    expect(r.html).toMatch(/already/i);
    expect(r.awaitInput).toBeUndefined();
  });

  it("the webhook sends the question as a reply prompt with a hint", async () => {
    const sent: any[] = [];
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": async (r) => { sent.push(await r.json()); return new Response("{}"); } }).fn);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    const req = new Request("https://w.dev/", { method: "POST", body: JSON.stringify({ message: { chat: { id: 42 }, text: "/add" } }), headers: { "x-telegram-bot-api-secret-token": "hook-secret" } });
    await worker.fetch(req, await seededEnv(), ctx);
    await Promise.all(pending);
    expect(sent[0].reply_markup).toMatchObject({ force_reply: true });
    expect(sent[0].reply_markup.input_field_placeholder.length).toBeLessThanOrEqual(64);
  });
});
