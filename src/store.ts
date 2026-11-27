import type { Env, Source } from "./types";

export const SEEN_CAP = 300;
const SOURCES_KEY = "sources";
const seenKey = (id: string) => `seen:${id}`;

async function readJson<T>(env: Env, key: string, fallback: T): Promise<T> {
  const raw = await env.STATE.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const getSources = (env: Env) => readJson<Source[]>(env, SOURCES_KEY, []);

export async function saveSources(env: Env, sources: Source[]): Promise<void> {
  await env.STATE.put(SOURCES_KEY, JSON.stringify(sources));
}

export const getSeen = (env: Env, id: string) => readJson<string[]>(env, seenKey(id), []);

/** Stores the newest SEEN_CAP urls (the array is ordered oldest → newest). */
export async function saveSeen(env: Env, id: string, urls: string[]): Promise<void> {
  await env.STATE.put(seenKey(id), JSON.stringify(urls.slice(-SEEN_CAP)));
}

export async function deleteSeen(env: Env, id: string): Promise<void> {
  await env.STATE.delete(seenKey(id));
}
