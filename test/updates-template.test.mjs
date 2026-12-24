import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CALLER_WORKFLOW } from "../src/updates.ts";

// Only meaningful in the original repo: copies keep their own .github/ (or have none),
// and this test runs inside each copy's update job before it saves an update.
const inOriginal = !process.env.GITHUB_REPOSITORY || process.env.GITHUB_REPOSITORY === "limyuzheng88/ai-news-bot";

describe("the one-tap link's workflow", () => {
  it.skipIf(!inOriginal)("is exactly the repo's .github/workflows/update-from-original.yml", () => {
    const file = readFileSync(fileURLToPath(new URL("../.github/workflows/update-from-original.yml", import.meta.url)), "utf8");
    expect(CALLER_WORKFLOW).toBe(file);
  });
});
