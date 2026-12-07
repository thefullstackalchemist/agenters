/**
 * Codex reads hooks from $CODEX_HOME/hooks.json (default ~/.codex/hooks.json), in Claude Code's format:
 * { hooks: { <Event>: [ { matcher?, hooks: [ { type: "command", command, timeout?, async? } ] } ] } }.
 * So Claude's add/remove helpers manage Agenters' entries here too; everything else in the file is kept.
 * Codex runs a new or changed hook only after you trust it in Codex's /hooks.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HooksCapability, InstallOptions, InstallResult } from "@agenters/core";
import { PERMISSION_HOOK_TIMEOUT_SEC, agentersPaths, platform } from "@agenters/core";
import { addAgentersHooks, claudeHooks, hasAgentersHooks, removeAgentersHooks } from "@agenters/adapter-claude-code";
import { AGENT_ID, normalizeCodexEvent } from "./normalize.js";

/** The events Agenters listens to (Codex hooks docs, read 2026-12-05). */
export const CODEX_HOOK_EVENTS = ["SessionStart", "SessionEnd", "UserPromptSubmit", "PostToolUse", "PermissionRequest", "SubagentStart", "SubagentStop", "Stop", "Interrupt", "PostCompact"] as const;

export const codexHome = () => process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
const hooksPath = (configDir = codexHome()) => path.join(configDir, "hooks.json");

function read(file: string): Record<string, unknown> {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${file} isn't valid JSON; not changing it.`);
  }
}

function write(file: string, json: Record<string, unknown>): string | undefined {
  let backupPath: string | undefined;
  if (fs.existsSync(file)) {
    const dir = agentersPaths().backupsDir;
    fs.mkdirSync(dir, { recursive: true });
    backupPath = path.join(dir, `codex-hooks.${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.copyFileSync(file, backupPath);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.agenters-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return backupPath;
}

export const codexHooks: HooksCapability = {
  location: (configDir) => hooksPath(configDir),
  present: () => fs.existsSync(codexHome()),
  installHooks(opts: InstallOptions): InstallResult {
    const file = hooksPath(opts.configDir);
    const current = read(file);
    const command = platform.buildHookCommand(opts.nodeCommand ?? "node", opts.hookScriptPath, AGENT_ID, undefined, opts.nodeEnv);
    const next = addAgentersHooks(current, { events: CODEX_HOOK_EVENTS, command, permissionTimeoutSec: PERMISSION_HOOK_TIMEOUT_SEC });
    const changed = JSON.stringify(current) !== JSON.stringify(next);
    const backupPath = changed ? write(file, next) : undefined;
    return { settingsPath: file, backupPath, changed, events: [...CODEX_HOOK_EVENTS] };
  },
  uninstall(opts = {}) {
    const file = hooksPath(opts.configDir);
    const current = read(file);
    if (!hasAgentersHooks(current)) return { settingsPath: file, changed: false, events: [] };
    const backupPath = write(file, removeAgentersHooks(current));
    return { settingsPath: file, backupPath, changed: true, events: [...CODEX_HOOK_EVENTS] };
  },
  isInstalled(configDir) {
    try {
      return hasAgentersHooks(read(hooksPath(configDir)));
    } catch {
      return false;
    }
  },
  normalize: normalizeCodexEvent,
  // Codex answers PermissionRequest hooks exactly like Claude Code: hookSpecificOutput.decision.behavior.
  approvalOutput: (event, decision, message, reply) => claudeHooks.approvalOutput!(event, decision, message, reply),
};
