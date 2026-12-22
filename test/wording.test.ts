import { describe, it, expect, vi, afterEach } from "vitest";
import { summarize } from "../src/summarize";
import { HELP } from "../src/commands";
import { WELCOME } from "../src/owner";
import { makeEnv } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("wording works for any topic", () => {
  it("the summary instructions don't assume the topic is AI", async () => {
    let prompt = "";
    vi.stubGlobal("fetch", async (_i: RequestInfo | URL, init?: RequestInit) => {
      prompt = JSON.parse(String(init?.body)).contents[0].parts[0].text;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary":"S","concept":"C: x"}' }] } }] }));
    });
    await summarize(makeEnv(), { url: "https://x.com/a", title: "Rates rise again" }, "The central bank raised rates.", async () => {});
    const instructions = prompt.split("Title:")[0];
    expect(instructions).not.toMatch(/\bAI\b/);
    expect(instructions).not.toMatch(/technical idea/i);
    expect(instructions).toMatch(/key term or idea/i);
  });

  it("help and welcome say new posts are checked every 15 minutes", () => {
    for (const text of [HELP, WELCOME]) {
      expect(text).toMatch(/every 15 minutes/);
      expect(text).not.toMatch(/3 hours|few hours/);
    }
  });

  it("the welcome explains the starter sources are AI ones that can be removed", () => {
    expect(WELCOME).toMatch(/\/remove/);
    expect(WELCOME).toMatch(/OpenAI, Anthropic and The Batch/);
  });
});
