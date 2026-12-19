import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "..", "scripts", "sync-from-original.mjs");
const write = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
const read = (root, path) => readFileSync(join(root, path), "utf8");

describe("sync-from-original (used by a friend's copy to update itself)", () => {
  function setup() {
    const original = mkdtempSync(join(tmpdir(), "original-"));
    const copy = mkdtempSync(join(tmpdir(), "copy-"));
    // the new version of the original project
    write(original, "src/index.ts", "new index");
    write(original, "src/new-file.ts", "brand new");
    write(original, "README.md", "new readme");
    write(original, "wrangler.toml", 'name = "ai-news-bot"\nid = "REPLACE_WITH_YOUR_KV_NAMESPACE_ID"');
    write(original, ".github/workflows/new.yml", "new workflow");
    // the friend's copy as it is today
    write(copy, "src/index.ts", "old index");
    write(copy, "src/removed-upstream.ts", "gone in the new version");
    write(copy, "README.md", "old readme");
    write(copy, "wrangler.toml", 'name = "amy-news"\nid = "amys-real-kv-id"');
    write(copy, ".github/workflows/ci.yml", "friend's workflow");
    write(copy, ".git/HEAD", "ref: refs/heads/main");
    write(copy, "node_modules/pkg/index.js", "dependency");
    write(copy, ".upstream-version", "v1.0");
    execFileSync("node", [script, original, copy]);
    return { original, copy };
  }

  it("updates the code and docs to the new version", () => {
    const { copy } = setup();
    expect(read(copy, "src/index.ts")).toBe("new index");
    expect(read(copy, "src/new-file.ts")).toBe("brand new");
    expect(read(copy, "README.md")).toBe("new readme");
  });

  it("removes files the new version no longer has", () => {
    const { copy } = setup();
    expect(existsSync(join(copy, "src/removed-upstream.ts"))).toBe(false);
  });

  it("keeps the friend's own settings, git data, workflows and installed packages", () => {
    const { copy } = setup();
    expect(read(copy, "wrangler.toml")).toContain("amys-real-kv-id");
    expect(read(copy, ".github/workflows/ci.yml")).toBe("friend's workflow");
    expect(existsSync(join(copy, ".github/workflows/new.yml"))).toBe(false);
    expect(read(copy, ".git/HEAD")).toBe("ref: refs/heads/main");
    expect(read(copy, "node_modules/pkg/index.js")).toBe("dependency");
    expect(read(copy, ".upstream-version")).toBe("v1.0");
  });

  it("refuses to run without both folders", () => {
    expect(() => execFileSync("node", [script], { stdio: "pipe" })).toThrow();
  });
});
