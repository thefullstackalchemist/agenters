import type { AgenterEvent, AccessEntry, EventType, SessionHint, SessionStatus } from "@agenters/core";
import { toStoredPath } from "@agenters/core";
import { FILE_EDIT_TOOLS } from "./events.js";

/**
 * Claude Code's own records written as "user" messages: a slash command (`<command-name>/clear…`) or its
 * output, `!` bash mode (`<bash-input>`), background-task notices. Not something the user said, so never a
 * chat's title. `/clear` starts a new transcript with only such a record in it.
 */
export function isCommandRecord(text: string): boolean {
  return KNOWN_RECORD.test(text) || WRAPPED_RECORD.test(text);
}

/** Tags Claude Code writes as a "user" message: slash commands, `!` bash mode, background-task notices. */
const KNOWN_RECORD = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr|task-notification|user-memory-input)>/;
/** Any message that is one dashed tag from start to end (how Claude Code marks its own records). */
const WRAPPED_RECORD = /^\s*<([a-z]+(?:-[a-z]+)+)>[\s\S]*<\/\1>\s*$/;

/** A typed slash command (`/clear`, `/model opus`) or its record: a poor name for a chat. */
export const isCommandText = (text: string): boolean => /^\s*\/[A-Za-z][\w:.-]*(?:\s|$)/.test(text) || isCommandRecord(text);

export const AGENT_ID = "claude-code";

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function sessionRowId(externalSessionId: string, agent: string = AGENT_ID): string {
  return `${agent}:${externalSessionId}`;
}
export function subagentRowId(externalSessionId: string, agentId: string, agent: string = AGENT_ID): string {
  return `${sessionRowId(externalSessionId, agent)}/agent:${agentId}`;
}

function oneLine(s: string, max = 160): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Human summary of a tool call, e.g. "Bash: npm test" or "Edit src/app.ts". */
export function summarizeTool(tool: string, input: Record<string, unknown>): string {
  const filePath = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  switch (tool) {
    case "Bash":
    case "PowerShell":
      return `${tool}: ${oneLine(str(input.command) ?? "")}`;
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return `${tool} ${filePath ? toStoredPath(filePath) : ""}`.trim();
    case "Glob":
    case "Grep":
      return `${tool} ${oneLine(str(input.pattern) ?? "")}${filePath ? ` in ${toStoredPath(filePath)}` : ""}`;
    case "WebFetch":
      return `WebFetch ${str(input.url) ?? ""}`.trim();
    case "WebSearch":
      return `WebSearch ${oneLine(str(input.query) ?? "")}`.trim();
    case "Task":
    case "Agent":
      return `${tool}: ${oneLine(str(input.description) ?? str(input.subagent_type) ?? "")}`;
    default: {
      if (filePath) return `${tool} ${toStoredPath(filePath)}`;
      const firstString = Object.values(input).find((v): v is string => typeof v === "string");
      return firstString ? `${tool}: ${oneLine(firstString, 120)}` : tool;
    }
  }
}

/**
 * Normalize one Claude Code hook payload (the JSON Claude Code writes to the hook's stdin).
 * Pure function: no IO. Unknown events become type "unknown" instead of throwing.
 */
/** `agent`: the agent that ran the hook. Other agents send Claude's format too (Grok runs Claude's hooks). */
export function normalizeClaudeEvent(raw: Record<string, unknown>, receivedAt?: string, agent: string = AGENT_ID): AgenterEvent {
  const hookEvent = str(raw.hook_event_name) ?? "Unknown";
  const externalSessionId = str(raw.session_id) ?? "unknown";
  const parentRow = sessionRowId(externalSessionId, agent);
  // Events fired inside a subagent carry agent_id / agent_type (hooks docs, common input fields).
  const agentId = str(raw.agent_id);
  const agentType = str(raw.agent_type);
  const insideSubagent = !!agentId && hookEvent !== "SubagentStart" && hookEvent !== "SubagentStop";
  const ts = receivedAt ?? new Date().toISOString();
  const cwd = str(raw.cwd) ? toStoredPath(raw.cwd as string) : undefined;
  const tool = str(raw.tool_name);
  const toolInput = obj(raw.tool_input);

  let type: EventType = "unknown";
  let summary = hookEvent;
  let status: SessionStatus | undefined;
  const session: SessionHint = {
    kind: insideSubagent ? "subagent" : "session",
    transcriptPath: insideSubagent ? undefined : str(raw.transcript_path),
    scratchpadDir: insideSubagent || !str(raw.scratchpad_dir) ? undefined : toStoredPath(raw.scratchpad_dir as string),
  };
  let child: AgenterEvent["child"];
  let approvable = false;
  const access: AccessEntry[] = [];

  switch (hookEvent) {
    case "SessionStart": {
      const source = str(raw.source) ?? "startup";
      type = "session.start";
      summary = `Session started (${source})${str(raw.model) ? ` · ${raw.model}` : ""}`;
      status = "idle";
      session.name = str(raw.session_title);
      if (source === "clear" || source === "fork") session.lineage = source;
      if (cwd) access.push({ kind: "dir", value: cwd, source: "cwd" });
      break;
    }
    case "SessionEnd":
      type = "session.end";
      summary = `Session ended (${str(raw.reason) ?? "other"})`;
      status = "ended";
      break;
    case "UserPromptSubmit": {
      const prompt = str(raw.prompt) ?? "";
      type = "prompt";
      summary = oneLine(prompt) || "(empty prompt)";
      status = "running";
      session.name = str(raw.session_title) ?? (prompt && !isCommandText(prompt) ? oneLine(prompt, 80) : undefined);
      break;
    }
    case "PostToolUse":
      type = tool && FILE_EDIT_TOOLS.has(tool) ? "file.edit" : "tool.call";
      summary = summarizeTool(tool ?? "tool", toolInput);
      status = "running";
      break;
    case "PostToolUseFailure":
      type = "tool.failed";
      summary = `${summarizeTool(tool ?? "tool", toolInput)} — failed${raw.is_interrupt === true ? " (interrupted)" : ""}`;
      status = "running";
      break;
    case "PermissionRequest": {
      type = "permission.request";
      summary = `Permission requested: ${summarizeTool(tool ?? "tool", toolInput)}`;
      status = "waiting";
      approvable = true;
      for (const s of Array.isArray(raw.permission_suggestions) ? raw.permission_suggestions : []) {
        const sug = obj(s);
        if (sug.type === "addDirectories" && Array.isArray(sug.directories)) {
          for (const d of sug.directories) if (typeof d === "string") access.push({ kind: "dir", value: toStoredPath(d), source: "permission suggestion", detail: "suggested, not granted" });
        }
      }
      break;
    }
    case "PermissionDenied":
      type = "permission.denied";
      summary = `Permission denied: ${summarizeTool(tool ?? "tool", toolInput)}${str(raw.reason) ? ` (${oneLine(raw.reason as string, 80)})` : ""}`;
      status = "running";
      break;
    case "Notification": {
      const nt = str(raw.notification_type) ?? "notification";
      type = "notification";
      summary = `${str(raw.title) ? `${raw.title}: ` : ""}${oneLine(str(raw.message) ?? nt)}`;
      if (nt === "permission_prompt" || nt === "elicitation_dialog" || nt === "agent_needs_input") status = "waiting";
      else if (nt === "idle_prompt") status = "idle";
      break;
    }
    case "SubagentStart":
      type = "subagent.start";
      summary = `Subagent started: ${agentType ?? "agent"}`;
      status = "running";
      if (agentId) child = { sessionId: subagentRowId(externalSessionId, agentId, agent), name: agentType ?? "subagent", agentType, status: "running" };
      break;
    case "SubagentStop":
      type = "subagent.stop";
      summary = `Subagent finished: ${agentType ?? "agent"}`;
      if (agentId)
        child = {
          sessionId: subagentRowId(externalSessionId, agentId, agent),
          name: agentType ?? "subagent",
          agentType,
          status: "ended",
          transcriptPath: str(raw.agent_transcript_path),
        };
      break;
    case "Stop":
      type = "stop";
      summary = "Turn finished";
      status = "idle";
      break;
    case "PostCompact":
      type = "compact";
      summary = `Context compacted (${str(raw.trigger) ?? "auto"})`;
      break;
    case "InstructionsLoaded": {
      // Documented fields: file_path, memory_type (User/Project/Local/Managed), load_reason.
      const file = str(raw.file_path) ? toStoredPath(raw.file_path as string) : "?";
      type = "memory.loaded";
      summary = `Loaded ${str(raw.memory_type) ?? ""} memory ${file}${str(raw.load_reason) ? ` (${raw.load_reason})` : ""}`.replace(/\s+/g, " ");
      break;
    }
    default:
      type = "unknown";
      summary = hookEvent;
  }

  // MCP tool calls reveal which MCP servers the session actually used.
  if (tool?.startsWith("mcp__")) {
    const server = str(obj(raw.mcp_server).name) ?? tool.split("__")[1];
    if (server) access.push({ kind: "mcp", value: server, source: "used in session" });
  }

  if (insideSubagent) {
    session.agentType = agentType;
    session.name = agentType ?? "subagent";
    if (status === "idle" || status === "waiting") status = status === "waiting" ? "waiting" : "running";
  }
  session.status = status;

  return {
    agent,
    sessionId: insideSubagent ? subagentRowId(externalSessionId, agentId!, agent) : parentRow,
    parentSessionId: insideSubagent ? parentRow : undefined,
    externalSessionId,
    ts,
    type,
    tool,
    summary,
    cwd,
    session,
    child,
    access: access.length ? access : undefined,
    approvable: approvable || undefined,
    payload: raw,
  };
}
