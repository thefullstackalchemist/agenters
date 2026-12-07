/**
 * Cursor's hook events (stdin JSON: hook_event_name, conversation_id or session_id, cwd, …) as Agenters events.
 * Pure: no IO.
 */
import type { AgenterEvent, EventType, SessionStatus } from "@agenters/core";
import { toStoredPath } from "@agenters/core";
import { normalizeClaudeEvent, summarizeTool } from "@agenters/adapter-claude-code";

export const AGENT_ID = "cursor";

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const oneLine = (s: string, max = 160) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export const sessionRowId = (externalSessionId: string) => `${AGENT_ID}:${externalSessionId}`;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Events come two ways, both through Claude Code's hooks (which Cursor runs): the Cursor app sends its own
 * event names (camelCase, e.g. beforeSubmitPrompt), and its CLI (Grok Build) sends Claude's (PascalCase).
 */
export function normalizeCursorEvent(raw: Record<string, unknown>, receivedAt?: string): AgenterEvent {
  const hook = str(raw.hook_event_name) ?? "unknown";
  if (/^[A-Z]/.test(hook)) return normalizeClaudeEvent(raw, receivedAt, AGENT_ID);
  const externalSessionId = str(raw.conversation_id) ?? str(raw.session_id) ?? "unknown";
  const root = Array.isArray(raw.workspace_roots) ? str(raw.workspace_roots[0]) : undefined;
  const cwdRaw = str(raw.cwd) ?? root;
  const input = obj(raw.tool_input);
  let type: EventType = "unknown";
  let summary = hook;
  let tool: string | undefined;
  let status: SessionStatus | undefined = "running";
  switch (hook) {
    case "sessionStart":
      type = "session.start";
      summary = "Session started";
      status = "idle";
      break;
    case "sessionEnd":
      type = "session.end";
      summary = "Session ended";
      status = "ended";
      break;
    case "beforeSubmitPrompt":
      type = "prompt";
      summary = oneLine(str(raw.prompt) ?? "Prompt");
      break;
    case "postToolUse":
    case "postToolUseFailure":
      tool = str(raw.tool_name) ?? "Tool";
      type = hook === "postToolUseFailure" ? "tool.failed" : /edit|write/i.test(tool) ? "file.edit" : "tool.call";
      summary = summarizeTool(tool, input);
      break;
    case "afterShellExecution":
      type = "tool.call";
      tool = "Shell";
      summary = `Shell: ${oneLine(str(raw.command) ?? "")}`;
      break;
    case "afterFileEdit":
      type = "file.edit";
      tool = "Edit";
      summary = `Edit ${str(raw.file_path) ? toStoredPath(raw.file_path as string) : ""}`.trim();
      break;
    case "afterAgentThought":
      type = "notification";
      summary = "Thinking";
      break;
    case "afterAgentResponse":
      type = "notification";
      summary = oneLine(str(raw.text) ?? "Replied");
      break;
    case "stop":
      type = "stop";
      summary = str(raw.status) && raw.status !== "completed" ? `Stopped (${raw.status})` : "Turn finished";
      status = "idle";
      break;
    default:
      // preToolUse and the rest: still a sign it's working.
      summary = tool ?? hook;
  }
  return {
    agent: AGENT_ID,
    sessionId: sessionRowId(externalSessionId),
    externalSessionId,
    ts: receivedAt ?? new Date().toISOString(),
    type,
    tool,
    summary,
    cwd: cwdRaw ? toStoredPath(cwdRaw) : undefined,
    session: { kind: "session", status, transcriptPath: str(raw.transcript_path) },
    payload: raw,
  };
}
