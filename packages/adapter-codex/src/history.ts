/**
 * Codex's chats, read from its rollout files: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, one
 * { timestamp, type, payload } per line. The first line is session_meta (id, cwd, …). What happened is in
 * event_msg/item_completed lines (UserMessage, AgentMessage, CommandExecution, FileChange, …); older files only
 * have response_item lines, used as a fallback. Chat names come from session_index.jsonl. Read-only.
 */
import fs from "node:fs";
import path from "node:path";
import type { ChatBlock, ChatMessage, HistorySession } from "@agenters/core";
import { toStoredPath } from "@agenters/core";
import { codexHome } from "./hooks.js";
import { AGENT_ID } from "./normalize.js";

type Json = Record<string, unknown>;
interface Line {
  timestamp?: string;
  type?: string;
  payload?: Json;
}

const sessionsDir = (home = codexHome()) => path.join(home, "sessions");
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function parse(file: string): Line[] {
  const out: Line[] = [];
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as Line);
    } catch {
      /* a line being written */
    }
  }
  return out;
}

/** Every rollout file, newest folder first. */
function rollouts(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => b.name.localeCompare(a.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(root, 0);
  return out;
}

/** Chat names Codex gave (or you set): the last entry per id wins. */
function names(home: string): Map<string, string> {
  const m = new Map<string, string>();
  try {
    for (const l of fs.readFileSync(path.join(home, "session_index.jsonl"), "utf8").split("\n")) {
      try {
        const j = JSON.parse(l) as { id?: string; thread_name?: string };
        if (j.id && j.thread_name) m.set(j.id, j.thread_name);
      } catch {
        /* skip */
      }
    }
  } catch {
    /* no index yet */
  }
  return m;
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map((c: Json) => str(c.text) ?? "").filter(Boolean).join("\n") : (str(content) ?? "");

/** What Codex adds to your messages for itself (environment, instructions), not what you typed. */
const isContext = (text: string) => /^\s*<(environment_context|user_instructions|permissions instructions|turn_aborted)/.test(text);

/** One completed item as chat messages: your text, its reply, its reasoning summary, or a tool call with its result. */
function itemMessages(item: Json, id: string, ts: string | undefined): ChatMessage[] {
  const msg = (role: ChatMessage["role"], blocks: ChatBlock[], suffix = ""): ChatMessage => ({ id: `${id}${suffix}`, role, ts, blocks });
  const tool = (name: string, input: unknown, result: string, isError = false): ChatMessage[] => [
    msg("assistant", [{ type: "tool_use", id, name, input }]),
    msg("user", [{ type: "tool_result", toolUseId: id, content: result, isError }], ":r"),
  ];
  switch (item.type) {
    case "UserMessage": {
      const text = textOf(item.content);
      return text && !isContext(text) ? [msg("user", [{ type: "text", text }])] : [];
    }
    case "AgentMessage": {
      const text = textOf(item.content);
      return text ? [msg("assistant", [{ type: "text", text }])] : [];
    }
    case "Reasoning": {
      const text = [...(Array.isArray(item.summary_text) ? item.summary_text : []), ...(Array.isArray(item.raw_content) ? item.raw_content : [])].filter((t) => typeof t === "string").join("\n\n");
      return text ? [msg("assistant", [{ type: "thinking", text }])] : [];
    }
    case "CommandExecution": {
      const cmd = Array.isArray(item.command) ? String(item.command[item.command.length - 1] ?? "") : (str(item.command) ?? "");
      return tool("Bash", { command: cmd }, str(item.aggregated_output) ?? "", item.status === "failed" || item.status === "declined");
    }
    case "FileChange": {
      const changes = item.changes && typeof item.changes === "object" ? Object.keys(item.changes) : [];
      return tool("Edit", { file_path: changes[0], files: changes }, str(item.stdout) ?? str(item.stderr) ?? "", item.status === "failed" || item.status === "declined");
    }
    case "Extension":
      if (item.kind === "web.search") return tool("WebSearch", { query: item.query }, "");
      return [];
    case "McpToolCall": {
      const name = `mcp__${str(item.server) ?? "mcp"}__${str(item.tool) ?? "tool"}`;
      const err = (item.error as Json | null)?.message;
      return tool(name, item.arguments ?? {}, str(err) ?? JSON.stringify((item.result as Json | null)?.content ?? ""), !!err);
    }
    default:
      return [];
  }
}

function transcript(lines: Line[], sessionId: string): ChatMessage[] {
  const items = lines.filter((l) => l.type === "event_msg" && l.payload?.type === "item_completed" && l.payload.item);
  if (items.length) return items.flatMap((l, i) => itemMessages(l.payload!.item as Json, `${sessionId}:${i}`, l.timestamp));
  // Older rollouts: the model's view only (messages, no tool details).
  return lines.flatMap((l, i): ChatMessage[] => {
    const p = l.payload;
    if (l.type !== "response_item" || p?.type !== "message" || (p.role !== "user" && p.role !== "assistant")) return [];
    const text = textOf(p.content);
    return text && !isContext(text) ? [{ id: `${sessionId}:${i}`, role: p.role, ts: l.timestamp, blocks: [{ type: "text", text }] }] : [];
  });
}

/** Parsed files, kept while unchanged (listing runs often; rollouts only grow). */
const cache = new Map<string, { mtimeMs: number; session?: HistorySession }>();

function summarize(file: string, title: Map<string, string>): HistorySession | undefined {
  const st = fs.statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.session && { ...hit.session, title: title.get(hit.session.externalSessionId) ?? hit.session.title };
  const lines = parse(file);
  const meta = lines.find((l) => l.type === "session_meta")?.payload;
  const id = str(meta?.id) ?? str(meta?.session_id);
  // Subagents' threads belong to their parent's chat.
  const sub = !!meta && (!!meta.parent_thread_id || (typeof meta.source === "object" && meta.source !== null && "subagent" in meta.source) || meta.thread_source === "subagent");
  let session: HistorySession | undefined;
  if (id && !sub) {
    const first = transcript(lines, id).find((m) => m.role === "user" && m.blocks[0]?.type === "text");
    const firstText = first?.blocks[0]?.type === "text" ? first.blocks[0].text : undefined;
    const cwd = str(meta?.cwd);
    session = {
      agent: AGENT_ID,
      externalSessionId: id,
      cwd: cwd ? toStoredPath(cwd) : undefined,
      title: firstText?.replace(/\s+/g, " ").slice(0, 80),
      startedAt: str(meta?.timestamp) ?? new Date(st.birthtimeMs || st.mtimeMs).toISOString(),
      lastActivityAt: new Date(st.mtimeMs).toISOString(),
      transcriptPath: toStoredPath(file),
    };
    // A chat with nothing you typed (opened and closed) isn't worth listing.
    if (!firstText) session = undefined;
  }
  cache.set(file, { mtimeMs: st.mtimeMs, session });
  return session && { ...session, title: title.get(session.externalSessionId) ?? session.title };
}

export function listCodexSessions(home = codexHome()): HistorySession[] {
  const title = names(home);
  return rollouts(sessionsDir(home)).flatMap((f) => {
    try {
      const s = summarize(f, title);
      return s ? [s] : [];
    } catch {
      return [];
    }
  });
}

export function readCodexTranscript(externalSessionId: string, home = codexHome()): ChatMessage[] | undefined {
  // The id is the end of the file name: rollout-<time>-<id>.jsonl.
  const file = rollouts(sessionsDir(home)).find((f) => f.endsWith(`-${externalSessionId}.jsonl`));
  return file ? transcript(parse(file), externalSessionId) : undefined;
}
