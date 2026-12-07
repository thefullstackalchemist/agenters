/**
 * The files of a project folder, for "@" mentions in the composer: git's view when it's a repo (tracked plus
 * untracked, minus ignored), else a bounded walk that skips dependency and build folders.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", "out", "target", ".venv", "venv", "__pycache__", ".cache", "coverage"]);
const MAX_FILES = 50_000;
const cache = new Map<string, { at: number; files: string[] }>();

/** Relative paths under `cwd` (forward slashes), cached for `ttlMs`. */
export function listProjectFiles(cwd: string, ttlMs = 30_000): string[] {
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < ttlMs) return hit.files;
  let files: string[];
  try {
    const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    files = out.split("\n").filter(Boolean).slice(0, MAX_FILES);
  } catch {
    files = walk(cwd);
  }
  cache.set(cwd, { at: Date.now(), files });
  return files;
}

function walk(root: string): string[] {
  const out: string[] = [];
  const queue = [""];
  while (queue.length && out.length < MAX_FILES) {
    const rel = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) !SKIP.has(e.name) && queue.push(p);
      else if (e.isFile()) out.push(p);
    }
  }
  return out;
}

/**
 * The best matches for what was typed after "@": the file name starting with it first, then the name
 * containing it, then anywhere in the path; shorter paths first within each. Folders of matches are offered too.
 */
export function matchFiles(files: string[], query: string, limit = 20): string[] {
  const q = query.toLowerCase();
  if (!q) return files.filter((f) => !f.includes("/")).slice(0, limit);
  const dirs = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/") + "/");
  }
  const score = (p: string) => {
    const lp = p.toLowerCase();
    const name = lp.replace(/\/$/, "").split("/").pop()!;
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    if (lp.includes(q)) return 2;
    return -1;
  };
  return [...files, ...dirs]
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.p.length - b.p.length || a.p.localeCompare(b.p))
    .slice(0, limit)
    .map((x) => x.p);
}
