import { describe, it, expect, vi, afterEach } from "vitest";
import { escapeHtml, formatPost, sendMessage, sendMessageStatus } from "../src/telegram";
import { makeEnv, mockFetch } from "./helpers";
import type { Source } from "../src/types";

afterEach(() => vi.unstubAllGlobals());
const src: Source = { id: "a", name: "Anthropic News", url: "https://www.anthropic.com/news", kind: "page", addedAt: "t" };

describe("telegram", () => {
  it("escapes html", () => {
    expect(escapeHtml(`a & <b> "q"`)).toBe("a &amp; &lt;b&gt; &quot;q&quot;");
  });
  it("formats a post with summary and key concept", () => {
    const msg = formatPost(src, { url: "https://x.com/a?b=1&c=2", title: "Tools & <agents>" }, { summary: "S1. S2.", concept: "RAG: lookup" });
    expect(msg).toContain(`<b><a href="https://x.com/a?b=1&amp;c=2">Tools &amp; &lt;agents&gt;</a></b>`);
    expect(msg).toContain("Anthropic News");
    expect(msg).toContain("S1. S2.");
    expect(msg).toContain("💡 <b>Key concept:</b> RAG: lookup");
  });
  it("formats a post without summary as title + link only", () => {
    const msg = formatPost(src, { url: "https://x.com/a", title: "T" }, null);
    expect(msg).not.toContain("Key concept");
    expect(msg).toContain('href="https://x.com/a"');
  });
  it("sendMessage posts HTML to the bot API and reports success", async () => {
    const m = mockFetch({ "https://api.telegram.org/": () => new Response('{"ok":true}') });
    vi.stubGlobal("fetch", m.fn);
    expect(await sendMessage(makeEnv(), "42", "<b>hi</b>")).toBe(true);
    expect(m.calls[0].url).toBe("https://api.telegram.org/bottg-token/sendMessage");
    const body: any = await m.calls[0].json();
    expect(body).toMatchObject({ chat_id: "42", text: "<b>hi</b>", parse_mode: "HTML" });
  });
  it("sendMessage returns false on API error", async () => {
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": () => new Response('{"ok":false}', { status: 400 }) }).fn);
    expect(await sendMessage(makeEnv(), "42", "x")).toBe(false);
  });
});

describe("telegram — review fixes", () => {
  it("truncates very long titles and summaries to stay under Telegram's 4096-char limit", () => {
    const msg = formatPost(src, { url: "https://x.com/a", title: "T".repeat(5000) }, { summary: "S".repeat(5000), concept: "C".repeat(5000) });
    expect(msg.length).toBeLessThan(4096);
  });
  it("reports a 400 from Telegram as a permanent rejection", async () => {
    vi.stubGlobal("fetch", mockFetch({ "https://api.telegram.org/": () => new Response("{}", { status: 400 }) }).fn);
    expect(await sendMessageStatus(makeEnv(), "42", "x")).toBe("rejected");
  });
});
