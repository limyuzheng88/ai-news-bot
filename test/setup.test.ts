import { describe, it, expect, vi, afterEach } from "vitest";
import worker from "../src/index";
import { runCheck } from "../src/check";
import { getOwnerChatId, webhookSecret } from "../src/owner";
import { saveSources, saveSeen, getSeen } from "../src/store";
import { makeEnv, mockFetch } from "./helpers";
import type { Env, Source } from "../src/types";

afterEach(() => vi.unstubAllGlobals());

/** A friend's fresh copy: only the bot token and Gemini key were entered. */
const freshEnv = (): Env => makeEnv({ TELEGRAM_WEBHOOK_SECRET: undefined, ALLOWED_CHAT_ID: undefined });

const ctxWith = (pending: Promise<unknown>[]) =>
  ({ waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} }) as unknown as ExecutionContext;

function telegram(opts: { getMeOk?: boolean } = {}) {
  const calls: { method: string; body: any }[] = [];
  vi.stubGlobal("fetch", mockFetch({
    "https://api.telegram.org/": async (r) => {
      const method = new URL(r.url).pathname.split("/").pop()!;
      const body = await r.json().catch(() => ({}));
      calls.push({ method, body });
      if (method === "getMe") {
        return opts.getMeOk === false
          ? new Response('{"ok":false,"description":"Unauthorized"}', { status: 401 })
          : new Response('{"ok":true,"result":{"username":"amy_news_bot"}}');
      }
      return new Response('{"ok":true}');
    },
  }).fn);
  return calls;
}

const post = async (env: Env, chatId: number, text: string, secret?: string, chatType = "private") => {
  const pending: Promise<unknown>[] = [];
  const res = await worker.fetch(
    new Request("https://amy-bot.amy.workers.dev/", {
      method: "POST",
      body: JSON.stringify({ message: { chat: { id: chatId, type: chatType }, text } }),
      headers: { "x-telegram-bot-api-secret-token": secret ?? (await webhookSecret(env)) },
    }),
    env,
    ctxWith(pending),
  );
  await Promise.all(pending);
  return res;
};

const visitSetup = async (env: Env) => {
  const pending: Promise<unknown>[] = [];
  const res = await worker.fetch(new Request("https://amy-bot.amy.workers.dev/"), env, ctxWith(pending));
  await Promise.all(pending);
  return res;
};

describe("self-setup for a friend's copy", () => {
  it("derives a webhook secret from the bot token when none is configured", async () => {
    const a = await webhookSecret(freshEnv());
    expect(a).toMatch(/^[A-Za-z0-9_-]{32,256}$/); // characters Telegram accepts
    expect(a).toBe(await webhookSecret(freshEnv()));
    expect(a).not.toBe(await webhookSecret(makeEnv({ TELEGRAM_WEBHOOK_SECRET: undefined, TELEGRAM_BOT_TOKEN: "other" })));
    expect(await webhookSecret(makeEnv())).toBe("hook-secret"); // an explicit secret still wins
  });

  it("first visit connects the bot to Telegram and shows an 'Open your bot' link", async () => {
    const env = freshEnv();
    const calls = telegram();
    const res = await visitSetup(env);
    const html = await res.text();
    const hook = calls.find((c) => c.method === "setWebhook")!;
    expect(hook.body.url).toBe("https://amy-bot.amy.workers.dev/");
    expect(hook.body.secret_token).toBe(await webhookSecret(env));
    expect(calls.some((c) => c.method === "setMyCommands")).toBe(true);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(html).toMatch(/https:\/\/t\.me\/amy_news_bot\?start=[A-Za-z0-9_-]{16,64}/);
  });

  it("shows a clear message when the bot token is wrong", async () => {
    telegram({ getMeOk: false });
    const html = await (await visitSetup(freshEnv())).text();
    expect(html).toMatch(/bot token/i);
    expect(html).not.toContain("t.me/");
  });

  it("tapping the link (/start <code>) makes that person the owner; others stay ignored", async () => {
    const env = freshEnv();
    const calls = telegram();
    const html = await (await visitSetup(env)).text();
    const code = html.match(/\?start=([A-Za-z0-9_-]+)/)![1];

    await post(env, 999, "/start wrong-code");
    expect(await getOwnerChatId(env)).toBeUndefined();

    await post(env, 77, `/start ${code}`);
    expect(await getOwnerChatId(env)).toBe("77");
    const welcome = calls.filter((c) => c.method === "sendMessage").at(-1)!;
    expect(welcome.body.chat_id).toBe("77");
    expect(welcome.body.text).toMatch(/all set/i);

    const before = calls.length;
    await post(env, 88, "/list");
    expect(calls.length).toBe(before); // stranger ignored
    await post(env, 77, "/list");
    expect(calls.at(-1)!.body.chat_id).toBe("77");

    // after claiming, the page reveals nothing and the old code no longer works
    expect(await (await visitSetup(env)).text()).not.toContain("t.me/");
    await post(env, 99, `/start ${code}`);
    expect(await getOwnerChatId(env)).toBe("77");
  });

  it("a group chat can't claim the bot", async () => {
    const env = freshEnv();
    telegram();
    const code = (await (await visitSetup(env)).text()).match(/\?start=([A-Za-z0-9_-]+)/)![1];
    await post(env, -100123, `/start ${code}`, undefined, "supergroup");
    expect(await getOwnerChatId(env)).toBeUndefined();
  });

  it("rejects webhook calls without the right secret", async () => {
    telegram();
    const res = await post(freshEnv(), 77, "/list", "nope");
    expect(res.status).toBe(401);
  });

  it("scheduled checks wait until someone owns the bot, then send to them", async () => {
    const env = freshEnv();
    await env.STATE.put("seeded", "1");
    const blog: Source = { id: "b", name: "Blog", url: "https://blog.ex/posts", kind: "page", addedAt: "t" };
    await saveSources(env, [blog]);
    await saveSeen(env, "b", ["https://blog.ex/posts/p1"]);
    const sent: any[] = [];
    vi.stubGlobal("fetch", mockFetch({
      "https://blog.ex/posts/p": () => new Response("<p>x</p>"),
      "https://blog.ex/posts": () => new Response(`<a href="/posts/p2">P2</a><a href="/posts/p1">P1</a>`),
      "https://generativelanguage.googleapis.com/": () => new Response("{}", { status: 500 }),
      "https://api.telegram.org/": async (r) => { sent.push(await r.json()); return new Response("{}"); },
    }).fn);
    expect((await runCheck(env)).sent).toBe(0);
    expect(await getSeen(env, "b")).toEqual(["https://blog.ex/posts/p1"]); // nothing consumed
    await env.STATE.put("owner", "77");
    expect((await runCheck(env)).sent).toBe(1);
    expect(sent[0].chat_id).toBe("77");
  });

  it("your own setup is unchanged: ALLOWED_CHAT_ID wins and the page just says ok", async () => {
    const env = makeEnv();
    const calls = telegram();
    expect(await getOwnerChatId(env)).toBe("42");
    expect(await (await visitSetup(env)).text()).toBe("ok");
    expect(calls.length).toBe(0);
  });
});

describe("setup page: automatic updates box", () => {
  async function loadPage() {
    telegram();
    const html = await (await visitSetup(freshEnv())).text(); // served at https://amy-bot.amy.workers.dev/
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
    const listeners: Record<string, () => void> = {};
    const field = (value = "") => ({ value, addEventListener: (_: string, fn: () => void) => { listeners[Object.keys(listeners).length] = fn; } });
    const user = field();
    const repo = field(html.match(/id="ghrepo"[^>]*value="([^"]*)"/)?.[1] ?? "");
    const btn: any = { style: {}, href: "#" };
    const document = { getElementById: (id: string) => ({ ghuser: user, ghrepo: repo } as any)[id] ?? btn };
    new Function("document", "URLSearchParams", script)(document, URLSearchParams);
    const fire = () => Object.values(listeners).forEach((fn) => fn());
    return { html, user, repo, btn, fire };
  }

  it("asks only for the GitHub username: the repo name is pre-filled from the bot's own address", async () => {
    const { html, repo } = await loadPage();
    expect(html).toContain('placeholder="your-github-username"');
    expect(repo.value).toBe("amy-bot");
  });

  it("builds the same one-tap link as /updates once the username is typed", async () => {
    const { user, btn, fire } = await loadPage();
    const { updatesLink } = await import("../src/updates");
    fire();
    expect(btn.href).toBe("#"); // nothing typed yet
    user.value = "amy"; fire();
    expect(btn.href).toBe(updatesLink({ owner: "amy", repo: "amy-bot" }));
    expect(btn.style.pointerEvents).toBe("auto");
  });

  it("also accepts a full GitHub address pasted into the username box", async () => {
    const { user, btn, fire } = await loadPage();
    const { updatesLink } = await import("../src/updates");
    user.value = "https://github.com/amy/finance-news-bot"; fire();
    expect(btn.href).toBe(updatesLink({ owner: "amy", repo: "finance-news-bot" }));
  });

  it("shows both steps on one page: open the bot, then turn on updates", async () => {
    const { html } = await loadPage();
    expect(html.indexOf("Open @amy_news_bot")).toBeGreaterThan(-1);
    expect(html.indexOf("Open @amy_news_bot")).toBeLessThan(html.indexOf("Turn on automatic updates"));
    expect(html).toMatch(/Step 1[\s\S]*Step 2/);
  });
});
