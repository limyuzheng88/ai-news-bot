# Telegram News Bot

A personal Telegram bot that follows the news sites you choose, on any topic (AI, finance, health, sport…). It sends you each new post with a 3-sentence summary and one **key concept** explained in plain English.

It comes with three AI sources (OpenAI, Anthropic and The Batch) to start with. Replace them with `/remove` and `/add` to follow anything else.

- Runs free on **Cloudflare Workers**. Every 15 minutes it checks one of your sources in turn, so with 3 sources each one is checked every 45 minutes.
- Summaries come from **Google Gemini Flash** on its free tier.
- Manage sources from Telegram with `/add`, `/list`, `/remove`, `/check` and `/help`.
- **CI/CD on GitHub Actions:** every pull request is type-checked and tested, and every merge to `main` is tested again and deployed automatically.

```
Telegram ──webhook──▶ Cloudflare Worker ──▶ KV (sources + already-sent posts)
                         ▲   │
     cron every 15 min ─┘   ├──▶ source sites (RSS feed or page scan)
                             └──▶ Gemini (summary) ──▶ Telegram message
```

---

## Get your own copy: no coding, about 10 minutes

Your copy is completely yours: your own list of sources, running on your own free accounts, so it never uses anyone else's limits.

**You'll need:** Telegram on your phone, a Google account, and free **GitHub** and **Cloudflare** accounts. You can create those two during step 3.

1. **Create your bot.** In Telegram, open **@BotFather** and send `/newbot`. Pick any name, then a username ending in `bot` (e.g. `amy_ai_news_bot`). Copy the **token** it sends you; it looks like `123456789:AAH…`.
2. **Get a free Gemini key.** Open [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in with Google, click **Create API key**, and copy it. Making more than one bot? Create each key **in a new project** (AI Studio offers this when you create a key): Gemini's free limits are per project, so each bot then gets its own.
3. **Tap this button:**

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/limyuzheng88/ai-news-bot)

   Sign in to Cloudflare and GitHub when asked. On the form:
   - **Name your bot:** the form suggests `your-topic-bot`. Replace `your-topic` with your bot's topic, such as `ai-news-bot` or `finance-news-bot`, and give the **KV namespace** the same name plus `-state`, such as `finance-news-bot-state`. Use lowercase letters, numbers and dashes only. If you make more than one bot, each needs different names.
   - **Paste your keys:** your bot token into **TELEGRAM_BOT_TOKEN** and your Gemini key into **GEMINI_API_KEY**.
   - Leave everything else as it is (keep **Cloudflare Access** off), and click **Create and deploy**.
4. **Open your bot.** When it finishes (about a minute), click your bot's address: it ends in `.workers.dev`. On the page that opens, tap **Open in Telegram**, then **Start**.
5. **Turn on automatic updates.** Back on the same page, type your **GitHub username** (your bot's repo name is filled in for you) and tap **Turn on automatic updates**. GitHub opens with a small file filled in: tap **Commit changes…**, then **Commit changes**. Missed it? Send `/updates` to your bot at any time and it gives you the same button.

That's it: the bot replies "You're all set!" and starts sending you new posts with summaries, checking every 15 minutes. It starts with three AI sources. For any other topic, `/remove` them and `/add` your own sites.

**Good to know**
- **Only you can use your bot.** The first person to tap the button in step 4 becomes its owner, so don't share that page.
- **If the page says your bot token or Gemini key is wrong,** it shows you how to fix it in Cloudflare.
- **GitHub may email you about "Dependabot" update suggestions.** You can ignore them.
- **With automatic updates on (step 5), your copy keeps itself up to date.** Every hour it checks for a newer version of this project. When the original bot has been running one successfully and its tests pass, your copy updates and Cloudflare redeploys your bot. Your sources and settings are kept. Send `/version` to see which version you're on.
- **If updates stop arriving:** GitHub pauses daily jobs in repos with no activity for 60 days. Open your copy on GitHub → **Actions** → **Update from the original** → **Enable workflow** (or **Run workflow**).

---

## Setting it up the developer way (with GitHub Actions)

This is how the original bot is deployed: GitHub Actions runs the tests and deploys on every merge to `main`. If you just want your own bot, use the button above instead.

### One-time setup (about 20 minutes, all in the browser)

You'll collect a few values and paste them into GitHub as **secrets**. Never commit them and never share them in chat.

#### 1. Create the Telegram bot
1. In Telegram, open **@BotFather**, send `/newbot`, and follow the prompts.
2. Copy the **bot token** (it looks like `123456:ABC-...`) and save it as **`TELEGRAM_BOT_TOKEN`**.
3. Open your new bot and send it any message, such as `hi`.
4. In a browser, open `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates`. Find `"chat":{"id":123456789` and save that number as **`ALLOWED_CHAT_ID`**. The bot will answer only this chat.
5. Make up a random password of letters, digits, `_` and `-` (for example from your password manager) and save it as **`TELEGRAM_WEBHOOK_SECRET`**. Telegram sends it with every message, so the worker can reject fake requests.

#### 2. Get a Gemini API key (free)
Go to <https://aistudio.google.com>, choose **Get API key**, create one, and save it as **`GEMINI_API_KEY`**.

#### 3. Set up Cloudflare (free)
1. Sign up at <https://dash.cloudflare.com>.
2. Open **Workers & Pages** once. Cloudflare asks you to choose a `*.workers.dev` subdomain. Your bot's address will be `https://ai-news-bot.<subdomain>.workers.dev`; save it as **`WORKER_URL`**.
3. Copy your **Account ID** (shown on the Workers & Pages overview) and save it as **`CLOUDFLARE_ACCOUNT_ID`**.
4. Go to **Storage & Databases → KV → Create namespace**, name it `ai-news-bot-state`, and save its **ID** as **`KV_NAMESPACE_ID`**.
5. Go to **My Profile → API Tokens → Create Token** and pick the **Edit Cloudflare Workers** template. Set its account to yours, create it, and save it as **`CLOUDFLARE_API_TOKEN`**.

#### 4. Add everything to GitHub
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
| Variable (optional) | `WORKER_NAME`: your Worker's name, if it isn't `ai-news-bot` |
| Variable | `WORKER_URL` |

#### 5. Deploy
Go to **Actions → Deploy → Run workflow**. Later deploys happen on their own whenever `main` changes. The workflow:
1. Runs the tests.
2. Deploys the worker and uploads your secrets to Cloudflare.
3. Points Telegram at the worker and sets up the bot's command menu.

#### 6. Try it
In Telegram, send `/help`, then `/check`. The bot starts with three sources (OpenAI News, Anthropic News, The Batch) and sends you the latest post from each as a sample. After that it checks one source every 15 minutes in turn, and you can send `/check` at any time.

#### 7. Protect `main` (recommended)
In **Settings → Branches → Add rule** for `main`, turn on **Require a pull request before merging** and **Require status checks to pass**, then select **test**. Broken code can then never be deployed.

---

## Using the bot

| Command | What it does |
|---|---|
| `/add <link> [name]` | Follows a site. Tap **/add** in the menu and the bot asks for the link, or type it in one go. Paste the normal page address, with or without `https://` (e.g. `huggingface.co/blog`). The bot uses the site's RSS feed if it has one, and otherwise scans the page for new article links. It sends the latest post as a sample. |
| `/list` | Shows your numbered sources. |
| `/remove <n>` | Stops following source number *n* from `/list`. Tap **/remove** in the menu and the bot shows the list and asks which number. Send `cancel` to back out. |
| `/check` | Checks every source now and sends up to 3 new posts (any others come with the next scheduled checks). Tells you about any site it couldn't reach. |
| `/help` | Shows the commands. |

The bot is designed not to flood you:
- A new source sends only its newest post. Older posts are marked as already seen.
- It sends at most 3 posts per check. Any extras arrive at the next check.
- If a site suddenly shows lots of "new" links (usually because it was redesigned), the bot marks them seen instead of sending them.

## Your own topic bots (all from this repo)

Your extra topic bots don't need repos of their own. They're listed in [`bots.json`](bots.json), and every merge to `main` deploys them right after the main bot, with the same code. Each has its own Telegram bot, Gemini key (so its own free limits) and storage; your chat ID and webhook password are shared.

**To add a topic bot:**
1. **Create the bot** in **@BotFather** (`/newbot`) and copy its token.
2. **Create a Gemini key in a new project** at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), so this bot gets its own free limits.
3. **Add two GitHub secrets** (**Settings → Secrets and variables → Actions**), named with a short label for the topic, in capitals, for example `HEALTH`:
   - `TELEGRAM_BOT_TOKEN_HEALTH`: the bot token
   - `GEMINI_API_KEY_HEALTH`: the Gemini key
4. **Add the bot to `bots.json`**, for example `{ "name": "health-news-bot", "secrets": "HEALTH" }`, and merge. (Or ask Claude to open the pull request.) `name` becomes the Worker's name and web address: lowercase letters, numbers and dashes.

The deploy then creates its storage (a KV namespace named `<name>-state`), deploys it, and connects it to Telegram. Send it `/help` to check. A bot that already has storage can keep it: put its ID in `bots.json` as `"kvNamespaceId"`.

**Limits:** Cloudflare's free plan allows 5 scheduled jobs per account, so up to 5 bots including the main one. If the deploy says it couldn't create the storage, edit your Cloudflare API token to add **Account → Workers KV Storage → Edit**.

## How updates reach everyone's bots

There's nothing to publish: **merging into `main` is the release.**

1. Merge a pull request. Its tests must pass first, as `main` is protected.
2. The **Deploy** workflow tests again and deploys **your own bot first**, then your topic bots from `bots.json`.
3. Every copy with automatic updates turned on (your friends' bots) checks hourly for the newest version that **deployed successfully to your bot**. It downloads it, runs the tests again and, if they pass, updates itself. Cloudflare then redeploys that bot.

So a merge reaches every bot within about an hour, and a version that fails to deploy to your bot never reaches anyone. `/version` shows the same `main@<commit>` on your bot and on each up-to-date copy.

Updates never overwrite a copy's `wrangler.toml` (its Worker name and storage ID), its GitHub workflows, or its data. Each copy's update file is tiny: it runs `.github/workflows/update-copy.yml` from this repo, so changes to the update process itself reach every copy straight away.

**Copies set up before `/updates` existed** don't have that command yet. Send `/updates github.com/their-name/their-bot` to **your own** bot: it replies with their one-tap link, which you can forward to them. **Copies that turned on updates before hourly checks existed** check once a night instead. They can change the `cron:` line in `.github/workflows/update-from-original.yml` to `"17 * * * *"` to check hourly.

## Changing the code (the CI/CD flow)

```bash
git checkout -b my-change
npm install
npm test            # unit tests (Vitest)
npm run typecheck   # TypeScript
git commit -am "..." && git push -u origin my-change
```
Open a pull request. **CI** runs the type check, the tests and a test build. Merge it, and **Deploy** puts it live. Dependabot opens weekly pull requests to keep dependencies and Actions up to date.

To change the AI model, edit `GEMINI_MODEL` (main model) and `GEMINI_FALLBACK_MODELS` (comma-separated backups) in `wrangler.toml`. If Gemini is busy (503) or rate-limited (429), the bot waits and retries once, then tries the next model. If all of them fail, it still sends the title and link. To change how often the bot checks, edit `crons` in `wrangler.toml` (cron times are in UTC). Each run checks one source, so with more sources each one is checked less often: with the default of every 15 minutes, 6 sources means each is checked every 90 minutes. Checking more often doesn't use more Gemini quota, because summaries are only made for new posts.

## Project layout

```
src/index.ts      webhook (commands) + cron entry point
src/commands.ts   /add /list /remove /check /help
src/owner.ts      self-setup page, owner claim link, derived webhook secret
scripts/sync-from-original.mjs   updates a copy to the original's newest version (keeps its settings)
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
- **Posts arrive without a summary.** Every model failed. Check **Usage** in Google AI Studio: 503 errors mean Google's servers were overloaded (try a different `GEMINI_MODEL`), 429 means a free-tier limit was hit. You still get the title and link.
- **A site never sends anything.** Run `/check` to see whether it reported an error. Some sites block automated visitors or load their article list with JavaScript, which the page scan can't see. Try the site's RSS feed address instead.
- **Logs:** Cloudflare dashboard → Workers & Pages → `ai-news-bot` → **Logs**.
- **Issues:** Cloudflare dashboard → Workers & Pages → **Issues** groups repeated failures, such as summaries that failed on every model, messages Telegram didn't deliver, or a site that can't be reached, so you can spot a recurring problem at a glance.

## Limits on the free plans
- Cloudflare Workers Free: 100,000 requests/day, 10 ms CPU per run, 50 outbound requests per run, and 1,000 KV writes/day. The bot is built to fit: one source per run, large pages trimmed before parsing, and progress saved after every post, so a run that hits a limit never sends duplicates. After your first deploy, check **Workers & Pages → ai-news-bot → Logs** for "Exceeded CPU" errors. If you see them often, the Workers Paid plan (US$5/month) removes the limit.
- Gemini free tier: rate-limited per project. On the free tier Google may use your requests to improve its products. That's acceptable here, because the bot only sends public blog posts.
