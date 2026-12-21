/**
 * The Files tab's view of a chat's working folder: its tree, its files (now or at a commit) and its git state.
 * Read-only. Every path is relative to the folder and must stay inside it, symlinks included; refs and shas
 * are validated before they reach git.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DirEntry, DirListing, FileContent, GitBranch, GitCommit, GitCommitDetail, GitFileState, GitStatusInfo } from "@agenters/core";
import { git, gitRaw } from "../githost/git.js";
import { HttpError } from "../http.js";

/** Bigger files aren't shown (Monaco gets slow; nobody reads a 5 MB file in a side panel). */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const SNIFF_BYTES = 8000;

const inside = (root: string, p: string) => p === root || p.startsWith(root + path.sep);

/** The folder's real path (symlinks resolved), so containment checks compare like with like. */
export function realRoot(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    throw new HttpError(404, "This chat's folder no longer exists.");
  }
}

/** Clean a relative path from a request: forward slashes, no leading "/", no "..", no NUL. "" is the folder. */
export function cleanRel(rel: string | null | undefined): string {
  const r = (rel ?? "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (r.includes("\0") || r.startsWith("/") || /^[A-Za-z]:/.test(r) || r.split("/").includes("..")) throw new HttpError(400, "bad path");
  return r === "." ? "" : r;
}

/**
 * The absolute path of `rel` in `root`, refusing anything that leads outside it, also through a symlink.
 * A path that doesn't exist (yet) is checked through its nearest existing parent.
 */
export function resolveInside(root: string, rel: string): string {
  const abs = path.resolve(root, cleanRel(rel));
  if (!inside(root, abs)) throw new HttpError(400, "path outside the folder");
  let probe = abs;
  while (!fs.existsSync(probe) && inside(root, path.dirname(probe)) && probe !== root) probe = path.dirname(probe);
  let real: string;
  try {
    real = fs.realpathSync(probe);
  } catch {
    real = probe;
  }
  if (!inside(root, real)) throw new HttpError(403, "That path leads outside the folder.");
  return abs;
}

const SAFE_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9_./~^@{}-]{1,200}$/;
/** A commit-ish safe to hand git: HEAD, HEAD~2, a sha, a branch or tag name, sha^. Never an option. */
export function checkRef(ref: string): string {
  if (!SAFE_REF.test(ref)) throw new HttpError(400, "bad ref");
  return ref;
}
const checkSha = (sha: string) => {
  if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new HttpError(400, "bad commit");
  return sha;
};

async function ignoredOf(root: string, rels: string[]): Promise<Set<string>> {
  if (!rels.length) return new Set();
  try {
    const out = await gitRawInput(root, ["check-ignore", "-z", "--stdin"], rels.join("\0") + "\0");
    return new Set(out.split("\0").filter(Boolean));
  } catch {
    return new Set(); // not a repo, or nothing ignored (git exits 1)
  }
}

/** git with stdin (check-ignore --stdin). */
function gitRawInput(cwd: string, args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = execFile("git", args, { cwd, timeout: 10_000, maxBuffer: 16_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
    p.stdin?.end(input);
  });
}

/** One folder's entries: folders first, then files, by name. `.git` is left out. */
export async function listDir(root: string, rel: string): Promise<DirListing> {
  const dir = cleanRel(rel);
  const abs = resolveInside(root, dir);
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    throw new HttpError(404, "no such folder");
  }
  const entries: DirEntry[] = [];
  for (const d of dirents) {
    if (d.name === ".git") continue;
    const p = dir ? `${dir}/${d.name}` : d.name;
    let kind: DirEntry["kind"] = d.isDirectory() ? "dir" : "file";
    let size: number | undefined;
    const link = d.isSymbolicLink();
    try {
      if (link) {
        const real = fs.realpathSync(path.join(abs, d.name));
        if (!inside(root, real)) continue; // leads outside the folder: not shown
        kind = fs.statSync(real).isDirectory() ? "dir" : "file";
      }
      if (kind === "file") size = fs.statSync(path.join(abs, d.name)).size;
    } catch {
      if (link) continue; // dangling
    }
    if (!d.isDirectory() && !d.isFile() && !link) continue; // sockets, fifos
    entries.push({ name: d.name, path: p, kind, size, ...(link ? { link: true } : {}) });
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.kind === "dir" ? -1 : 1));
  const truncated = entries.length > MAX_ENTRIES;
  const shown = entries.slice(0, MAX_ENTRIES);
  // Plain paths (git sees folders on disk for "dir/" patterns); symlinks would make git reject the whole batch.
  const ignored = await ignoredOf(root, shown.filter((e) => !e.link).map((e) => e.path));
  for (const e of shown) if (ignored.has(e.path)) e.ignored = true;
  return { dir, entries: shown, ...(truncated ? { truncated } : {}) };
}

const isBinary = (b: Buffer) => b.subarray(0, SNIFF_BYTES).includes(0);

/** A file as it is on disk now, or at `ref` (a commit-ish). */
export async function readFile(root: string, rel: string, ref?: string): Promise<FileContent> {
  const p = cleanRel(rel);
  if (!p) throw new HttpError(400, "path required");
  if (ref) {
    const spec = `${checkRef(ref)}:./${p}`;
    let size: number;
    try {
      size = Number(await git(root, ["cat-file", "-s", spec], 10_000));
    } catch {
      return { path: p, ref, size: 0, missing: true };
    }
    if (size > MAX_FILE_BYTES) return { path: p, ref, size, tooLarge: true };
    const buf = await gitRaw(root, ["cat-file", "blob", spec], 10_000);
    return isBinary(buf) ? { path: p, ref, size, binary: true } : { path: p, ref, size, content: buf.toString("utf8") };
  }
  const abs = resolveInside(root, p);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    return { path: p, size: 0, missing: true };
  }
  if (!st.isFile()) throw new HttpError(400, "not a file");
  if (st.size > MAX_FILE_BYTES) return { path: p, size: st.size, tooLarge: true, mtimeMs: st.mtimeMs };
  const buf = fs.readFileSync(abs);
  return isBinary(buf) ? { path: p, size: st.size, binary: true, mtimeMs: st.mtimeMs } : { path: p, size: st.size, content: buf.toString("utf8"), mtimeMs: st.mtimeMs };
}

/** git's two-letter porcelain code as one state. */
export function stateOf(xy: string): GitFileState {
  if (xy === "??") return "?";
  if (xy.includes("U") || xy === "DD" || xy === "AA") return "U";
  if (xy.includes("R") || xy.includes("C")) return "R";
  if (xy[0] === "A") return "A";
  if (xy.includes("D")) return "D";
  return "M";
}

/**
 * Parse `git status --porcelain=v1 -z -b` (paths relative to the repo top) into paths relative to the folder,
 * which sits `prefix` below the top ("" or "sub/dir/"). Changes outside the folder are left out.
 */
export function parseStatus(out: string, prefix: string): GitStatusInfo {
  const info: GitStatusInfo = { repo: true, prefix, files: {} };
  const parts = out.split("\0");
  const rel = (p: string) => (p.startsWith(prefix) ? p.slice(prefix.length) : undefined);
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!;
    if (!rec) continue;
    if (rec.startsWith("## ")) {
      const h = rec.slice(3);
      const m = /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(h);
      if (m) {
        info.branch = m[1] === "HEAD (no branch)" ? undefined : m[1];
        info.upstream = m[2];
        info.ahead = Number(/ahead (\d+)/.exec(m[3] ?? "")?.[1] ?? 0);
        info.behind = Number(/behind (\d+)/.exec(m[3] ?? "")?.[1] ?? 0);
      }
      continue;
    }
    const xy = rec.slice(0, 2);
    const file = rel(rec.slice(3));
    const state = stateOf(xy);
    if (state === "R") {
      const from = parts[++i]; // renames carry their old path next
      if (file !== undefined) {
        info.files[file] = "R";
        if (from) (info.renamedFrom ??= {})[file] = rel(from) ?? from;
      }
      continue;
    }
    if (xy === "!!" || file === undefined || file === "") continue;
    info.files[file] = state;
  }
  return info;
}

export async function gitStatus(root: string): Promise<GitStatusInfo> {
  let prefix: string;
  try {
    prefix = await git(root, ["rev-parse", "--show-prefix"], 10_000);
  } catch {
    return { repo: false, files: {} };
  }
  const out = (await gitRaw(root, ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=normal"], 20_000)).toString("utf8");
  return parseStatus(out, prefix);
}

const FMT = ["%H", "%h", "%P", "%an", "%aI", "%D", "%s"].join("%x1f");

export function parseCommit(rec: string): GitCommit {
  const [sha = "", short = "", parents = "", author = "", date = "", refs = "", subject = ""] = rec.replace(/^\n+/, "").split("\x1f");
  return { sha, short, parents: parents.split(" ").filter(Boolean), author, date, subject, refs: refs.split(", ").filter(Boolean) };
}

/** Commits, newest first: of HEAD (or `ref`, or every branch with `all`), optionally only those touching `file`. */
export async function gitLog(root: string, opts: { limit?: number; skip?: number; ref?: string; all?: boolean; file?: string } = {}): Promise<GitCommit[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const args = ["log", `--format=${FMT}%x1e`, `-n${limit}`, `--skip=${Math.max(opts.skip ?? 0, 0)}`];
  if (opts.all) args.push("--all");
  else if (opts.ref) args.push(checkRef(opts.ref));
  args.push("--");
  if (opts.file) args.push(cleanRel(opts.file) || ".");
  try {
    return (await git(root, args, 20_000)).split("\x1e").map((r) => r.trim()).filter(Boolean).map(parseCommit);
  } catch {
    return []; // not a repo, or no commits yet
  }
}

/** One commit and the files it changed inside the folder (renames detected). */
export async function gitCommit(root: string, sha: string): Promise<GitCommitDetail> {
  checkSha(sha);
  let head: string;
  try {
    head = await git(root, ["log", "-1", `--format=${FMT}%x1f%b`, sha, "--"], 10_000);
  } catch {
    throw new HttpError(404, "no such commit");
  }
  const fields = head.split("\x1f");
  const body = fields.slice(7).join("\x1f").trim();
  const commit = parseCommit(fields.slice(0, 7).join("\x1f"));
  const out = (await gitRaw(root, ["diff-tree", "--no-commit-id", "-r", "-M", "--root", "--relative", "--name-status", "-z", sha], 20_000)).toString("utf8");
  const parts = out.split("\0");
  const files: GitCommitDetail["files"] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i]!;
    if (!code) continue;
    if (code[0] === "R" || code[0] === "C") {
      const from = parts[++i]!;
      files.push({ path: parts[++i]!, state: "R", from });
    } else files.push({ path: parts[++i]!, state: code[0] === "A" ? "A" : code[0] === "D" ? "D" : code[0] === "U" ? "U" : "M" });
  }
  return { ...commit, body, files };
}

export async function gitBranches(root: string): Promise<GitBranch[]> {
  let out: string;
  try {
    out = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%1f%(refname:short)%1f%(HEAD)%1f%(upstream:short)%1f%(committerdate:iso-strict)", "refs/heads", "refs/remotes"], 10_000);
  } catch {
    return [];
  }
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [ref = "", short = "", head = "", upstream = "", date = ""] = l.split("\x1f");
      return { name: ref, short, current: head === "*", remote: ref.startsWith("refs/remotes/"), upstream: upstream || undefined, date: date || undefined };
    })
    .filter((b) => !b.short.endsWith("/HEAD"));
}
