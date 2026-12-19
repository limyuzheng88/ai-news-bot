import type { Env } from "../src/types";

export function memoryKV(): KVNamespace & { data: Map<string, string>; writes: number } {
  const data = new Map<string, string>();
  const kv = {
    data,
    writes: 0,
    async get(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    async put(key: string, value: string) {
      kv.writes++;
      data.set(key, value);
    },
    async delete(key: string) {
      data.delete(key);
    },
  };
  return kv as unknown as KVNamespace & { data: Map<string, string>; writes: number };
}

export function makeEnv(overrides: Partial<Record<keyof Env, unknown>> = {}): Env {
  return {
    STATE: memoryKV(),
    TELEGRAM_BOT_TOKEN: "tg-token",
    TELEGRAM_WEBHOOK_SECRET: "hook-secret",
    GEMINI_API_KEY: "gem-key",
    ALLOWED_CHAT_ID: "42",
    GEMINI_MODEL: "gemini-flash-latest",
    ...(overrides as Partial<Env>),
  };
}

/** Route-table fetch mock. Keys are URL prefixes; values produce a Response. */
export type Route = (req: Request) => Response | Promise<Response>;
export function mockFetch(routes: Record<string, Route | string>) {
  const calls: Request[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input as any, init);
    calls.push(req);
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => req.url.startsWith(k));
    if (!key) return new Response("not found", { status: 404 });
    const r = routes[key];
    return typeof r === "string" ? new Response(r, { status: 200 }) : r(req);
  };
  return { fn: fn as typeof fetch, calls };
}
