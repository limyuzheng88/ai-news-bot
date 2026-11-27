import type { Env, Item, Summary } from "./types";

export const MAX_ARTICLE_CHARS = 8000;

const PROMPT = `You help a busy professional build general knowledge of AI.
Read the article below and reply with JSON only, in this exact shape:
{"summary": "...", "concept": "..."}
- "summary": 3 short sentences in plain English: what was announced or argued, and why it matters.
- "concept": pick ONE technical idea from the article and explain it for a non-specialist in 1-2 sentences, starting with the term itself (e.g. "Context window: ...").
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

/** Returns null on any failure so callers can still send title + link. */
export async function summarize(env: Env, item: Item, articleText: string): Promise<Summary | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: `${PROMPT}\n\nTitle: ${item.title}\nURL: ${item.url}\n\nArticle:\n${articleText.slice(0, MAX_ARTICLE_CHARS)}` }],
          },
        ],
        generationConfig: { responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      console.warn("gemini error", res.status, (await res.text()).slice(0, 300));
      return null;
    }
    const data: any = await res.json();
    const text: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("");
    return parseSummary(text);
  } catch (e) {
    console.warn("gemini failed", String(e));
    return null;
  }
}
