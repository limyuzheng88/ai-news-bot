import type { Env } from "./types";
import { CALLER_WORKFLOW } from "./updates";

/**
 * Self-setup for copies made with the "Deploy to Cloudflare" button.
 * Only the bot token and Gemini key are entered; the webhook secret is derived from
 * the token, and the owner's chat id is learnt when they tap the link on the setup page.
 * Explicit TELEGRAM_WEBHOOK_SECRET / ALLOWED_CHAT_ID settings always take priority.
 */

const OWNER_KEY = "owner";
const CLAIM_KEY = "claim";

export const BOT_COMMANDS = [
  { command: "list", description: "Show your sources" },
  { command: "add", description: "Follow a new site (I'll ask for the link)" },
  { command: "remove", description: "Stop following a site (I'll ask which)" },
  { command: "check", description: "Check all sources now" },
  { command: "updates", description: "Turn on automatic updates" },
  { command: "version", description: "Which version this bot runs" },
  { command: "help", description: "How to use this bot" },
];

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function webhookSecret(env: Env): Promise<string> {
  if (env.TELEGRAM_WEBHOOK_SECRET) return env.TELEGRAM_WEBHOOK_SECRET;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ai-news-bot-webhook:${env.TELEGRAM_BOT_TOKEN}`));
  return hex(digest); // 64 hex characters: within Telegram's allowed set and length
}

export async function getOwnerChatId(env: Env): Promise<string | undefined> {
  return env.ALLOWED_CHAT_ID || (await env.STATE.get(OWNER_KEY)) || undefined;
}

/** "/start <code>" from a private chat, with the code from the setup page, makes that chat the owner. */
export async function tryClaim(env: Env, chatId: string, chatType: unknown, text: string): Promise<boolean> {
  if (chatType !== "private") return false;
  const m = text.trim().match(/^\/start(?:@\S+)?\s+(\S+)$/);
  const code = await env.STATE.get(CLAIM_KEY);
  if (!m || !code || m[1] !== code) return false;
  await env.STATE.put(OWNER_KEY, chatId);
  await env.STATE.delete(CLAIM_KEY);
  return true;
}

export const WELCOME = [
  "✅ <b>You're all set!</b> This bot now works only for you.",
  "",
  "I check for new posts every 15 minutes, one source at a time, and send each with a short summary and one key idea explained.",
  "",
  "You start with 3 AI sources (OpenAI, Anthropic and The Batch). If this bot is for another topic, /remove them and /add your own.",
  "",
  "• /list shows your sources",
  "• /add follows another site (I'll ask for the link)",
  "• /remove drops one",
  "• /check looks for new posts right now",
  "",
  "🔄 <b>One more thing:</b> send /updates to turn on automatic updates, so your bot gets new features and fixes by itself.",
].join("\n");

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(title: string, body: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1.25rem;line-height:1.55;color:#1d1d1f}
  h1{font-size:1.5rem;margin-bottom:.5rem}
  .btn{display:inline-block;background:#229ED9;color:#fff;text-decoration:none;padding:.9rem 1.4rem;border-radius:.6rem;font-weight:600;font-size:1.05rem;margin:1rem 0}
  .note{background:#f5f5f7;border-radius:.6rem;padding:.8rem 1rem;font-size:.95rem}
  .warn{background:#fff4e5;border-radius:.6rem;padding:.8rem 1rem;font-size:.95rem}
  ol{padding-left:1.2rem}
</style></head><body>${body}</body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

const FIELD = "width:100%;box-sizing:border-box;padding:.7rem;border:1px solid #ccc;border-radius:.5rem;font-size:1rem";

const FIX_SETTING = (name: string) =>
  `<ol><li>Open <a href="https://dash.cloudflare.com/?to=/:account/workers-and-pages">Cloudflare → Workers &amp; Pages</a> and click your bot.</li>
<li>Go to <b>Settings → Variables and Secrets</b>, click <b>Edit</b> next to <code>${name}</code>, paste the correct value and click <b>Deploy</b>.</li>
<li>Come back and refresh this page.</li></ol>`;

async function tg(env: Env, method: string, body?: unknown): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(10_000),
  });
  return res.json().catch(() => ({ ok: false }));
}

async function geminiKeyLooksWrong(env: Env): Promise<boolean> {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
      headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(10_000),
    });
    return res.status === 400 || res.status === 401 || res.status === 403;
  } catch {
    return false; // can't tell; don't alarm
  }
}

/** The page a friend opens right after deploying: connects Telegram and gives them their claim link. */
export async function setupPage(request: Request, env: Env): Promise<Response> {
  let me: any;
  try {
    me = await tg(env, "getMe");
  } catch {
    me = { ok: false };
  }
  if (!me?.ok || !me.result?.username) {
    return page(
      "Check your bot token",
      `<h1>Almost there: check your bot token</h1>
<p>Telegram didn't accept the <b>bot token</b> this bot was set up with. It should look like <code>123456789:AAH…</code> and comes from <b>@BotFather</b> in Telegram (send it <code>/mybots</code>, pick your bot, then <b>API Token</b>).</p>
${FIX_SETTING("TELEGRAM_BOT_TOKEN")}`,
    );
  }

  const hook = await tg(env, "setWebhook", {
    url: `${new URL(request.url).origin}/`,
    secret_token: await webhookSecret(env),
    allowed_updates: ["message"],
  }).catch(() => ({ ok: false }));
  if (!hook?.ok) {
    return page("Couldn't connect to Telegram", `<h1>Couldn't connect to Telegram</h1><p>Telegram is having a moment. Please refresh this page in a minute.</p>`);
  }
  await tg(env, "setMyCommands", { commands: BOT_COMMANDS }).catch(() => undefined);

  let code = await env.STATE.get(CLAIM_KEY);
  if (!code) {
    code = crypto.randomUUID().replace(/-/g, "");
    await env.STATE.put(CLAIM_KEY, code);
  }
  const link = `https://t.me/${encodeURIComponent(me.result.username)}?start=${code}`;
  // The Deploy form names the GitHub repo after the Worker, and a workers.dev address starts with the Worker's name.
  const repoGuess = new URL(request.url).hostname.split(".")[0];
  const geminiWarning = (await geminiKeyLooksWrong(env))
    ? `<p class="warn">⚠️ Your <b>Gemini key</b> doesn't seem to work, so posts will arrive without summaries. Get one at <a href="https://aistudio.google.com/apikey">aistudio.google.com/apikey</a>, then:</p>${FIX_SETTING("GEMINI_API_KEY")}`
    : "";

  return page(
    "Your news bot is ready",
    `<h1>🎉 Your news bot is ready</h1>
<h2 style="font-size:1.15rem">Step 1: open your bot</h2>
<p>Tap the button, then tap <b>Start</b> in Telegram.</p>
<a class="btn" href="${escape(link)}">Open @${escape(me.result.username)} in Telegram</a>
<p class="note">The first person to tap this button becomes the bot's owner, and the bot ignores everyone else. So do it now, and don't share this page.</p>
${geminiWarning}
<h2 style="font-size:1.15rem;margin-top:2rem">Step 2: 🔄 turn on automatic updates</h2>
<p>So your bot gets new features and fixes by itself. Come back to this page after step 1, type your <b>GitHub username</b>, tap the button, then tap <b>Commit changes</b> on GitHub. (You can also do this later by sending <code>/updates</code> to your bot.)</p>
<label style="display:block;margin:.6rem 0 .2rem">Your GitHub username</label>
<input id="ghuser" placeholder="your-github-username" autocapitalize="off" autocorrect="off" spellcheck="false" style="${FIELD}">
<label style="display:block;margin:.6rem 0 .2rem">Your bot's GitHub repo <span style="color:#666">(filled in for you; change it only if you named it differently)</span></label>
<input id="ghrepo" value="${escape(repoGuess)}" autocapitalize="off" autocorrect="off" spellcheck="false" style="${FIELD}">
<a id="upd" class="btn" style="background:#2da44e;opacity:.5;pointer-events:none" href="#">Turn on automatic updates</a>
<script>
const WF = ${JSON.stringify(CALLER_WORKFLOW).replace(/</g, "\\u003c")};
const user = document.getElementById("ghuser"), repo = document.getElementById("ghrepo"), btn = document.getElementById("upd");
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function update() {
  let owner = user.value.trim(), name = repo.value.trim();
  // A full address pasted into the username box also works.
  const full = owner.replace(/^https?:\\/\\//i, "").replace(/^www\\./i, "").replace(/^github\\.com\\//i, "").match(/^([^/]+)\\/([^/?#]+)/);
  if (full) { owner = full[1]; name = full[2].replace(/\\.git$/i, ""); }
  const ok = NAME.test(owner) && NAME.test(name) && !owner.includes("..") && !name.includes("..");
  if (!ok) { btn.style.opacity = ".5"; btn.style.pointerEvents = "none"; btn.href = "#"; return; }
  const q = new URLSearchParams({ filename: ".github/workflows/update-from-original.yml", value: WF });
  btn.href = "https://github.com/" + encodeURIComponent(owner) + "/" + encodeURIComponent(name) + "/new/main?" + q.toString();
  btn.target = "_blank"; btn.style.opacity = "1"; btn.style.pointerEvents = "auto";
}
user.addEventListener("input", update);
repo.addEventListener("input", update);
</script>`,
  );
}
