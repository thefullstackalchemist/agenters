import fs from "node:fs";
import path from "node:path";
import type { AgentAdapter, AgenterEvent, HooksCapability, InstallOptions, InstallResult } from "@agenters/core";
import { PERMISSION_HOOK_TIMEOUT_SEC, agentersPaths, platform } from "@agenters/core";
import { claudeConfigDir } from "./paths.js";
import { CLAUDE_HOOK_EVENTS } from "./events.js";
import { addAgentersHooks, hasAgentersHooks, removeAgentersHooks } from "./settings.js";
import { AGENT_ID, normalizeClaudeEvent } from "./normalize.js";
import { collectClaudeAccess } from "./access.js";
import { listHistorySessions, readClaudeImage, readClaudeTranscript } from "./history.js";
import { listLiveClaude, stopLiveClaude } from "./live.js";
import { CLAUDE_MODES, claudeAsk, claudeChat } from "./chat.js";
import { claudeContext } from "./context.js";
import { claudeUsage } from "./usage.js";
import { CLAUDE_BRAND } from "./brand.js";
import { CLAUDE_COMMANDS } from "./commands.js";

import { claudeMcp } from "./mcp.js";
export * from "./events.js";
export * from "./settings.js";
export * from "./normalize.js";
export * from "./access.js";
export * from "./history.js";
export * from "./live.js";
export * from "./chat.js";
export * from "./context.js";
export * from "./usage.js";
export * from "./paths.js";
export * from "./mcp.js";
export * from "./brand.js";
export * from "./commands.js";

function readSettings(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8");
  if (!text.trim()) return {};
  const parsed = JSON.parse(text); // throws on invalid JSON: never overwrite a file we can't parse
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed as Record<string, unknown>;
}

function backup(file: string): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  const dir = agentersPaths().backupsDir;
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `claude-settings.${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.copyFileSync(file, dest);
  return dest;
}

function writeSettings(file: string, settings: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.agenters-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

const settingsPath = (configDir = claudeConfigDir()) => path.join(configDir, "settings.json");

export const claudeHooks: HooksCapability & { settingsPath: typeof settingsPath } = {
  settingsPath,
  location: (configDir) => settingsPath(configDir),
  installHooks(opts: InstallOptions): InstallResult {
    const file = settingsPath(opts.configDir);
    const current = readSettings(file);
    const command = platform.buildHookCommand(opts.nodeCommand ?? "node", opts.hookScriptPath, AGENT_ID, undefined, opts.nodeEnv);
    const next = addAgentersHooks(current, { events: CLAUDE_HOOK_EVENTS, command, permissionTimeoutSec: PERMISSION_HOOK_TIMEOUT_SEC });
    const changed = JSON.stringify(current) !== JSON.stringify(next);
    let backupPath: string | undefined;
    if (changed) {
      backupPath = backup(file);
      writeSettings(file, next);
    }
    return { settingsPath: file, backupPath, changed, events: [...CLAUDE_HOOK_EVENTS] };
  },
  uninstall(opts = {}) {
    const file = settingsPath(opts.configDir);
    const current = readSettings(file);
    if (!hasAgentersHooks(current)) return { settingsPath: file, changed: false, events: [] };
    const backupPath = backup(file);
    writeSettings(file, removeAgentersHooks(current));
    return { settingsPath: file, backupPath, changed: true, events: [...CLAUDE_HOOK_EVENTS] };
  },
  isInstalled(configDir?: string) {
    try {
      return hasAgentersHooks(readSettings(settingsPath(configDir)));
    } catch {
      return false;
    }
  },
  normalize: normalizeClaudeEvent,
  approvalOutput(event, decision, message, reply) {
    if (event.type !== "permission.request") return undefined;
    const input = toolInput(event);
    // Answers to AskUserQuestion go back in the tool's input, as in a driven chat.
    const answered = reply?.answers && input ? { updatedInput: { ...input, answers: Object.fromEntries(Object.entries(reply.answers).map(([q, a]) => [q, a.join(", ")])) } } : {};
    return {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: decision === "allow" ? { behavior: "allow", ...answered } : { behavior: "deny", message: message ?? "Denied from Agenters" },
      },
    };
  },
  askFor(event) {
    const input = event.type === "permission.request" ? toolInput(event) : undefined;
    return input && event.tool ? claudeAsk(event.tool, input) : undefined;
  },
};

function toolInput(event: AgenterEvent): Record<string, unknown> | undefined {
  const i = (event.payload as Record<string, unknown> | undefined)?.tool_input;
  return i && typeof i === "object" ? (i as Record<string, unknown>) : undefined;
}

/** The Claude Code plug-in. */
export const claudeCodeAdapter: AgentAdapter = {
  id: AGENT_ID,
  displayName: "Claude Code",
  brand: CLAUDE_BRAND,
  hooks: claudeHooks,
  access: { collect: (ctx) => collectClaudeAccess(ctx) },
  history: { listSessions: () => listHistorySessions(), readTranscript: (id) => readClaudeTranscript(id), readImage: (id, ref) => readClaudeImage(id, ref) },
  live: { listLive: () => listLiveClaude(), stop: (pid, t) => stopLiveClaude(pid, t) },
  chat: { ...claudeChat, commands: CLAUDE_COMMANDS, modes: CLAUDE_MODES },
  context: claudeContext,
  usage: claudeUsage,
  mcp: claudeMcp,
};

export default claudeCodeAdapter;
