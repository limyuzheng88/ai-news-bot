import { describe, it, expect, vi, afterEach } from "vitest";
import { summarize } from "../src/summarize";
import { sendMessageStatus } from "../src/telegram";
import worker from "../src/index";
import { saveSources, saveSeen } from "../src/store";
import { makeEnv, mockFetch } from "./helpers";

// Cloudflare "Issues" groups error-level logs, so real failures must use console.error.
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const errorsLogged = () => vi.spyOn(console, "error").mockImplementation(() => {});
const quiet = () => { vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "log").mockImplementation(() => {}); };

describe("failures that affect you are logged as errors", () => {
  it("a summary that fails on every model", async () => {
    quiet(); const err = errorsLogged();
    vi.stubGlobal("fetch", mockFetch({ "https://generativelanguage.googleapis.com/": () => new Response("busy", { status: 503 }) }).fn);
    expect(await summarize(makeEnv({ GEMINI_FALLBACK_MODELS: "b" }), { url: "https://x.com/a", title: "T" }, "text", async () => {})).toBeNull();
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toMatch(/summary failed/i);
  });

  it("but a busy model that recovers on retry is only a warning", async () => {
    quiet(); const err = errorsLogged();
    let n = 0;
    vi.stubGlobal("fetch", mockFetch({ "https://generativelanguage.googleapis.com/": () =>
      ++n === 1 ? new Response("busy", { status: 503 })
        : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary":"S","concept":"C: x"}' }] } }] })) }).fn);
    expect(await summarize(makeEnv(), { url: "https://x.com/a", title: "T" }, "text", async () => {})).not.toBeNull();
    expect(err).not.toHaveBeenCalled();
  });

  it("a message Telegram doesn't deliver", async () => {
    quiet(); const err = errorsLogged();
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": () => new Response("{}", { status: 400 }) }).fn);
    expect(await sendMessageStatus(makeEnv(), "42", "x")).toBe("rejected");
    expect(err).toHaveBeenCalledTimes(1);
  });

  it("a source a scheduled check couldn't reach", async () => {
    quiet(); const err = errorsLogged();
    const env = makeEnv();
    await env.STATE.put("seeded", "1");
    await saveSources(env, [{ id: "x", name: "Down Site", url: "https://down.ex/news", kind: "page", addedAt: "t" }]);
    await saveSeen(env, "x", ["https://down.ex/news/old"]);
    vi.stubGlobal("fetch", mockFetch({}).fn); // every site returns 404
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 23), cron: "*/15 * * * *" } as ScheduledController, env, ctx);
    await Promise.all(pending);
    expect(err).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(err.mock.calls[0])).toContain("Down Site");
  });
});
