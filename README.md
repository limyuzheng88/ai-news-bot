# AI News Bot

A personal Telegram bot that watches AI news sites (OpenAI, Anthropic, The Batch, or any others you add) and sends you each new post with a 3-sentence summary and one **key concept** explained in plain English.

- Runs free on **Cloudflare Workers**, checking every 3 hours.
- Summaries come from **Google Gemini Flash** on its free tier.
- Manage sources from Telegram with `/add`, `/list`, `/remove`, `/check` and `/help`.
- **CI/CD on GitHub Actions:** every push and pull request is type-checked and tested, and every merge to `main` deploys automatically.

```
Telegram ──webhook──▶ Cloudflare Worker ──▶ KV (sources + already-sent posts)
                         ▲   │
           cron every 3h ┘   ├──▶ source sites (RSS feed or page scan)
                             └──▶ Gemini (summary) ──▶ Telegram message
```

---

## One-time setup (about 20 minutes, all in the browser)

You'll collect a few values and paste them into GitHub as **secrets**. Never commit them and never share them in chat.

### 1. Create the Telegram bot
1. In Telegram, open **@BotFather**, send `/newbot`, and follow the prompts.
2. Copy the **bot token** (it looks like `123456:ABC-...`) and save it as **`TELEGRAM_BOT_TOKEN`**.
3. Open your new bot and send it any message, such as `hi`.
4. In a browser, open `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates`. Find `"chat":{"id":123456789` and save that number as **`ALLOWED_CHAT_ID`**. The bot will answer only this chat.
5. Make up a random password of letters, digits, `_` and `-` (for example from your password manager) and save it as **`TELEGRAM_WEBHOOK_SECRET`**. Telegram sends it with every message, so the worker can reject fake requests.

### 2. Get a Gemini API key (free)
Go to <https://aistudio.google.com>, choose **Get API key**, create one, and save it as **`GEMINI_API_KEY`**.

### 3. Set up Cloudflare (free)
1. Sign up at <https://dash.cloudflare.com>.
2. Open **Workers & Pages** once. Cloudflare asks you to choose a `*.workers.dev` subdomain. Your bot's address will be `https://ai-news-bot.<subdomain>.workers.dev`; save it as **`WORKER_URL`**.
3. Copy your **Account ID** (shown on the Workers & Pages overview) and save it as **`CLOUDFLARE_ACCOUNT_ID`**.
4. Go to **Storage & Databases → KV → Create namespace**, name it `ai-news-bot-state`, and save its **ID** as **`KV_NAMESPACE_ID`**.
5. Go to **My Profile → API Tokens → Create Token** and pick the **Edit Cloudflare Workers** template. Set its account to yours, create it, and save it as **`CLOUDFLARE_API_TOKEN`**.

### 4. Add everything to GitHub
In the repo, go to **Settings → Secrets and variables → Actions**.

| Type | Name |
|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` |
| Secret | `CLOUDFLARE_ACCOUNT_ID` |
| Secret | `TELEGRAM_BOT_TOKEN` |
| Secret | `TELEGRAM_WEBHOOK_SECRET` |
| Secret | `GEMINI_API_KEY` |
| Secret | `ALLOWED_CHAT_ID` |
| Variable | `KV_NAMESPACE_ID` |
| Variable | `WORKER_URL` |

### 5. Deploy
Go to **Actions → Deploy → Run workflow**. Later deploys happen on their own whenever `main` changes. The workflow:
1. Runs the tests.
2. Deploys the worker and uploads your secrets to Cloudflare.
3. Points Telegram at the worker and sets up the bot's command menu.

### 6. Try it
In Telegram, send `/help`, then `/check`. On the first check the bot adds the three starter sources and sends you the latest post from each. After that it checks every 3 hours, and you can also send `/check` at any time.

### 7. Protect `main` (recommended)
In **Settings → Branches → Add rule** for `main`, turn on **Require a pull request before merging** and **Require status checks to pass**, then select **test**. Broken code can then never be deployed.

---

## Using the bot

| Command | What it does |
|---|---|
| `/add <url> [name]` | Follows a site. Paste the normal page address (e.g. `https://huggingface.co/blog`). The bot uses the site's RSS feed if it has one, and otherwise scans the page for new article links. It sends the latest post as a sample. |
| `/list` | Shows your numbered sources. |
| `/remove <n>` | Stops following source number *n* from `/list`. |
| `/check` | Checks everything now, and tells you about any site it couldn't reach. |
| `/help` | Shows the commands. |

The bot is designed not to flood you:
- A new source sends only its newest post. Older posts are marked as already seen.
- It sends at most 3 posts per source and 8 in total per check. Any extras arrive at the next check.
- If a site suddenly shows lots of "new" links (usually because it was redesigned), the bot marks them seen instead of sending them.

## Changing the code (the CI/CD flow)

```bash
git checkout -b my-change
npm install
npm test            # unit tests (Vitest)
npm run typecheck   # TypeScript
git commit -am "..." && git push -u origin my-change
```
Open a pull request. **CI** runs the type check, the tests and a test build. Merge it, and **Deploy** puts it live. Dependabot opens weekly pull requests to keep dependencies and Actions up to date.

To change the AI model, edit `GEMINI_MODEL` in `wrangler.toml`. `gemini-flash-latest` always points to Google's newest Flash model. To change how often the bot checks, edit `crons` in `wrangler.toml` (cron times are in UTC).

## Project layout

```
src/index.ts      webhook (commands) + cron entry point
src/commands.ts   /add /list /remove /check /help
src/check.ts      the scheduled check: new-post detection, limits, delivery
src/sources.ts    fetching sites, feed discovery
src/parse.ts      RSS/Atom parsing, page link extraction, HTML → text
src/summarize.ts  Gemini summary + key concept
src/telegram.ts   message formatting and sending
src/store.ts      Cloudflare KV storage
test/             unit tests for each module
docs/design.md    design decisions
```

## Troubleshooting

- **The bot doesn't reply.**
  - Check that the Deploy run passed.
  - Open `https://api.telegram.org/bot<TOKEN>/getWebhookInfo` and check that `url` is your `WORKER_URL` and `last_error_message` is empty.
  - Check that `ALLOWED_CHAT_ID` matches your chat.
- **Posts arrive without a summary.** Gemini failed, often because a free-tier limit was hit. You still get the title and link. Check your usage in AI Studio.
- **A site never sends anything.** Run `/check` to see whether it reported an error. Some sites block automated visitors or load their article list with JavaScript, which the page scan can't see. Try the site's RSS feed address instead.
- **Logs:** Cloudflare dashboard → Workers & Pages → `ai-news-bot` → **Logs**.

## Limits on the free plans
- Cloudflare Workers Free: 100,000 requests/day, 10 ms CPU per run, 50 outbound requests per run, and 1,000 KV writes/day. This bot uses a small fraction of each.
- Gemini free tier: rate-limited per project. On the free tier Google may use your requests to improve its products. That's acceptable here, because the bot only sends public blog posts.
