import type { AgentAsk } from "@agenters/shared";

/**
 * Agent-agnostic conversation model. Transcripts read from disk (history) and live streams (chat)
 * are both converted to these shapes, so the UI renders every agent the same way.
 */

export type ChatBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean; images?: ImageRef[] }
  | ({ type: "image" } & Partial<ImageRef>);

/**
 * An image in a transcript (attached by you, or returned by a tool). The bytes stay on disk: `ref` names
 * the image within its session ("<message id>/<n>"), and the UI loads it on demand.
 */
export interface ImageRef {
  mediaType?: string;
  ref: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  ts?: string;
  blocks: ChatBlock[];
  /** True for messages from a subagent / side conversation. */
  sidechain?: boolean;
  /** A user message sent while the agent was working (it reached the agent mid-turn). */
  aside?: boolean;
  model?: string;
}

/** A session found on disk, possibly from before Agenters was installed. */
export interface HistorySession {
  agent: string;
  externalSessionId: string;
  cwd?: string;
  title?: string;
  gitBranch?: string;
  startedAt?: string;
  lastActivityAt?: string;
  /** Where the transcript lives (for display only). */
  transcriptPath?: string;
}

export interface LiveProcess {
  agent: string;
  pid: number;
  externalSessionId: string;
  cwd?: string;
  startedAt?: string;
  /** "interactive" (a terminal), "headless", ... as reported by the agent. */
  kind?: string;
}

/** An image sent with a chat message. `data` is base64 without a data: prefix. */
export interface ChatAttachment {
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
}

export interface ContextFile {
  path: string;
  /** e.g. "user memory", "project CLAUDE.md", "auto memory", "scratchpad". */
  label: string;
  size: number;
  modifiedAt: string;
}

export interface ChatUsage {
  contextTokens?: number;
  contextWindow?: number;
  /** Since this run started (Agenters started or resumed the chat). */
  costUsd?: number;
  model?: string;
}

export interface ChatTodo {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

/** Events a ChatRun emits while the agent works. */
export type ChatStreamEvent =
  | { type: "started"; sessionId: string; model?: string; cwd?: string; tools?: string[]; slashCommands?: string[]; skills?: string[] }
  | { type: "message"; message: ChatMessage }
  | { type: "delta"; messageId: string; text: string }
  /**
   * The agent wants to use a tool and needs a yes/no from the user (answer with ChatRun.answerPermission), or,
   * with `ask`, needs answers, a plan approval or a form filled in (an AskReply goes back with the "allow").
   */
  | { type: "permission"; requestId: string; tool: string; summary: string; input: unknown; ask?: AgentAsk }
  | { type: "turn_end"; ok: boolean; error?: string; costUsd?: number; durationMs?: number }
  /** How full the context is (tokens the last request used, of the model's window) and what the run cost so far. */
  | { type: "usage"; usage: ChatUsage }
  /** The agent's own task list (Claude's TodoWrite, Codex's plan), whole each time it changes. */
  | { type: "todos"; todos: ChatTodo[] }
  /** The permission mode now in effect (set by the user, or changed by the agent, e.g. on leaving plan mode); or why a change was refused. */
  | { type: "mode"; mode?: string; error?: string }
  | { type: "stderr"; text: string }
  | { type: "exit"; code: number | null };
