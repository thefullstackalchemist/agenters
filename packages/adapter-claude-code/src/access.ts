/**
 * Read Claude Code config files to list what a session can reach: directories, permission rules,
 * MCP servers and env var NAMES. Values of env vars, MCP env and MCP headers are never read out.
 * Locations from https://code.claude.com/docs/en/settings and /docs/en/mcp.
 */
import fs from "node:fs";
import path from "node:path";
import type { AccessEntry, CollectAccessContext } from "@agenters/core";
import { toStoredPath } from "@agenters/core";
import { claudeManagedSettingsPath, homeDir } from "@agenters/core";
import { claudeJsonPath } from "./mcp.js";

export interface AccessSources {
  userSettings: string;
  managedSettings: string;
  /** ~/.claude.json: user- and local-scope MCP servers. */
  claudeJson: string;
}

export function defaultAccessSources(): AccessSources {
  const claudeDir = process.env.CLAUDE_CONFIG_DIR ?? path.join(homeDir(), ".claude");
  return {
    userSettings: path.join(claudeDir, "settings.json"),
    managedSettings: claudeManagedSettingsPath(),
    claudeJson: claudeJsonPath(),
  };
}

type Json = Record<string, unknown>;

function readJson(file: string): Json | undefined {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
  } catch {
    return undefined;
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function fromSettings(settings: Json | undefined, source: string, baseDir: string, out: AccessEntry[]): void {
  if (!settings) return;
  const perms = (settings.permissions ?? {}) as Json;
  for (const kind of ["allow", "ask", "deny"] as const) {
    for (const rule of strings(perms[kind])) out.push({ kind: "permission_rule", value: `${kind} ${rule}`, source });
  }
  if (typeof perms.defaultMode === "string") out.push({ kind: "permission_rule", value: `defaultMode ${perms.defaultMode}`, source });
  for (const d of strings(perms.additionalDirectories)) {
    out.push({ kind: "dir", value: toStoredPath(path.resolve(baseDir, d)), source, detail: "additionalDirectories" });
  }
  if (settings.env && typeof settings.env === "object") {
    for (const name of Object.keys(settings.env as Json)) out.push({ kind: "env", value: name, source });
  }
}

function describeServer(cfg: Json): string {
  const type = typeof cfg.type === "string" ? cfg.type : typeof cfg.url === "string" ? "http" : "stdio";
  if (typeof cfg.url === "string") {
    try {
      return `${type}: ${new URL(cfg.url).origin}`; // origin only: paths and query strings can carry keys
    } catch {
      return type;
    }
  }
  if (typeof cfg.command === "string") return `${type}: ${path.basename(cfg.command)}`;
  return type;
}

function fromMcpServers(servers: unknown, source: string, out: AccessEntry[], disabled: Set<string>): void {
  if (!servers || typeof servers !== "object") return;
  for (const [name, raw] of Object.entries(servers as Json)) {
    const cfg = (raw ?? {}) as Json;
    out.push({ kind: "mcp", value: name, source, detail: `${describeServer(cfg)}${disabled.has(name) ? " · disabled" : ""}` });
    if (cfg.env && typeof cfg.env === "object") {
      for (const envName of Object.keys(cfg.env as Json)) out.push({ kind: "env", value: envName, source: `mcp:${name}` });
    }
  }
}

export function collectClaudeAccess(ctx: CollectAccessContext, sources: AccessSources = defaultAccessSources()): AccessEntry[] {
  const out: AccessEntry[] = [];
  const cwd = ctx.cwd;
  const projectDir = ctx.projectDir ?? cwd;
  out.push({ kind: "dir", value: toStoredPath(cwd), source: "cwd" });

  fromSettings(readJson(sources.managedSettings), "managed settings", projectDir, out);
  fromSettings(readJson(sources.userSettings), "user settings", homeDir(), out);
  fromSettings(readJson(path.join(projectDir, ".claude", "settings.json")), "project settings", projectDir, out);
  fromSettings(readJson(path.join(projectDir, ".claude", "settings.local.json")), "local settings", projectDir, out);

  const claudeJson = readJson(sources.claudeJson);
  const projects = (claudeJson?.projects ?? {}) as Json;
  // ~/.claude.json keys projects by absolute path; compare forward-slash normalized.
  const projectKey = Object.keys(projects).find((k) => toStoredPath(k) === toStoredPath(projectDir));
  const project = (projectKey ? projects[projectKey] : undefined) as Json | undefined;
  const disabled = new Set(strings(project?.disabledMcpServers));
  if (claudeJson) fromMcpServers(claudeJson.mcpServers, "user (~/.claude.json)", out, disabled);
  if (project) fromMcpServers(project.mcpServers, "local (~/.claude.json)", out, disabled);
  fromMcpServers(readJson(path.join(projectDir, ".mcp.json"))?.mcpServers, "project (.mcp.json)", out, disabled);

  return dedupe(out);
}

function dedupe(entries: AccessEntry[]): AccessEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const k = `${e.kind}\0${e.value}\0${e.source}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
