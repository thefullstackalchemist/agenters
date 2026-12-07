/**
 * Checkpoints: what a chat changed in its project, and undoing it.
 *
 * When a turn starts, the project's files are written into its own git repo as a tree object, through a
 * throwaway index: the branch, index, stash and working tree are not touched (like `git stash create`, it only
 * adds objects). A chat's changes are the difference between a checkpoint and the files now, so edits made
 * any way (edit tools, shell commands, generators) and new files all show. Files git ignores are not covered.
 * Edits made by anyone else in the same folder during the turn show too: the diff is the folder, not the agent.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findGitRoot, type ChangesScope, type ChatChanges, type Checkpoint, type FileChangeView, type Store } from "@agenters/core";
import { git, gitRaw } from "./githost/git.js";

const SNAPSHOT_MS = 30_000;
/** Files listed with contents; past this only the count is given. */
const MAX_FILES = 300;
/** Bigger files show counts only. */
const MAX_TEXT_BYTES = 400_000;

type Snapshot = Omit<Checkpoint, "at">;
type Status = FileChangeView["status"];

export class Checkpoints {
  constructor(
    private store: Store,
    private log: (m: string) => void = () => {},
    /** Off: turns don't checkpoint (tests that run chats in a real repo). */
    private enabled = true,
  ) {}

  /** The project's files now, as a tree object (undefined outside git, or if git fails). */
  async snapshot(cwd: string | undefined): Promise<Snapshot | undefined> {
    const root = findGitRoot(cwd);
    if (!root) return undefined;
    const index = path.join(os.tmpdir(), `agenters-index-${crypto.randomUUID()}`);
    try {
      // Start from the repo's own index so only files that changed since are read again.
      const real = path.resolve(root, await git(root, ["rev-parse", "--git-path", "index"], 5000));
      try {
        fs.copyFileSync(real, index);
      } catch {
        /* a new repo has no index yet */
      }
      const env = { GIT_INDEX_FILE: index };
      await git(root, ["add", "-A", "--", "."], SNAPSHOT_MS, env);
      return { root, tree: await git(root, ["write-tree"], SNAPSHOT_MS, env) };
    } catch (e) {
      this.log(`checkpoint failed in ${root}: ${(e as Error).message}`);
      return undefined;
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  /** The files as a turn starts (undefined when checkpoints are off). */
  begin(cwd: string | undefined): Promise<Snapshot | undefined> {
    return this.enabled ? this.snapshot(cwd) : Promise.resolve(undefined);
  }

  /** Mark the start of a turn of this chat: snapshot now, record it. */
  async turnStarted(sessionId: string, cwd: string | undefined): Promise<void> {
    const snap = await this.begin(cwd);
    if (snap) this.record(sessionId, snap);
  }

  record(sessionId: string, snap: Snapshot, at = new Date().toISOString()): void {
    this.store.addCheckpoint(sessionId, { ...snap, at });
  }

  /** The files changed since the latest turn started ("turn") or since the first turn Agenters saw ("chat"). */
  async changes(sessionId: string, scope: ChangesScope, cwd: string | undefined, contents = true): Promise<ChatChanges> {
    const found = await this.compare(sessionId, scope, cwd);
    if (!found.available) return found;
    const { base, list, counts } = found;
    const files: FileChangeView[] = [];
    for (const [p, status] of list.slice(0, MAX_FILES)) {
      const n = counts.get(p);
      const f: FileChangeView = { path: p, status, add: n?.add ?? 0, del: n?.del ?? 0 };
      if (n?.binary) f.binary = true;
      else if (contents) {
        const before = status === "added" ? Buffer.alloc(0) : await gitRaw(base.root, ["cat-file", "blob", `${base.tree}:${p}`], 10_000).catch(() => Buffer.alloc(0));
        const after = status === "deleted" ? Buffer.alloc(0) : readMaybe(path.join(base.root, p));
        if (before.length > MAX_TEXT_BYTES || after.length > MAX_TEXT_BYTES) f.tooBig = true;
        else if (isBinary(before) || isBinary(after)) f.binary = true;
        else Object.assign(f, { before: before.toString("utf8"), after: after.toString("utf8") });
      }
      files.push(f);
    }
    return { available: true, root: base.root, scope, since: base.at, turns: this.store.checkpoints(sessionId).length, files, more: Math.max(0, list.length - MAX_FILES) };
  }

  /**
   * Put these files back the way they were at the checkpoint: restore the old contents, or delete a file the
   * chat created. Only files in the current change list are touched. Returns the paths undone.
   */
  async undo(sessionId: string, scope: ChangesScope, cwd: string | undefined, paths: string[]): Promise<string[]> {
    const found = await this.compare(sessionId, scope, cwd);
    if (!found.available) throw new Error(found.message);
    const { base, list } = found;
    const status = new Map(list);
    const done: string[] = [];
    for (const p of new Set(paths)) {
      const st = status.get(p);
      const abs = path.resolve(base.root, p);
      if (!st || !abs.startsWith(base.root + path.sep)) continue;
      if (st === "added") fs.rmSync(abs, { force: true });
      else {
        const old = await gitRaw(base.root, ["cat-file", "blob", `${base.tree}:${p}`], 10_000);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, old);
      }
      done.push(p);
    }
    return done;
  }

  private async compare(sessionId: string, scope: ChangesScope, cwd: string | undefined) {
    const cps = this.store.checkpoints(sessionId);
    const base = scope === "chat" ? cps[0] : cps.at(-1);
    if (!base) {
      const message = findGitRoot(cwd) ? "Changes show from the next message on: Agenters notes the project's files when each turn starts." : "This chat's folder isn't a git repository, so its changes can't be tracked.";
      return { available: false as const, reason: findGitRoot(cwd) ? ("no-checkpoint" as const) : ("not-git" as const), message };
    }
    const now = await this.snapshot(base.root);
    if (!now) return { available: false as const, reason: "expired" as const, message: "Couldn't read the project's files with git." };
    let raw: Buffer, num: Buffer;
    try {
      raw = await gitRaw(base.root, ["diff", "--name-status", "-z", "--no-renames", base.tree, now.tree], 30_000);
      num = await gitRaw(base.root, ["diff", "--numstat", "-z", "--no-renames", base.tree, now.tree], 30_000);
    } catch {
      return { available: false as const, reason: "expired" as const, message: "This checkpoint is gone (git cleaned it up), so these changes can't be shown." };
    }
    return { available: true as const, base, list: parseNameStatus(raw), counts: parseNumstat(num) };
  }
}

/** `git diff --name-status -z`: "M\0path\0A\0path\0…". */
export function parseNameStatus(raw: Buffer): [string, Status][] {
  const parts = raw.toString("utf8").split("\0");
  const out: [string, Status][] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i]![0];
    out.push([parts[i + 1]!, code === "A" ? "added" : code === "D" ? "deleted" : "modified"]);
  }
  return out;
}

/** `git diff --numstat -z`: "add\tdel\tpath\0…", with "-\t-" for binary files. */
export function parseNumstat(raw: Buffer): Map<string, { add: number; del: number; binary: boolean }> {
  const m = new Map<string, { add: number; del: number; binary: boolean }>();
  for (const rec of raw.toString("utf8").split("\0")) {
    const r = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(rec);
    if (r) m.set(r[3]!, { add: Number(r[1]) || 0, del: Number(r[2]) || 0, binary: r[1] === "-" });
  }
  return m;
}

const readMaybe = (f: string): Buffer => {
  try {
    return fs.readFileSync(f);
  } catch {
    return Buffer.alloc(0);
  }
};

const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0);
