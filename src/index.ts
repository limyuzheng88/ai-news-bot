import { intervalFromCron, runCheck } from "./check";
import { handleMessage, type Reply } from "./commands";
import { getOwnerChatId, setupPage, tryClaim, webhookSecret, WELCOME } from "./owner";
import { escapeHtml, sendMessage } from "./telegram";
import type { Env } from "./types";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "POST") {
      // Until someone owns the bot, visiting it shows the setup page; afterwards it reveals nothing.
      return (await getOwnerChatId(env)) ? new Response("ok") : setupPage(request, env);
    }
    if (request.headers.get("x-telegram-bot-api-secret-token") !== (await webhookSecret(env))) {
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
    if (chatId === undefined || typeof text !== "string") return new Response("ok");
    const owner = await getOwnerChatId(env);
    if (!owner) {
      // Not claimed yet: only "/start <code>" from the setup page's link is accepted.
      if (await tryClaim(env, String(chatId), msg?.chat?.type, text)) ctx.waitUntil(sendMessage(env, String(chatId), WELCOME));
      return new Response("ok");
    }
    // Only the owner may use the bot; everyone else is silently ignored.
    if (String(chatId) !== String(owner)) return new Response("ok");

    const reply = handleMessage(env, text)
      .catch((e): Reply => ({ html: `Something went wrong: ${escapeHtml(String(e))}` }))
      .then((r) =>
        sendMessage(
          env,
          String(chatId),
          r.html,
          // Opens the keyboard as a reply to the bot's question, with a hint in the input box.
          r.awaitInput
            ? { reply_markup: { force_reply: true, input_field_placeholder: r.awaitInput.slice(0, 64) } }
            : r.button
              ? { reply_markup: { inline_keyboard: [[r.button]] } }
              : {},
        ),
      );
    // Reply in the background so Telegram gets a fast 200 and doesn't retry.
    ctx.waitUntil(reply);
    return new Response("ok");
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runCheck(env, { rotate: true, maxItems: 3, at: event.scheduledTime, intervalMinutes: intervalFromCron(event.cron) }).then((r) => {
        if (r.errors.length) console.error("check error: couldn't check source", r.errors);
        console.log(`check done: sent ${r.sent}`);
      }),
    );
  },
};
