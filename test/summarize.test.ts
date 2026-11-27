import { describe, it, expect, vi, afterEach } from "vitest";
import { parseSummary, summarize } from "../src/summarize";
import { makeEnv, mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const geminiReply = (text: string) =>
  JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] });

describe("parseSummary", () => {
  it("parses plain JSON", () => {
    expect(parseSummary('{"summary":"S","concept":"C"}')).toEqual({ summary: "S", concept: "C" });
  });
  it("parses JSON wrapped in ```json fences", () => {
    expect(parseSummary('```json\n{"summary":"S","concept":"C"}\n```')).toEqual({ summary: "S", concept: "C" });
  });
  it("returns null for garbage or missing fields", () => {
    expect(parseSummary("sorry, I can't")).toBeNull();
    expect(parseSummary('{"summary":"only"}')).toBeNull();
  });
});

describe("summarize", () => {
  it("calls Gemini with key header and returns parsed summary", async () => {
    const m = mockFetch({
      "https://generativelanguage.googleapis.com/": () =>
        new Response(geminiReply('{"summary":"Three lines","concept":"RLHF: ..."}')),
    });
    vi.stubGlobal("fetch", m.fn);
    const r = await summarize(makeEnv(), { url: "https://x.com/a", title: "T" }, "article text");
    expect(r).toEqual({ summary: "Three lines", concept: "RLHF: ..." });
    expect(m.calls[0].url).toContain("/models/gemini-flash-latest:generateContent");
    expect(m.calls[0].headers.get("x-goog-api-key")).toBe("gem-key");
    // Gemini 3.6+ rejects deprecated sampling params such as temperature.
    const body: any = await m.calls[0].json();
    expect(body.generationConfig).toEqual({ responseMimeType: "application/json" });
  });
  it("returns null when Gemini errors", async () => {
    vi.stubGlobal("fetch", mockFetch({ "https://generativelanguage.googleapis.com/": () => new Response("x", { status: 500 }) }).fn);
    expect(await summarize(makeEnv(), { url: "u", title: "T" }, "text")).toBeNull();
  });
});
