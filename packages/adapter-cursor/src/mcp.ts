/**
 * Cursor's MCP servers, through the grok CLI it runs on: `grok mcp list --json` (user and project config),
 * `add`, `remove`, `enable`, `disable`. Run in the project folder for its project config. Env and header values
 * are never read out.
 */
import type { McpCapability, McpServer, McpServerSpec } from "@agenters/core";
import { homeDir, platform } from "@agenters/core";
import { findGrok } from "./chat.js";

type Json = Record<string, unknown>;

const grok = (args: string[], project?: string) => {
  const bin = findGrok();
  if (!bin) throw new Error("Cursor's CLI (`grok`) was not found.");
  return platform.runFile(bin, args, { cwd: project ?? homeDir() });
};

/** One entry of `grok mcp list --json`, without secret values. */
export function grokMcpServer(s: Json): McpServer | undefined {
  if (typeof s.name !== "string") return undefined;
  const url = typeof s.url === "string" ? s.url : undefined;
  return {
    name: s.name,
    scope: s.scope === "project" ? "project" : "user",
    transport: s.transport === "sse" ? "sse" : url ? "http" : "stdio",
    command: typeof s.command === "string" ? s.command : undefined,
    args: Array.isArray(s.args) ? s.args.map(String) : undefined,
    url,
    envKeys: s.env && typeof s.env === "object" ? Object.keys(s.env) : [],
    headerKeys: s.headers && typeof s.headers === "object" ? Object.keys(s.headers) : [],
    enabled: s.enabled !== false,
  };
}

/** `grok mcp add` arguments: options first, then the name and command or URL, then the server's own args. */
export function grokAddArgs(spec: McpServerSpec, scope: string): string[] {
  const opts = ["--scope", scope, "--transport", spec.transport];
  for (const [k, v] of Object.entries(spec.env ?? {})) opts.push("--env", `${k}=${v}`);
  for (const [k, v] of Object.entries(spec.headers ?? {})) opts.push("--header", `${k}: ${v}`);
  if (spec.transport !== "stdio") return ["mcp", "add", ...opts, spec.name, spec.url ?? ""];
  return ["mcp", "add", ...opts, spec.name, spec.command ?? "", "--", ...(spec.args ?? [])];
}

export const cursorMcp: McpCapability = {
  scopes: [
    { id: "user", label: "All projects", description: "Yours, in every project (~/.grok/config.toml)", perProject: false },
    { id: "project", label: "This project, shared", description: "In the folder's .grok/config.toml, for everyone who works on it", perProject: true },
  ],
  transports: ["stdio", "http", "sse"],
  headers: true,
  list: async (project) => (JSON.parse(await grok(["mcp", "list", "--json"], project)) as Json[]).flatMap((s) => grokMcpServer(s) ?? []).filter((s) => project || s.scope === "user"),
  add: async (spec, scope, project) => void (await grok(grokAddArgs(spec, scope), project)),
  remove: async (name, scope, project) => void (await grok(["mcp", "remove", "--scope", scope, name], project)),
  setEnabled: async (name, enabled, _scope, project) => void (await grok(["mcp", enabled ? "enable" : "disable", name], project)),
};
