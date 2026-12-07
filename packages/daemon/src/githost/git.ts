/**
 * Local git operations for hand-offs: find your clone of a repo, make an isolated worktree of a branch, push.
 * Branch names come from other people's PRs, so every name is validated before it reaches git, and git
 * never prompts (GIT_TERMINAL_PROMPT=0): a missing credential fails fast instead of hanging.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class GitError extends Error {}

export function git(cwd: string, args: string[], timeoutMs = 60_000, env?: Record<string, string>): Promise<string> {
  return gitRaw(cwd, args, timeoutMs, env).then((b) => b.toString("utf8").trim());
}

/** git's output as bytes (file contents, -z lists), untrimmed. */
export function gitRaw(cwd: string, args: string[], timeoutMs = 60_000, env?: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: timeoutMs, maxBuffer: 64_000_000, encoding: "buffer", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", ...env } }, (err, stdout, stderr) => {
      if (err) reject(new GitError((stderr.toString() || err.message).trim().split("\n").slice(-3).join("\n")));
      else resolve(stdout);
    });
  });
}

/** A branch name safe to pass to git: no options, no path tricks, no refspec syntax. */
export function isSafeBranch(name: string | undefined): name is string {
  return (
    !!name &&
    name.length <= 200 &&
    /^[A-Za-z0-9._/-]+$/.test(name) &&
    !name.startsWith("-") &&
    !name.startsWith("/") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock") &&
    !name.includes("..") &&
    !name.includes("//")
  );
}

/** "git@github.com:o/r.git" / "https://x@bitbucket.org/ws/r" → { host: "github.com", repo: "o/r" }. */
export function parseRemoteUrl(url: string): { host: string; repo: string } | undefined {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i.exec(url.trim());
  if (!m) return undefined;
  const parts = m[2]!.split("/").filter(Boolean);
  if (parts.length < 2) return undefined;
  return { host: m[1]!.toLowerCase(), repo: parts.slice(-2).join("/") };
}

/** Web host for an API base: api.github.com → github.com, ghe.example.com/api/v3 → ghe.example.com. */
export function webHost(apiBase: string): string {
  const h = new URL(apiBase).hostname.toLowerCase();
  if (h === "api.github.com") return "github.com";
  if (h === "api.bitbucket.org") return "bitbucket.org";
  return h;
}

export interface Clone {
  path: string;
  remote: string;
}

/** Which of these folders are clones of `repo` on `host`, and under which remote name. */
export async function findClones(dirs: string[], host: string, repo: string): Promise<Clone[]> {
  const want = repo.toLowerCase();
  const out: Clone[] = [];
  await Promise.all(
    [...new Set(dirs)].filter((d) => fs.existsSync(path.join(d, ".git"))).map(async (dir) => {
      try {
        // The configured URLs, not `git remote -v`, which shows them after insteadOf rewrites.
        for (const line of (await git(dir, ["config", "--get-regexp", "^remote\\..*\\.url$"], 5000)).split("\n")) {
          const [key, url] = line.split(/\s+/);
          const name = key?.replace(/^remote\./, "").replace(/\.url$/, "");
          const p = url && parseRemoteUrl(url);
          if (name && p && p.host === host && p.repo.toLowerCase() === want) {
            out.push({ path: dir, remote: name });
            return;
          }
        }
      } catch {
        /* not a usable repo */
      }
    }),
  );
  return out.sort((a, b) => a.path.length - b.path.length);
}

export async function defaultBranch(clone: string, remote: string): Promise<string> {
  try {
    return (await git(clone, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], 5000)).replace(`${remote}/`, "");
  } catch {
    for (const b of ["main", "master"]) {
      try {
        await git(clone, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${b}`], 5000);
        return b;
      } catch {
        /* next */
      }
    }
    return "main";
  }
}

/**
 * Branches Agenters never pushes to: the remote's default plus main/master, whatever origin/HEAD says
 * (it goes stale, e.g. in clones made from another local clone).
 */
export async function protectedBranches(clone: string, remote: string): Promise<Set<string>> {
  return new Set(["main", "master", await defaultBranch(clone, remote)]);
}

/** Text made safe for a folder or branch-name part: "Fix CI: main" → "Fix-CI-main". */
export function slugify(text: string, max = 50): string {
  return text.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max) || "work";
}

/** A fresh `agenters/<slug>-<id>` branch name and a matching folder under `root`. */
function newWorkspace(root: string, label: string): { localBranch: string; dir: string } {
  const name = `${slugify(label)}-${crypto.randomBytes(3).toString("hex")}`;
  fs.mkdirSync(root, { recursive: true });
  return { localBranch: `agenters/${name}`, dir: path.join(root, name) };
}

export interface WorktreeResult {
  path: string;
  localBranch: string;
  /** False when the branch couldn't be fetched from the remote (a fork PR) and the PR's head was used. */
  onRemote: boolean;
}

/**
 * Fetch `branch` (and `base`, for conflicts) and add a worktree on a new local branch at its tip, under `root`.
 * Your own checkout is untouched. For GitHub fork PRs, falls back to the read-only pull/<n>/head ref.
 */
export async function addWorktree(opts: { clone: string; remote: string; branch: string; base?: string; prNumber?: number; root: string; label: string }): Promise<WorktreeResult> {
  const { clone, remote, branch } = opts;
  if (!isSafeBranch(branch) || (opts.base && !isSafeBranch(opts.base))) throw new GitError("unsafe branch name");
  const { localBranch, dir } = newWorkspace(opts.root, opts.label);
  let start = `refs/remotes/${remote}/${branch}`;
  let onRemote = true;
  try {
    await git(clone, ["fetch", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`]);
  } catch (e) {
    if (!opts.prNumber) throw e;
    await git(clone, ["fetch", "--no-tags", remote, `pull/${opts.prNumber}/head`]); // GitHub fork PRs
    start = (await git(clone, ["rev-parse", "FETCH_HEAD"])).trim();
    onRemote = false;
  }
  if (opts.base) await git(clone, ["fetch", "--no-tags", remote, `+refs/heads/${opts.base}:refs/remotes/${remote}/${opts.base}`]);
  await git(clone, ["worktree", "add", "-b", localBranch, "--", dir, start]);
  return { path: dir, localBranch, onRemote };
}

/** Commits on HEAD that `remoteRef` doesn't have. */
export async function commitsAhead(cwd: string, remoteRef: string): Promise<number> {
  try {
    return Number(await git(cwd, ["rev-list", "--count", `${remoteRef}..HEAD`], 10_000));
  } catch {
    return Number(await git(cwd, ["rev-list", "--count", "HEAD", "--not", "--remotes"], 10_000));
  }
}

/** Push HEAD to `branch` on `remote`. Never forced. */
export async function pushHead(cwd: string, remote: string, branch: string): Promise<void> {
  if (!isSafeBranch(branch)) throw new GitError("unsafe branch name");
  await git(cwd, ["push", "--", remote, `HEAD:refs/heads/${branch}`], 120_000);
}

/** A worktree of the folder's current commit on a new local branch: a clean place for a fix, without the user's uncommitted work. */
export async function addWorktreeAtHead(opts: { repo: string; root: string; label: string }): Promise<{ path: string; localBranch: string; baseSha: string }> {
  const { localBranch, dir } = newWorkspace(opts.root, opts.label);
  const baseSha = await git(opts.repo, ["rev-parse", "HEAD"], 5000);
  await git(opts.repo, ["worktree", "add", "-b", localBranch, "--", dir, baseSha]);
  return { path: dir, localBranch, baseSha };
}

/** The remote to push a new branch to: "origin" when there is one, else the first remote. */
export async function pushRemote(repo: string): Promise<{ name: string; url: string } | undefined> {
  const lines = (await git(repo, ["remote", "-v"], 5000)).split("\n").filter((l) => l.endsWith("(push)"));
  const parsed = lines.map((l) => l.split(/\s+/)).map(([name, url]) => ({ name: name!, url: url! }));
  return parsed.find((r) => r.name === "origin") ?? parsed[0];
}

/** A web link to open a PR from `branch`, for GitHub and Bitbucket remotes. */
export function newPrUrl(remoteUrl: string, branch: string, base: string): string | undefined {
  const r = parseRemoteUrl(remoteUrl);
  if (!r) return undefined;
  if (r.host === "bitbucket.org") return `https://bitbucket.org/${r.repo}/pull-requests/new?source=${encodeURIComponent(branch)}&dest=${encodeURIComponent(base)}`;
  if (r.host === "github.com" || r.host.startsWith("github.")) return `https://${r.host}/${r.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1`;
  return undefined;
}
