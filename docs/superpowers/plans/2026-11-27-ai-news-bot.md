# AI News Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Cloudflare Worker Telegram bot that checks AI news sources every 3 hours and sends new posts with Gemini summaries, managed via chat commands, with GitHub CI/CD.

**Architecture:** One TypeScript Worker. `fetch` = Telegram webhook (commands); `scheduled` = cron check. Pure parsing/formatting modules are unit-tested; I/O (KV, fetch) is injected via `Env` and mocked in tests.

**Tech Stack:** TypeScript, Cloudflare Workers + KV, Wrangler 4, Vitest, Gemini REST API, Telegram Bot API, GitHub Actions.

**Spec:** `docs/design.md`

## Global Constraints
- Free plan: 10 ms CPU/invocation, 50 subrequests/invocation, KV 1,000 writes/day.
- Cron: `0 */3 * * *`.
- Max new items delivered per source per run: 3; max total per run: 8 (`MAX_ITEMS_PER_RUN`).
- Seen list cap: 300 URLs per source.
- Article text sent to Gemini truncated to 8,000 chars. Default model var `GEMINI_MODEL = "gemini-flash-latest"`.
- Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ALLOWED_CHAT_ID`. Never committed.
- Seed sources: OpenAI News `https://openai.com/news/rss.xml`, Anthropic News `https://www.anthropic.com/news`, The Batch `https://www.deeplearning.ai/the-batch/`.

## Review Focus
1. Relative links / links with query strings or fragments on listing pages → normalised to absolute URLs without fragment, deduped (Task 2 test `normalises relative links`).
2. A source that times out or returns 4xx/5xx → others still processed; user not spammed with errors (Task 5 test `one failing source does not stop others`).
3. HTML special chars in titles (`&`, `<`) → Telegram message still sends (Task 4 test `escapes html`).
4. `/remove` with out-of-range or non-numeric index → friendly error, no change (Task 6 test).
5. Gemini returns non-JSON or wraps in ```json fences → parsed or falls back to title+link (Task 3 test).

---

### Task 1: Scaffold + types + store
**Files:** Create `package.json`, `tsconfig.json`, `wrangler.toml`, `vitest.config.ts`, `.gitignore`, `src/types.ts`, `src/store.ts`; Test `test/store.test.ts`, `test/helpers.ts` (in-memory KV mock).
**Interfaces — Produces:**
- `interface Env { STATE: KVNamespace; TELEGRAM_BOT_TOKEN; TELEGRAM_WEBHOOK_SECRET; GEMINI_API_KEY; ALLOWED_CHAT_ID; GEMINI_MODEL }`
- `interface Source { id: string; name: string; url: string; feedUrl?: string; kind: "feed"|"page"; addedAt: string }`
- `interface Item { url: string; title: string }`
- `getSources(env): Promise<Source[]>`, `saveSources(env, s)`, `getSeen(env, id): Promise<string[]>`, `saveSeen(env, id, urls)` (keeps newest 300).
- [ ] Test: save/get round-trip; `saveSeen` with 350 URLs keeps last 300; `getSources` on empty KV returns `[]`.
- [ ] Implement, run `npm test`, commit.

### Task 2: Parsing (`src/parse.ts`)
**Produces:** `isFeed(contentType, body): boolean`; `findFeedLink(html, baseUrl): string|undefined`; `parseFeed(xml): Item[]` (RSS `<item>` and Atom `<entry>`, CDATA, entity decode); `extractArticleLinks(html, pageUrl): Item[]` (same host; path starts with listing path or contains `/news/`,`/blog/`,`/research/`,`/the-batch/`,`/index/`; excludes listing URL itself, `/page/N`, tag/category pages; title from anchor text stripped of tags, fallback to slug); `htmlToText(html, max): string`.
- [ ] Tests: RSS fixture → items in order; Atom fixture with `<link href>`; `findFeedLink` resolves relative href; `normalises relative links` (drops `#frag`, dedupes); excludes `/page/2`; `htmlToText` strips script/style and truncates.
- [ ] Implement, test, commit.

### Task 3: Summariser (`src/summarize.ts`)
**Produces:** `parseSummary(text): {summary: string; concept: string} | null`; `summarize(env, item, articleText): Promise<{summary,concept}|null>` (POST `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, header `x-goog-api-key`, `responseMimeType: application/json`; returns null on any error).
- [ ] Tests: plain JSON parsed; fenced JSON parsed; garbage → null; `summarize` with mocked fetch 500 → null.
- [ ] Implement, test, commit.

### Task 4: Telegram (`src/telegram.ts`)
**Produces:** `escapeHtml(s)`; `formatPost(source, item, sum|null): string` (bold title link, source name, summary, `💡 Key concept:` line); `sendMessage(env, chatId, html): Promise<boolean>` (disable preview false).
- [ ] Tests: `escapes html`; format with and without summary.
- [ ] Implement, test, commit.

### Task 5: Source resolution + check run (`src/sources.ts`, `src/check.ts`)
**Produces:** `resolveSource(url, name?): Promise<Source>` (fetch; feed → kind feed; HTML with feed link → feed; else page); `fetchItems(source): Promise<Item[]>`; `runCheck(env, opts?: {onlySourceId?: string}): Promise<{sent: number; errors: string[]}>` — first run seeds defaults when `sources` empty; for each source: fetch items, new = not in seen; if seen empty (first time) mark all seen and send only newest 1; else send up to 3 oldest-first; global cap 8; fetch article + summarize; save seen only when changed.
- [ ] Tests (mocked fetch): new item sent and marked seen; second run sends nothing; first-time source sends 1 of 10; `one failing source does not stop others`.
- [ ] Implement, test, commit.

### Task 6: Commands + worker entry (`src/commands.ts`, `src/index.ts`)
**Produces:** `handleCommand(env, text): Promise<string>`; `index.ts` default export `{ fetch, scheduled }`. `fetch`: POST only, secret header must equal `TELEGRAM_WEBHOOK_SECRET` (else 401), chat id must equal `ALLOWED_CHAT_ID` (else silently 200); `GET /` → "ok". `scheduled` → `ctx.waitUntil(runCheck(env))`. `/check` runs check and replies with count; `/add` validates http(s) URL, rejects duplicates.
- [ ] Tests: `/list` empty and populated; `/add` bad URL; `/add` duplicate; `/remove 9` out of range; `/remove x`; wrong secret → 401; other chat → ignored.
- [ ] Implement, test, `npm run typecheck`, commit.

### Task 7: CI/CD + README
**Files:** `.github/workflows/ci.yml` (push + PR: `npm ci`, typecheck, test), `.github/workflows/deploy.yml` (push to main: test then `cloudflare/wrangler-action@v3` with `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`), `README.md` (setup: BotFather, AI Studio key, Cloudflare account + KV create, secrets, webhook `setWebhook` with `secret_token`, find chat id, GitHub secrets, branch protection).
- [ ] Validate YAML parses; `npx wrangler deploy --dry-run` succeeds; commit.
