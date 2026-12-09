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

describe("summarize — retries and fallback model", () => {
  const ok = () => new Response(geminiReply('{"summary":"S","concept":"C: x"}'));
  const status = (n: number) => () => new Response("busy", { status: n });
  const noWait = async () => {};
  const env = () => makeEnv({ GEMINI_MODEL: "model-a", GEMINI_FALLBACK_MODELS: "model-b" });
  const item = { url: "https://x.com/a", title: "T" };

  /** Answers each Gemini call from a script; records which model was called. */
  function script(steps: Array<() => Response>) {
    const models: string[] = [];
    let i = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      models.push(url.match(/models\/([^:]+):/)![1]);
      return (steps[i++] ?? status(500))();
    });
    return models;
  }

  it("retries the same model once after a 503 (server busy) and succeeds", async () => {
    const models = script([status(503), ok]);
    expect(await summarize(env(), item, "text", noWait)).toEqual({ summary: "S", concept: "C: x" });
    expect(models).toEqual(["model-a", "model-a"]);
  });

  it("falls back to the next model when the first keeps failing", async () => {
    const models = script([status(503), status(503), ok]);
    expect(await summarize(env(), item, "text", noWait)).not.toBeNull();
    expect(models).toEqual(["model-a", "model-a", "model-b"]);
  });

  it("skips straight to the fallback when a model doesn't exist (404)", async () => {
    const models = script([status(404), ok]);
    expect(await summarize(env(), item, "text", noWait)).not.toBeNull();
    expect(models).toEqual(["model-a", "model-b"]);
  });

  it("gives up (title + link only) when every model fails", async () => {
    const models = script([status(503), status(503), status(503), status(503)]);
    expect(await summarize(env(), item, "text", noWait)).toBeNull();
    expect(models).toEqual(["model-a", "model-a", "model-b", "model-b"]);
  });

  it("works with no fallback configured", async () => {
    const models = script([status(429), status(429)]);
    expect(await summarize(makeEnv({ GEMINI_MODEL: "model-a" }), item, "text", noWait)).toBeNull();
    expect(models).toEqual(["model-a", "model-a"]);
  });

  it("ignores the model's hidden 'thought' parts when reading the answer", async () => {
    script([() => new Response(JSON.stringify({ candidates: [{ content: { parts: [
      { text: "thinking about it {", thought: true },
      { text: '{"summary":"S","concept":"C: x"}' },
    ] } }] }))]);
    expect(await summarize(env(), item, "text", noWait)).toEqual({ summary: "S", concept: "C: x" });
  });
});
