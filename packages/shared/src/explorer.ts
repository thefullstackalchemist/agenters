/**
 * The Files tab: a chat's working folder as a tree, its files (now or at any commit), and its git state.
 * Paths are relative to that folder, with forward slashes.
 */

/** How git sees a path: Modified, Added, Deleted, Renamed, Unmerged (conflict), untracked (?). */
export type GitFileState = "M" | "A" | "D" | "R" | "U" | "?";

export interface DirEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  /** A symlink (followed only when it stays inside the folder). */
  link?: boolean;
  size?: number;
  /** Matched by .gitignore: shown dimmed, still browsable. */
  ignored?: boolean;
}

export interface DirListing {
  dir: string;
  entries: DirEntry[];
  /** More entries than are listed. */
  truncated?: boolean;
}

export interface FileContent {
  path: string;
  /** The commit it was read from; absent: the file on disk now. */
  ref?: string;
  size: number;
  /** Absent when binary, too large, or missing at that ref. */
  content?: string;
  binary?: boolean;
  tooLarge?: boolean;
  /** The file doesn't exist there (added later, deleted, or not in that commit). */
  missing?: boolean;
  /** On-disk files: when it last changed (ms), to notice changes. */
  mtimeMs?: number;
}

export interface GitStatusInfo {
  /** Inside a git repository. Everything else is absent when not. */
  repo: boolean;
  branch?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** Changed paths (relative to the folder; untracked folders end with "/"). */
  files: Record<string, GitFileState>;
  /** Where the folder sits below the repo's top ("" at the top, else "sub/dir/"): repo-relative paths start with it. */
  prefix?: string;
  /** Where a renamed file came from. */
  renamedFrom?: Record<string, string>;
}

export interface GitCommit {
  sha: string;
  short: string;
  parents: string[];
  author: string;
  /** ISO time. */
  date: string;
  subject: string;
  /** Branches and tags pointing at it ("HEAD -> main", "origin/main", "tag: v1"). */
  refs: string[];
}

export interface GitCommitDetail extends GitCommit {
  body: string;
  /** Files it changed inside the folder. */
  files: { path: string; state: GitFileState; from?: string }[];
}

export interface GitBranch {
  name: string;
  short: string;
  current: boolean;
  remote: boolean;
  upstream?: string;
  /** ISO time of its latest commit. */
  date?: string;
}
