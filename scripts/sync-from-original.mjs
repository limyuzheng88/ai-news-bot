#!/usr/bin/env node
// Used by a friend's copy (see .github/workflows/update-from-original.yml) to bring
// its code up to date with a release of the original project.
//
//   node scripts/sync-from-original.mjs <original-folder> <copy-folder>
//
// Copies every file from the original into the copy and removes files the original
// no longer has, but never touches the copy's own settings and data:
const KEEP = new Set([
  ".git",              // the copy's history
  ".github",           // workflow files can't be changed by an automated job
  "wrangler.toml",     // the copy's own Worker name and KV namespace id
  ".upstream-version", // which release the copy is on
  "node_modules",
  ".wrangler",
  "dist",
  ".dev.vars",
]);

import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const [, , originalArg, copyArg] = process.argv;
if (!originalArg || !copyArg) {
  console.error("usage: node scripts/sync-from-original.mjs <original-folder> <copy-folder>");
  process.exit(1);
}
const original = resolve(originalArg);
const copy = resolve(copyArg);

/** Remove anything in the copy that the original doesn't have (outside KEEP). */
function prune(rel = "") {
  for (const name of readdirSync(join(copy, rel))) {
    const path = join(rel, name);
    if (!rel && KEEP.has(name)) continue;
    const there = join(original, path);
    const here = join(copy, path);
    if (!existsSync(there) || statSync(here).isDirectory() !== statSync(there).isDirectory()) {
      rmSync(here, { recursive: true, force: true }); // gone upstream, or a file became a folder (or back)
    } else if (statSync(here).isDirectory()) {
      prune(path);
    }
  }
}

prune();
for (const name of readdirSync(original)) {
  if (KEEP.has(name)) continue;
  cpSync(join(original, name), join(copy, name), { recursive: true, force: true });
}
console.log("Copy updated from", original);
