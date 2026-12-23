import type { Env, Item, Summary } from "./types";

export const MAX_ARTICLE_CHARS = 8000;

// Topic-neutral on purpose: the same bot code is used for feeds on any subject.
const PROMPT = `You help a busy reader stay informed and learn something from each article they read.
Read the article below and reply with JSON only, in this exact shape:
{"summary": "...", "concept": "..."}
- "summary": 3 short sentences in plain English: what was announced or argued, and why it matters.
- "concept": pick ONE key term or idea from the article that a non-specialist may not know, and explain it in 1-2 sentences, starting with the term itself (e.g. "Context window: ..." or "Yield curve: ...").
Do not invent facts that are not in the article.`;

export function parseSummary(text: string): Summary | null {
  const body = text.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const o = JSON.parse(body.slice(start, end + 1));
    if (typeof o.summary === "string" && typeof o.concept === "string" && o.summary.trim() && o.concept.trim()) {
      return { summary: o.summary.trim(), concept: o.concept.trim() };
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** Gemini answers with these when it is busy or briefly unavailable: worth one more try. */
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const ATTEMPTS_PER_MODEL = 2;
const RETRY_DELAY_MS = 2_000;
const CALL_TIMEOUT_MS = 20_000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function modelsToTry(env: Env): string[] {
  const all = [env.GEMINI_MODEL, ...(env.GEMINI_FALLBACK_MODELS ?? "").split(",")].map((m) => m.trim()).filter(Boolean);
  return [...new Set(all)];
}

type Attempt = { summary: Summary | null; retry: boolean };

async function callModel(env: Env, model: string, prompt: string): Promise<Attempt> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn("gemini error", model, res.status, (await res.text()).slice(0, 300));
      return { summary: null, retry: RETRYABLE.has(res.status) };
    }
    const data: any = await res.json();
    const text: string = (data?.candidates?.[0]?.content?.parts ?? [])
      .filter((p: any) => !p?.thought) // skip the model's internal reasoning, keep the answer
      .map((p: any) => p?.text ?? "")
      .join("");
    const summary = parseSummary(text);
    if (!summary) console.warn("gemini unparseable reply", model, text.slice(0, 200));
    return { summary, retry: false };
  } catch (e) {
    console.warn("gemini failed", model, String(e)); // network error or timeout
    return { summary: null, retry: true };
  }
}

/**
 * Tries each model in turn (GEMINI_MODEL, then GEMINI_FALLBACK_MODELS), retrying a model once
 * when Gemini reports it is busy. Returns null if all fail, so callers still send title + link.
 */
export async function summarize(
  env: Env,
  item: Item,
  articleText: string,
  sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<Summary | null> {
  const prompt = `${PROMPT}\n\nTitle: ${item.title}\nURL: ${item.url}\n\nArticle:\n${articleText.slice(0, MAX_ARTICLE_CHARS)}`;
  for (const model of modelsToTry(env)) {
    for (let attempt = 1; attempt <= ATTEMPTS_PER_MODEL; attempt++) {
      const r = await callModel(env, model, prompt);
      if (r.summary) return r.summary;
      if (!r.retry) break; // e.g. model not found, or an unusable reply: move to the next model
      if (attempt < ATTEMPTS_PER_MODEL) await sleep(RETRY_DELAY_MS);
    }
  }
  // Error level so Cloudflare Issues picks it up; single retries above stay warnings.
  console.error("summary failed: every Gemini model failed", { models: modelsToTry(env), url: item.url });
  return null;
}
