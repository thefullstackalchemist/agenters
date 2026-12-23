/**
 * Pure helpers that turn a transcript into what the chat shows. No React here, so they are unit-tested
 * (packages/ui/test/chat-model.test.ts).
 */
import { shortPath } from "@agenters/shared";
import type { ChatBlock, ChatMessage } from "../api";

export type ToolUse = Extract<ChatBlock, { type: "tool_use" }>;
export type ToolResult = Extract<ChatBlock, { type: "tool_result" }>;

/** A tool's display name: MCP tools ("mcp__<server>__<tool>") as "<tool> (<server>)", as Claude Code shows them. */
export function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[2]} (${m[1]})` : name;
}

/** One-line description of a tool call. */
export function toolSummary(t: ToolUse): string {
  const i = t.input ?? {};
  const s = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : "");
  const file = s("file_path") || s("notebook_path") || s("path");
  if (t.name === "Bash" || t.name === "PowerShell") return s("description") || s("command");
  if (file) return shortPath(file);
  return s("description") || s("pattern") || s("query") || s("url") || s("prompt").slice(0, 120) || "";
}

/**
 * Transcript first, then everything that arrived live in arrival order: what you sent (shown right away,
 * id "local-…") and what the agent streamed back, so tool calls always appear below the message that
 * caused them. Live items drop out once the saved transcript contains them (same id, or same text).
 */
export function mergeMessages(transcript: ChatMessage[], live: ChatMessage[]): ChatMessage[] {
  const ids = new Set(transcript.map((m) => m.id));
  const userTexts = new Set(transcript.filter((m) => m.role === "user").flatMap((m) => m.blocks.flatMap((b) => (b.type === "text" ? [b.text.trim()] : []))));
  const extra = live.filter((m) => {
    if (ids.has(m.id)) return false;
    if (!m.id.startsWith("local-")) return true;
    const text = m.blocks.find((b) => b.type === "text") as { text: string } | undefined;
    return text ? !userTexts.has(text.text.trim()) : true;
  });
  return [...transcript, ...extra].filter((m) => !m.sidechain);
}

export function resultsById(messages: ChatMessage[]): Map<string, ToolResult> {
  const map = new Map<string, ToolResult>();
  for (const m of messages) for (const b of m.blocks) if (b.type === "tool_result") map.set(b.toolUseId, b);
  return map;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const times = (n: number) => (n === 1 ? "" : ` ${n} times`);

/** What a tool call does, as a verb phrase key; calls with the same key are counted together. */
function stepKind(t: ToolUse): string {
  if (t.name === "MultiEdit" || t.name === "NotebookEdit") return "Edit";
  if (t.name === "Glob") return "Grep";
  if (t.name === "Agent") return "Task";
  return t.name;
}

/**
 * A group of tool calls as one sentence, the way Claude Code's terminal folds them:
 * "Read 2 files, searched for 1 pattern, ran 3 shell commands". Phrases keep the order of first use.
 */
export function stepsSentence(tools: ToolUse[]): string {
  const groups = new Map<string, ToolUse[]>();
  for (const t of tools) groups.set(stepKind(t), [...(groups.get(stepKind(t)) ?? []), t]);
  const files = (ts: ToolUse[]) => new Set(ts.map((t) => String(t.input?.file_path ?? t.input?.notebook_path ?? t.id))).size;
  const phrases = [...groups].map(([kind, ts]) => {
    const n = ts.length;
    switch (kind) {
      case "Read":
        return `read ${plural(files(ts), "file")}`;
      case "Edit":
        return `edited ${plural(files(ts), "file")}`;
      case "Write":
        return `wrote ${plural(files(ts), "file")}`;
      case "Bash":
        return `ran ${plural(n, "shell command")}`;
      case "Grep":
        return `searched for ${plural(n, "pattern")}`;
      case "WebSearch":
        return `searched the web${times(n)}`;
      case "WebFetch":
        return `fetched ${plural(n, "page")}`;
      case "Task":
        return `ran ${plural(n, "agent")}`;
      case "TodoWrite":
        return "updated the todo list";
      case "Skill":
        return n === 1 && typeof ts[0]!.input?.skill === "string" ? `used the ${ts[0]!.input.skill as string} skill` : `used ${plural(n, "skill")}`;
      default: {
        const mcp = /^mcp__.+?__(.+)$/.exec(kind);
        return `called ${mcp ? mcp[1] : kind}${times(n)}`;
      }
    }
  });
  const text = phrases.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Consecutive tool calls (and thinking) between two pieces of text become one collapsible "N steps" row,
// so the conversation reads as messages, not a log.
export type Item =
  | { kind: "msg"; m: ChatMessage }
  | { kind: "text"; key: string; text: string }
  | { kind: "steps"; key: string; tools: ToolUse[]; thinking: string[] }
  /** Questions the agent asked you (Claude's AskUserQuestion), shown on their own with your answers. */
  | { kind: "ask"; key: string; tool: ToolUse };

/** Tool calls that ask you something: kept out of "N steps" so the question and your answer stay visible. */
export const ASK_TOOLS = new Set(["AskUserQuestion"]);

export interface AnsweredQuestion {
  header?: string;
  question: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
  /** Labels you picked (from the options). */
  chosen: string[];
  /** What you typed instead (an answer that isn't one of the options). */
  other?: string;
}

/**
 * The questions of an AskUserQuestion call and your answers. Answers come from the call's input when Agenters
 * sent them there, else from Claude's result text: `… "<question>"="<answer>", "<question>"="<answer>". …`
 * (multi-select answers are joined with ", "). Questions can contain quotes, so each is found by its full text.
 */
export function answeredQuestions(t: ToolUse, result?: ToolResult): AnsweredQuestion[] {
  const raw = Array.isArray(t.input?.questions) ? (t.input.questions as Record<string, unknown>[]) : [];
  const qs = raw.filter((q) => typeof q.question === "string");
  const given = (t.input?.answers ?? {}) as Record<string, unknown>;
  const text = result && !result.isError ? result.content : "";
  // Where each `"<question>"="` marker starts and ends in the result text (-1: not there).
  const marks = qs.map((q) => {
    const m = `"${q.question as string}"="`;
    const at = text.indexOf(m);
    return { at, from: at < 0 ? -1 : at + m.length };
  });
  return qs.map((q, n) => {
    const question = q.question as string;
    const options = (Array.isArray(q.options) ? q.options : [])
      .filter((o): o is { label: string; description?: string } => typeof o?.label === "string")
      .map((o) => ({ label: o.label, description: typeof o.description === "string" ? o.description : undefined }));
    let answer = typeof given[question] === "string" ? (given[question] as string) : undefined;
    const { from } = marks[n];
    if (answer === undefined && from >= 0) {
      // Up to the next question's marker, or the end; then drop the closing quote and Claude's sign-off.
      const next = Math.min(...marks.map((m) => m.at).filter((a) => a > from), text.length);
      answer = text
        .slice(from, next)
        .replace(/\s*You can now continue[\s\S]*$/, "")
        .replace(/"[.,]?\s*$/, "");
    }
    const multiSelect = q.multiSelect === true;
    const labels = new Set(options.map((o) => o.label));
    const parts = answer === undefined ? [] : labels.has(answer) || !multiSelect ? [answer] : answer.split(", ");
    const chosen = parts.filter((p) => labels.has(p));
    const rest = parts.filter((p) => !labels.has(p)).join(", ").trim();
    return { header: typeof q.header === "string" ? q.header : undefined, question, options, multiSelect, chosen, other: rest || undefined };
  });
}

export function toItems(messages: ChatMessage[]): Item[] {
  const out: Item[] = [];
  let group: Extract<Item, { kind: "steps" }> | null = null;
  const flush = () => {
    if (group) out.push(group);
    group = null;
  };
  for (const m of messages) {
    if (m.role === "user") {
      // Tool results belong to their tool call and don't interrupt a group.
      if (!m.blocks.some((b) => b.type === "text" || b.type === "image")) continue;
      flush();
      out.push({ kind: "msg", m });
      continue;
    }
    m.blocks.forEach((b, i) => {
      if (b.type === "text") {
        if (!b.text.trim()) return;
        flush();
        out.push({ kind: "text", key: `${m.id}:${i}`, text: b.text });
      } else if (b.type === "tool_use" && ASK_TOOLS.has(b.name)) {
        flush();
        out.push({ kind: "ask", key: `${m.id}:${i}`, tool: b });
      } else if (b.type === "tool_use" || b.type === "thinking") {
        group ??= { kind: "steps", key: `${m.id}:${i}`, tools: [], thinking: [] };
        if (b.type === "tool_use") group.tools.push(b);
        else if (b.text.trim()) group.thinking.push(b.text);
      }
    });
  }
  flush();
  return out;
}

// Messages the agent's CLI writes for things typed in the terminal: `!` shell commands and `/` commands.
export type Special =
  | { kind: "shell"; command?: string; stdout?: string; stderr?: string }
  | { kind: "command"; name: string; args?: string; output?: string }
  /** Written by the agent's harness, not typed by the user: a background task's status, a compaction summary. */
  | { kind: "notice"; label: string; summary?: string; detail?: string };

const COMPACT_SUMMARY = "This session is being continued from a previous conversation";

const tag = (text: string, name: string) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];
// eslint-disable-next-line no-control-regex
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m|\[[0-9;]*m(?=\S|$)/g, "");

export function parseSpecial(text: string): Special | "hide" | null {
  const t = text.trim();
  const interrupted = /^\[Request interrupted by user( for tool use)?\]$/.exec(t);
  if (interrupted) return { kind: "notice", label: "You interrupted", summary: interrupted[1] ? "while a tool was running" : undefined };
  if (t.startsWith(COMPACT_SUMMARY)) return { kind: "notice", label: "Conversation compacted", summary: "Earlier messages were summarized to free up context.", detail: t };
  if (!t.startsWith("<")) return null;
  if (t.startsWith("<task-notification>")) {
    const status = tag(t, "status")?.trim();
    return { kind: "notice", label: `Background task${status ? ` ${status}` : ""}`, summary: tag(t, "summary")?.trim(), detail: [tag(t, "note"), tag(t, "result")].filter(Boolean).join("\n\n").trim() || undefined };
  }
  if (/^<local-command-caveat>[\s\S]*<\/local-command-caveat>$/.test(t)) return "hide";
  const command = tag(t, "bash-input");
  const stdout = tag(t, "bash-stdout");
  const stderr = tag(t, "bash-stderr");
  if (command !== undefined || stdout !== undefined || stderr !== undefined) return { kind: "shell", command, stdout: stdout && stripAnsi(stdout), stderr: stderr && stripAnsi(stderr) };
  const name = tag(t, "command-name");
  if (name !== undefined) return { kind: "command", name: name.trim(), args: tag(t, "command-args")?.trim() || undefined };
  const out = tag(t, "local-command-stdout") ?? tag(t, "local-command-stderr");
  if (out !== undefined) return { kind: "command", name: "", output: stripAnsi(out).trim() };
  return null;
}
