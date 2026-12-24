import { describe, it, expect, vi, afterEach } from "vitest";
import { parseRepo, updatesLink, CALLER_WORKFLOW } from "../src/updates";
import { handleMessage } from "../src/commands";
import { WELCOME, BOT_COMMANDS } from "../src/owner";
import { VERSION } from "../src/version";
import worker from "../src/index";
import { makeEnv, mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());
const seededEnv = async () => { const env = makeEnv(); await env.STATE.put("seeded", "1"); return env; };

describe("parseRepo", () => {
  it.each([
    ["github.com/amy/finance-news-bot", "amy/finance-news-bot"],
    ["https://github.com/amy/finance-news-bot/", "amy/finance-news-bot"],
    ["https://github.com/amy/finance-news-bot.git", "amy/finance-news-bot"],
    ["https://github.com/amy/finance-news-bot/tree/main", "amy/finance-news-bot"],
    ["amy/finance-news-bot", "amy/finance-news-bot"],
    ["  www.github.com/Amy-Lee/news_bot.v2 ", "Amy-Lee/news_bot.v2"],
  ])("reads %s", (input, expected) => {
    const r = parseRepo(input)!;
    expect(`${r.owner}/${r.repo}`).toBe(expected);
  });
  it.each(["hello", "github.com/amy", "https://gitlab.com/amy/bot", "amy/..", ""])("rejects %s", (input) => {
    expect(parseRepo(input)).toBeUndefined();
  });
});

describe("updatesLink", () => {
  it("opens GitHub's new-file page in the copy, pre-filled with the tiny update workflow", () => {
    const url = new URL(updatesLink({ owner: "amy", repo: "finance-news-bot" }));
    expect(url.origin + url.pathname).toBe("https://github.com/amy/finance-news-bot/new/main");
    expect(url.searchParams.get("filename")).toBe(".github/workflows/update-from-original.yml");
    expect(url.searchParams.get("value")).toBe(CALLER_WORKFLOW);
    expect(url.toString().length).toBeLessThan(1500); // short enough for a Telegram button
  });
});

describe("/updates and /version", () => {
  it("/updates alone asks for the repo address, then replies with a one-tap button", async () => {
    const env = await seededEnv();
    const ask = await handleMessage(env, "/updates");
    expect(ask.html).toMatch(/github/i);
    expect(ask.awaitInput).toBeTruthy();
    const done = await handleMessage(env, "github.com/amy/finance-news-bot");
    expect(done.button?.url).toBe(updatesLink({ owner: "amy", repo: "finance-news-bot" }));
    expect(done.html).toMatch(/Commit changes/);
  });

  it("/updates with the address works in one go, and a bad address gets a clear reply", async () => {
    const env = await seededEnv();
    expect((await handleMessage(env, "/updates amy/finance-news-bot")).button?.url).toContain("github.com/amy/finance-news-bot/new/main");
    const bad = await handleMessage(env, "/updates hello");
    expect(bad.button).toBeUndefined();
    expect(bad.html).toMatch(/github\.com\/your-github-username\/your-bot/);
  });

  it("/version says which release the bot runs", async () => {
    const r = await handleMessage(await seededEnv(), "/version");
    expect(r.html).toContain(VERSION);
  });

  it("the menu, help and welcome mention /updates and /version", async () => {
    expect(BOT_COMMANDS.map((c) => c.command)).toEqual(expect.arrayContaining(["updates", "version"]));
    expect(WELCOME).toContain("/updates");
    expect((await handleMessage(await seededEnv(), "/help")).html).toMatch(/\/updates[\s\S]*\/version|\/version[\s\S]*\/updates/);
  });

  it("the webhook sends the link as a tappable button", async () => {
    const sent: any[] = [];
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": async (r) => { sent.push(await r.json()); return new Response("{}"); } }).fn);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    await worker.fetch(new Request("https://w.dev/", { method: "POST", body: JSON.stringify({ message: { chat: { id: 42 }, text: "/updates amy/x" } }), headers: { "x-telegram-bot-api-secret-token": "hook-secret" } }), await seededEnv(), ctx);
    await Promise.all(pending);
    expect(sent[0].reply_markup.inline_keyboard[0][0].url).toContain("github.com/amy/x/new/main");
  });
});
