export interface Env {
  STATE: KVNamespace;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  GEMINI_API_KEY: string;
  ALLOWED_CHAT_ID: string;
  GEMINI_MODEL: string;
  /** Optional comma-separated backup models, tried in order when GEMINI_MODEL fails. */
  GEMINI_FALLBACK_MODELS?: string;
}

export interface Source {
  id: string;
  name: string;
  /** The URL the user added (listing page or feed). */
  url: string;
  /** Feed URL when one was found. */
  feedUrl?: string;
  kind: "feed" | "page";
  addedAt: string;
}

export interface Item {
  url: string;
  title: string;
}

export interface Summary {
  summary: string;
  concept: string;
}
