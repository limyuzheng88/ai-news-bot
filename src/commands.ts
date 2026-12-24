import { ensureSeeded, runCheck } from "./check";
import { normaliseUrl } from "./parse";
import { resolveSource } from "./sources";
import { deleteSeen, getSources, saveSources } from "./store";
import { escapeHtml } from "./telegram";
import type { Env, Source } from "./types";
import { parseRepo, updatesLink } from "./updates";
import { VERSION } from "./version";

export const CHAT_CHECK_MAX_ITEMS = 3;

export const HELP = [
  "<b>News bot</b>: I check for new posts every 15 minutes, one source at a time, and send each with a short summary.",
  "",
  "/add &lt;link&gt; [name] — follow a site or RSS feed (https:// optional)",
  "/list — show your sources",
  "/remove &lt;number&gt; — stop following a source (number from /list)",
  "/check — check all sources now",
  "/updates — turn on automatic updates for your copy of this bot",
  "/version — which version this bot is running",
  "/help — this message",
].join("\n");

/** Turns what the user typed into a web address, adding https:// when it's missing. */
export function toWebUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (!u.hostname.includes(".") || u.hostname.startsWith(".") || u.hostname.endsWith(".")) return undefined;
    // Keep what they typed (no added trailing slash), except for a bare domain.
    return raw.replace(/^(https?:\/\/[^/?#]+)$/i, "$1/");
  } catch {
    return undefined;
  }
}

const listSources = (sources: Source[]) =>
  sources.map((s, i) => `${i + 1}. <b>${escapeHtml(s.name)}</b> (${s.kind === "feed" ? "RSS" : "page"})\n   ${escapeHtml(s.url)}`).join("\n");

const same = (a: string, b: string) => normaliseUrl(a, a) === normaliseUrl(b, b);

export async function handleCommand(env: Env, text: string): Promise<string> {
  const [rawCmd, ...args] = text.trim().split(/\s+/);
  const cmd = rawCmd.toLowerCase().replace(/@\S+$/, "");

  switch (cmd) {
    case "/list": {
      const sources = await ensureSeeded(env);
      if (!sources.length) return "You have no sources yet. Add one with /add &lt;url&gt;";
      return ["<b>Your sources</b>", listSources(sources)].join("\n");
    }

    case "/add": {
      const url = toWebUrl(args[0]);
      if (!url) return "Please send a web link, e.g.\n/add anthropic.com/news\n/add https://huggingface.co/blog";
      const sources = await ensureSeeded(env);
      const dup = sources.find((s) => same(s.url, url) || (s.feedUrl && same(s.feedUrl, url)));
      if (dup) return `You already follow that as <b>${escapeHtml(dup.name)}</b>.`;
      let source;
      try {
        source = await resolveSource(url, args.slice(1).join(" ") || undefined);
      } catch (e) {
        return `I couldn't open that link (${escapeHtml(e instanceof Error ? e.message : String(e))}). Check it and try again.`;
      }
      await saveSources(env, [...sources, source]);
      const r = await runCheck(env, { onlySourceId: source.id });
      const how = source.kind === "feed" ? "via its RSS feed" : "by scanning the page for new articles";
      const sample = r.sent ? "I've sent the latest post as a sample." : "I couldn't find any posts on it yet; I'll keep checking.";
      return `Added <b>${escapeHtml(source.name)}</b> (${how}). ${sample}`;
    }

    case "/remove": {
      const sources = await getSources(env);
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1 || n > sources.length) {
        return `Send the number shown in /list, e.g. /remove 2 (you have ${sources.length} source${sources.length === 1 ? "" : "s"}).`;
      }
      const [removed] = sources.splice(n - 1, 1);
      await saveSources(env, sources);
      await deleteSeen(env, removed.id);
      return `Removed <b>${escapeHtml(removed.name)}</b>.`;
    }

    case "/check": {
      // Kept small so the reply fits in the time Cloudflare allows after answering Telegram.
      const r = await runCheck(env, { maxItems: CHAT_CHECK_MAX_ITEMS });
      const lines = [r.sent ? `Sent ${r.sent} new post${r.sent === 1 ? "" : "s"}.` : "No new posts right now."];
      if (r.sent >= CHAT_CHECK_MAX_ITEMS) lines.push("Any others will arrive with the next scheduled check.");
      if (r.errors.length) lines.push("", "Couldn't check:", ...r.errors.map((e) => `• ${escapeHtml(e)}`));
      return lines.join("\n");
    }

    default:
      return HELP;
  }
}

export interface Reply {
  html: string;
  /** When set, the bot waits for the next message as this command's input; the text is the input box hint. */
  awaitInput?: string;
  /** A tappable link button under the message. */
  button?: { text: string; url: string };
}

const UPDATES_ASK =
  "Send me the address of <b>your copy of this bot on GitHub</b>, e.g. <code>github.com/your-github-username/your-bot</code>\n" +
  "(Cloudflare showed it when you deployed; it's also on github.com under your repositories.)\n\nOr send <i>cancel</i>.";

function updatesReply(input: string): Reply {
  const repo = parseRepo(input);
  if (!repo) {
    return { html: "That doesn't look like a GitHub repo address. It should look like <code>github.com/your-github-username/your-bot</code>. Send /updates to try again." };
  }
  return {
    html: [
      `<b>Turn on automatic updates</b> for <code>${escapeHtml(repo.owner)}/${escapeHtml(repo.repo)}</code>:`,
      "1. Tap the button below. GitHub opens with a small file already filled in.",
      "2. Tap <b>Commit changes…</b>, then <b>Commit changes</b>.",
      "",
      "That's it. Every hour your copy checks for updates, tests them, and updates your bot. You can see which version you're on with /version.",
    ].join("\n"),
    button: { text: "Turn on automatic updates", url: updatesLink(repo) },
  };
}

/** Commands that need something typed after them. Sent alone (e.g. tapped from the menu), the bot asks for it. */
const PENDING_KEY = "pending";
const PENDING_TTL_SECONDS = 600;

const splitCommand = (text: string) => {
  const [raw, ...args] = text.trim().split(/\s+/);
  return { cmd: raw.toLowerCase().replace(/@\S+$/, ""), args };
};

/** Entry point for every message: handles commands, and replies to a question the bot asked. */
export async function handleMessage(env: Env, text: string): Promise<Reply> {
  const trimmed = text.trim();
  const pending = await env.STATE.get(PENDING_KEY);
  if (pending) await env.STATE.delete(PENDING_KEY);

  if (trimmed.startsWith("/")) {
    const { cmd, args } = splitCommand(trimmed);
    if (cmd === "/add" && !args.length) {
      await env.STATE.put(PENDING_KEY, "/add", { expirationTtl: PENDING_TTL_SECONDS });
      return {
        html: "Send me the link to follow, e.g. <code>anthropic.com/news</code>\nYou can add a name after it, e.g. <code>huggingface.co/blog HF Blog</code>\n\nOr send <i>cancel</i>.",
        awaitInput: "Link, e.g. anthropic.com/news",
      };
    }
    if (cmd === "/updates") {
      if (args.length) return updatesReply(args.join(" "));
      await env.STATE.put(PENDING_KEY, "/updates", { expirationTtl: PENDING_TTL_SECONDS });
      return { html: UPDATES_ASK, awaitInput: "github.com/your-github-username/your-bot" };
    }
    if (cmd === "/version") {
      const note = VERSION === "unreleased" ? "\nIt hasn't been updated since it was set up. Send /updates to turn on automatic updates." : "";
      return { html: `This bot is running <b>${escapeHtml(VERSION)}</b>.${note}` };
    }
    if (cmd === "/remove" && !args.length) {
      const sources = await ensureSeeded(env);
      if (!sources.length) return { html: "You have no sources to remove." };
      await env.STATE.put(PENDING_KEY, "/remove", { expirationTtl: PENDING_TTL_SECONDS });
      return {
        html: ["<b>Which source should I remove?</b>", listSources(sources), "", "Send its number, or <i>cancel</i>."].join("\n"),
        awaitInput: "Number, e.g. 2",
      };
    }
    return { html: await handleCommand(env, trimmed) };
  }

  if (pending) {
    if (/^cancel$/i.test(trimmed)) return { html: "Cancelled." };
    if (pending === "/updates") return updatesReply(trimmed);
    return { html: await handleCommand(env, `${pending} ${trimmed}`) };
  }
  return { html: HELP };
}
