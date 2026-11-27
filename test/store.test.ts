import { describe, it, expect } from "vitest";
import { getSources, saveSources, getSeen, saveSeen, SEEN_CAP } from "../src/store";
import { makeEnv } from "./helpers";
import type { Source } from "../src/types";

describe("store", () => {
  it("returns [] when nothing stored", async () => {
    const env = makeEnv();
    expect(await getSources(env)).toEqual([]);
    expect(await getSeen(env, "x")).toEqual([]);
  });

  it("round-trips sources", async () => {
    const env = makeEnv();
    const s: Source[] = [{ id: "a", name: "A", url: "https://a.com", kind: "page", addedAt: "t" }];
    await saveSources(env, s);
    expect(await getSources(env)).toEqual(s);
  });

  it("keeps only the newest 300 seen urls", async () => {
    const env = makeEnv();
    const urls = Array.from({ length: 350 }, (_, i) => `u${i}`);
    await saveSeen(env, "a", urls);
    const got = await getSeen(env, "a");
    expect(SEEN_CAP).toBe(300);
    expect(got.length).toBe(300);
    expect(got[0]).toBe("u50");
    expect(got.at(-1)).toBe("u349");
  });
});
