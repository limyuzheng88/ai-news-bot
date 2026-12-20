# AI News Bot — Design

Date: 2026-11-27 · Status: approved by owner

## Intent
A personal Telegram bot that sends the owner new AI blog posts from sources they choose
(OpenAI, Anthropic, The Batch, …), each with a short summary and one key concept explained,
to build general AI knowledge. Must cost nothing to run. Code lives on GitHub with CI/CD.

## Goals
- Manage sources from Telegram: `/add <url> [name]`, `/list`, `/remove <n>`, `/check`, `/help`.
- Check all sources every 3 hours; deliver each new post as: title, link, 3-line summary,
  "Key concept" line.
- Work with sites that have RSS/Atom feeds (auto-discovered from a normal page URL) and
  sites that don't (scan listing page for same-site article links).
- Adding a source never floods: existing posts are marked seen; only the newest is sent as a sample.
- Only the owner's chat can use the bot.
- CI on every push/PR (typecheck + tests); CD deploys to Cloudflare on push to `main`.

## Non-goals (v1)
Email delivery, weekly digest mode, multiple users, web dashboard.

## Anti-goals
- Spamming the owner (bulk old posts, duplicates).
- Leaking secrets (tokens never in repo or chat).
- Silent breakage: a failing source must not stop the others; summary failure still sends title+link.

## Constraints
- Cloudflare Workers Free: 100k requests/day, 10 ms CPU per invocation (network wait excluded),
  50 subrequests per invocation, KV 1,000 writes/day, 5 cron triggers/account.
- Gemini API free tier (Flash models); limits per project, visible only in AI Studio.
  Free-tier data may be used by Google — acceptable, content is public blog posts.

## Approaches considered
1. **Cloudflare Workers + Gemini Flash (chosen)** — instant command replies via webhook, reliable cron, free.
   Trade-off: tight CPU budget, JavaScript/TypeScript.
2. GitHub Actions (Python, cron) — readable, sources in a JSON file, but commands answered only on
   next scheduled run, cron delays/drops, 60-day inactivity disable. Rejected for UX.
3. AWS Lambda (personal account) — instant, but more moving parts. Rejected for complexity.

## Design
- **Runtime:** one Worker, TypeScript. `fetch` handler = Telegram webhook; `scheduled` handler = cron `0 */3 * * *`.
- **Auth:** webhook validated with Telegram's `X-Telegram-Bot-Api-Secret-Token` header;
  messages accepted only from `ALLOWED_CHAT_ID`.
- **Storage (KV `STATE`):** `sources` → JSON array `{id, name, url, feedUrl?, kind: "feed"|"page", addedAt}`;
  `seen:<id>` → JSON array of recent item URLs (capped at 300).
  Writes per cron run: only for sources with new items.
- **Fetching:** feed detection (content-type/XML sniff, else `<link rel="alternate" type="application/rss+xml|atom+xml">`).
  Lightweight regex parsers for RSS/Atom items and for page links (same host, path under the source path
  or common article patterns, excluding the listing URL itself and nav links).
- **Budget:** cap new items processed per run (default 5) and sources per run; leftovers caught next run.
- **Summaries:** fetch article, strip to text (truncate ~8k chars), call Gemini `generateContent`
  (model configurable via `GEMINI_MODEL` var) asking for strict JSON `{summary, concept}`. Fallback to title+link.
- **Messages:** Telegram `sendMessage`, HTML parse mode with escaping.
- **Secrets:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ALLOWED_CHAT_ID` via `wrangler secret`.
- **Seed:** on first run with empty `sources`, add OpenAI News, Anthropic News, The Batch.

## CI/CD
- GitHub Actions `ci.yml`: on pull request (and reused by deploy) → `npm ci`, `npm run typecheck`, `npm test` (Vitest, pure-function unit tests + handler tests with mocked fetch/KV).
- `deploy.yml`: on push to `main` after tests pass → `wrangler deploy` via `cloudflare/wrangler-action`,
  using repo secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- Branch protection on `main` recommended (require CI) — owner configures.

## Left to the builder
Exact link-filtering heuristics, message wording, test structure.

## Changes after code review (2026-11-27)
- Cron is hourly and checks one source per run in rotation (each source every N hours for N sources), to fit the 10 ms CPU limit.
- "Seen" is rebuilt from the source's current listing (never capped below the listing size), and saved after every delivered post.
- `/check` from chat delivers at most 3 posts. Telegram 4xx rejections are marked seen. Gemini, Telegram and site fetches have timeouts.
- Page scan also accepts common article paths outside the listing path (e.g. OpenAI `/news` → `/index/<slug>`). A root listing only accepts article-style paths.
- Starter sources are added on first use of `/list`, `/add` or any check.
- 2026-12-20: Cron every 15 minutes, still one source per run. Whose turn it is comes from the run's scheduled time (no KV cursor write), and the interval is read from the cron expression.
