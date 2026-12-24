// One-tap "Turn on automatic updates" for copies made with the Deploy to Cloudflare button.
// Cloudflare doesn't copy workflow files into new repos, so the owner adds this tiny one
// themselves; it calls the real update logic in the original repo (update-copy.yml).

/** Must match .github/workflows/update-from-original.yml exactly (a test checks this). */
export const CALLER_WORKFLOW = "name: Update from the original\non:\n  schedule:\n    - cron: \"23 19 * * *\" # daily, 03:23 Singapore time\n  workflow_dispatch:\npermissions:\n  contents: write\njobs:\n  update:\n    uses: limyuzheng88/ai-news-bot/.github/workflows/update-copy.yml@main\n";

const WORKFLOW_PATH = ".github/workflows/update-from-original.yml";

export interface Repo {
  owner: string;
  repo: string;
}

/** Accepts "github.com/owner/repo", a full GitHub URL (with or without .git or /tree/...), or "owner/repo". */
export function parseRepo(input: string): Repo | undefined {
  const s = input.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const path = /^github\.com\//i.test(s) ? s.slice("github.com/".length) : /^[^/.]+\//.test(s) && !s.includes(".com/") ? s : undefined;
  if (!path) return undefined;
  const [owner, rawRepo] = path.split(/[/?#]/);
  const repo = (rawRepo ?? "").replace(/\.git$/i, "");
  const ok = (x: string) => /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/.test(x) && !x.includes("..");
  return owner && repo && ok(owner) && ok(repo) ? { owner, repo } : undefined;
}

/** GitHub's "create new file" page in the copy, pre-filled with the tiny update workflow. */
export function updatesLink({ owner, repo }: Repo): string {
  const q = new URLSearchParams({ filename: WORKFLOW_PATH, value: CALLER_WORKFLOW });
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/new/main?${q.toString()}`;
}
