import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// bots.json lists your extra topic bots, deployed from this repo next to the main bot.
const bots = JSON.parse(readFileSync(fileURLToPath(new URL("../bots.json", import.meta.url)), "utf8"));
const MAIN_WORKER = "ai-news-bot";

describe("bots.json (your topic bots)", () => {
  it("is a list", () => expect(Array.isArray(bots)).toBe(true));

  it.each(bots.map((b) => [b.name, b]))("%s has a valid entry", (_name, bot) => {
    expect(Object.keys(bot).every((k) => ["name", "secrets", "kvNamespaceId"].includes(k))).toBe(true);
    // A valid Worker name: lowercase letters, numbers and dashes.
    expect(bot.name).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
    expect(bot.name).not.toBe(MAIN_WORKER);
    // Suffix of its GitHub secrets, e.g. INVEST -> TELEGRAM_BOT_TOKEN_INVEST, GEMINI_API_KEY_INVEST.
    expect(bot.secrets).toMatch(/^[A-Z][A-Z0-9_]*$/);
    if (bot.kvNamespaceId !== undefined) expect(bot.kvNamespaceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("has no duplicate names or secret suffixes", () => {
    expect(new Set(bots.map((b) => b.name)).size).toBe(bots.length);
    expect(new Set(bots.map((b) => b.secrets)).size).toBe(bots.length);
  });
});
