/**
 * Codex's hooks follow Claude Code's format: the same event names (SessionStart, UserPromptSubmit, PreToolUse,
 * PermissionRequest, PostToolUse, Stop, …) and the same snake_case fields (session_id, cwd, tool_name,
 * tool_input, tool_response). So Claude's normalizer does the work, after two Codex-specific touches:
 * file edits arrive as `apply_patch` with the patch text, and an interrupted turn has its own event.
 */
import type { AgenterEvent } from "@agenters/core";
import { normalizeClaudeEvent } from "@agenters/adapter-claude-code";

export const AGENT_ID = "codex";

/** The files an apply_patch touches, from its "*** Add File: …" / "*** Update File: …" / "*** Delete File: …" lines. */
export function patchFiles(patch: string): string[] {
  return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1]!.trim());
}

export function normalizeCodexEvent(raw: Record<string, unknown>, receivedAt?: string): AgenterEvent {
  let ev = raw;
  if (raw.tool_name === "apply_patch") {
    const input = (raw.tool_input ?? {}) as Record<string, unknown>;
    const files = typeof input.command === "string" ? patchFiles(input.command) : [];
    // Shown as an edit of its (first) file, like Claude's Edit; the patch stays in the input.
    ev = { ...raw, tool_name: "Edit", tool_input: { ...input, file_path: files[0], files } };
  }
  // A turn you interrupted has ended, like Stop.
  if (raw.hook_event_name === "Interrupt") ev = { ...ev, hook_event_name: "Stop" };
  return normalizeClaudeEvent(ev, receivedAt, AGENT_ID);
}
