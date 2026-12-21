/** Pure helpers for the Files tab (tested in test/files-model.test.ts). */
import type { GitFileState, GitStatusInfo } from "@agenters/shared";

export const STATE_LABEL: Record<GitFileState, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", U: "Conflict", "?": "Untracked" };

/**
 * Git's mark for a tree row. Files: their own state, or "?" inside an untracked folder (git lists only the
 * folder, as "dir/"). Folders: "?" when untracked, "•" when something inside changed.
 */
export function rowState(path: string, kind: "dir" | "file", files: Record<string, GitFileState>): GitFileState | "•" | undefined {
  const own = files[path] ?? (kind === "dir" ? files[`${path}/`] : undefined);
  if (own) return own;
  for (const k of Object.keys(files)) {
    if (k.endsWith("/") && path.startsWith(k)) return "?";
    if (kind === "dir" && k.startsWith(`${path}/`)) return "•";
  }
  return undefined;
}

/** Paths from the repo's top (the Changes tab's) as paths in the folder, dropping those outside it. */
export function inFolder(repoPaths: string[], status: Pick<GitStatusInfo, "prefix"> | null): string[] {
  const prefix = status?.prefix ?? "";
  return repoPaths.flatMap((p) => (p.startsWith(prefix) ? [p.slice(prefix.length)] : []));
}

/** "a/b/c.ts" → folders to open so it shows: ["a", "a/b"]. */
export function parentsOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Whether `path` or anything under it is in `set` (for "changed by this chat" on folders). */
export function touches(path: string, kind: "dir" | "file", set: Set<string>): boolean {
  if (set.has(path)) return true;
  if (kind !== "dir") return false;
  for (const p of set) if (p.startsWith(`${path}/`)) return true;
  return false;
}

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
