import { runCheck } from "./check";
import { handleMessage, type Reply } from "./commands";
import { escapeHtml, sendMessage } from "./telegram";
import type { Env } from "./types";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "POST") return new Response("ok");
    if (request.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("unauthorized", { status: 401 });
    }
    let update: any;
    try {
      update = await request.json();
    } catch {
      return new Response("bad request", { status: 400 });
    }
    const msg = update?.message ?? update?.edited_message;
    const chatId = msg?.chat?.id;
    const text: unknown = msg?.text;
    // Only the owner may use the bot; everyone else is silently ignored.
    if (String(chatId) !== String(env.ALLOWED_CHAT_ID) || typeof text !== "string") return new Response("ok");

    const reply = handleMessage(env, text)
      .catch((e): Reply => ({ html: `Something went wrong: ${escapeHtml(String(e))}` }))
      .then((r) =>
        sendMessage(
          env,
          String(chatId),
          r.html,
          // Opens the keyboard as a reply to the bot's question, with a hint in the input box.
          r.awaitInput ? { reply_markup: { force_reply: true, input_field_placeholder: r.awaitInput.slice(0, 64) } } : {},
        ),
      );
    // Reply in the background so Telegram gets a fast 200 and doesn't retry.
    ctx.waitUntil(reply);
    return new Response("ok");
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runCheck(env, { rotate: true, maxItems: 3 }).then((r) => {
        if (r.errors.length) console.warn("check errors", r.errors);
        console.log(`check done: sent ${r.sent}`);
      }),
    );
  },
};
