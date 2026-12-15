/**
 * Claude Code's MCP servers. Listed by reading its config (as it does): user scope in ~/.claude.json,
 * local scope under that file's projects[folder], project scope in the folder's .mcp.json. `claude mcp list`
 * isn't used because it starts every server to check it. Changed through `claude mcp add-json` / `remove`, so
 * Claude Code writes its own files. Env and header values are never read out.
 */
import fs from "node:fs";
import path from "node:path";
import type { McpCapability, McpServer, McpServerSpec } from "@agenters/core";
import { homeDir, platform } from "@agenters/core";
import { findClaude } from "./chat.js";

type Json = Record<string, unknown>;

/** ~/.claude.json, or inside CLAUDE_CONFIG_DIR when that's set (where Claude Code keeps it then). */
export function claudeJsonPath(): string {
  return process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(homeDir(), ".claude.json");
}

const readJson = (file: string): Json | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Json;
  } catch {
    return undefined;
  }
};

/** One entry of an mcpServers object, without its secret values. */
export function mcpServerFrom(name: string, cfg: Json, scope: string, disabled: Set<string>): McpServer {
  const type = String(cfg.type ?? (cfg.url ? "http" : "stdio"));
  return {
    name,
    scope,
    transport: type === "sse" ? "sse" : type === "stdio" ? "stdio" : "http",
    command: typeof cfg.command === "string" ? cfg.command : undefined,
    args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
    url: typeof cfg.url === "string" ? cfg.url : undefined,
    envKeys: cfg.env && typeof cfg.env === "object" ? Object.keys(cfg.env) : [],
    headerKeys: cfg.headers && typeof cfg.headers === "object" ? Object.keys(cfg.headers) : [],
    enabled: !disabled.has(name),
  };
}

const entries = (servers: unknown) => (servers && typeof servers === "object" ? Object.entries(servers as Record<string, Json>) : []);

export function listClaudeMcp(project?: string, claudeJson = claudeJsonPath()): McpServer[] {
  const cfg = readJson(claudeJson) ?? {};
  const proj = project ? ((cfg.projects as Record<string, Json> | undefined)?.[project] ?? {}) : undefined;
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const disabled = new Set(strs(proj?.disabledMcpServers));
  // A project's .mcp.json servers are turned off in their own lists (or allowed one by one when that list is set).
  const jsonOff = new Set([...disabled, ...strs(proj?.disabledMcpjsonServers)]);
  const jsonOn = proj && Array.isArray(proj.enabledMcpjsonServers) && proj.enabledMcpjsonServers.length && proj.enableAllProjectMcpServers !== true ? new Set(strs(proj.enabledMcpjsonServers)) : undefined;
  const out = entries(cfg.mcpServers).map(([n, c]) => mcpServerFrom(n, c, "user", disabled));
  if (project) {
    out.push(...entries(proj?.mcpServers).map(([n, c]) => mcpServerFrom(n, c, "local", disabled)));
    out.push(
      ...entries(readJson(path.join(project, ".mcp.json"))?.mcpServers).map(([n, c]) => {
        const s = mcpServerFrom(n, c, "project", jsonOff);
        return jsonOn && !jsonOn.has(n) ? { ...s, enabled: false } : s;
      }),
    );
  }
  return out;
}

/**
 * One line of `claude mcp list` for a claude.ai connector ("claude.ai SHADO: https://host/… - ✔ Connected"):
 * its name, host (not the full URL, which can carry a token) and status.
 */
export function claudeAiConnector(line: string): McpServer | undefined {
  const m = /^claude\.ai (.+?): (\S+) - [^\p{L}]*(.+)$/u.exec(line.trim());
  if (!m) return undefined;
  let host = m[2]!;
  try {
    host = new URL(m[2]!).host;
  } catch {
    /* not a URL: keep as is */
  }
  const status = m[3]!.trim();
  return { name: m[1]!, scope: "claude.ai", transport: "http", url: host, envKeys: [], headerKeys: [], enabled: /connected/i.test(status) && !/fail|not/i.test(status), readOnly: true, status };
}

const CONNECTORS_TTL_MS = 5 * 60_000;
let connectors: { at: number; list: Promise<McpServer[]> } | undefined;

/**
 * Connectors from the user's claude.ai account, which Claude Code fetches when signed in: only `claude mcp list`
 * shows them, and it connects to every server to check it, so the answer is kept for a few minutes.
 */
export function claudeAiConnectors(): Promise<McpServer[]> {
  if (connectors && Date.now() - connectors.at < CONNECTORS_TTL_MS) return connectors.list;
  const list = Promise.resolve()
    .then(() => claude(["mcp", "list"]))
    .then((out) => out.split("\n").flatMap((l) => claudeAiConnector(l) ?? []))
    .catch(() => ((connectors = undefined), []));
  connectors = { at: Date.now(), list };
  return list;
}

/** The JSON `claude mcp add-json` takes for a server. */
export function claudeServerJson(spec: McpServerSpec): Json {
  if (spec.transport === "stdio") return { type: "stdio", command: spec.command, args: spec.args ?? [], env: spec.env ?? {} };
  return { type: spec.transport, url: spec.url, ...(spec.headers && Object.keys(spec.headers).length ? { headers: spec.headers } : {}) };
}

const claude = (args: string[], project?: string) => {
  const bin = findClaude();
  if (!bin) throw new Error("Claude Code (`claude`) was not found.");
  return platform.runFile(bin, args, { cwd: project ?? homeDir() });
};

export const claudeMcp: McpCapability = {
  scopes: [
    { id: "user", label: "All projects", description: "Yours, in every project (~/.claude.json)", perProject: false },
    { id: "local", label: "This project, just you", description: "Only you, only in this folder", perProject: true },
    { id: "project", label: "This project, shared", description: "In the folder's .mcp.json, for everyone who works on it", perProject: true },
    { id: "claude.ai", label: "claude.ai account", description: "Connectors from your claude.ai account (Settings → Connectors there)", perProject: false, readOnly: true },
  ],
  transports: ["stdio", "http", "sse"],
  headers: true,
  // Local servers always; account connectors when the (slow) check answers in time, else on the next visit.
  list: async (project) => [...listClaudeMcp(project), ...(await Promise.race([claudeAiConnectors(), new Promise<McpServer[]>((ok) => setTimeout(() => ok([]), 10_000))]))],
  add: async (spec, scope, project) => void (await claude(["mcp", "add-json", "-s", scope, spec.name, JSON.stringify(claudeServerJson(spec))], project)),
  remove: async (name, scope, project) => void (await claude(["mcp", "remove", "-s", scope, name], project)),
};
