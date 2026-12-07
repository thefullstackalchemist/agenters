/** One file a chat changed: how it looked when the turn (or chat) started, and now. */
export interface FileChangeView {
  /** Path from the top of the project (git work tree). */
  path: string;
  status: "added" | "modified" | "deleted";
  add: number;
  del: number;
  before?: string;
  after?: string;
  /** Not text, or too big to show: only the counts are given. */
  binary?: boolean;
  tooBig?: boolean;
}

export type ChangesScope = "turn" | "chat";

export type ChatChanges =
  | { available: true; root: string; scope: ChangesScope; since: string; turns: number; files: FileChangeView[]; more: number }
  | { available: false; reason: "not-git" | "no-checkpoint" | "expired"; message: string };
