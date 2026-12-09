/**
 * Codex's MCP servers, through its CLI: `codex mcp list --json`, `add`, `remove` (~/.codex/config.toml).
 * Codex keeps them for every project. Env values are never read out.
 */
import type { McpCapability, McpServer, McpServerSpec } from "@agenters/core";
import { homeDir, platform } from "@agenters/core";
import { findCodex } from "./appserver.js";

type Json = Record<string, unknown>;

const codex = (args: string[]) => {
  const bin = findCodex();
  if (!bin) throw new Error("Codex (`codex`) was not found.");
  return platform.runFile(bin, args, { cwd: homeDir() });
};

/** One entry of `codex mcp list --json`, without secret values. */
export function codexMcpServer(s: Json): McpServer | undefined {
  if (typeof s.name !== "string") return undefined;
  const t = (s.transport ?? {}) as Json;
  const http = t.type !== "stdio";
  return {
    name: s.name,
    scope: "user",
    transport: http ? "http" : "stdio",
    command: typeof t.command === "string" ? t.command : undefined,
    args: Array.isArray(t.args) ? t.args.map(String) : undefined,
    url: typeof t.url === "string" ? t.url : undefined,
    envKeys: [...(t.env && typeof t.env === "object" ? Object.keys(t.env) : []), ...(Array.isArray(t.env_vars) ? t.env_vars.map(String) : [])],
    headerKeys: [...(t.http_headers && typeof t.http_headers === "object" ? Object.keys(t.http_headers) : []), ...(typeof t.bearer_token_env_var === "string" ? ["Authorization"] : [])],
    enabled: s.enabled !== false,
  };
}

/** `codex mcp add` arguments for a server. */
export function codexAddArgs(spec: McpServerSpec): string[] {
  if (spec.transport !== "stdio") return ["mcp", "add", spec.name, "--url", spec.url ?? ""];
  const env = Object.entries(spec.env ?? {}).map(([k, v]) => `--env=${k}=${v}`);
  return ["mcp", "add", spec.name, ...env, "--", spec.command ?? "", ...(spec.args ?? [])];
}

export const codexMcp: McpCapability = {
  scopes: [{ id: "user", label: "All projects", description: "Codex keeps MCP servers for every project (~/.codex/config.toml)", perProject: false }],
  transports: ["stdio", "http"],
  headers: false,
  list: async () => (JSON.parse(await codex(["mcp", "list", "--json"])) as Json[]).flatMap((s) => codexMcpServer(s) ?? []),
  add: async (spec) => void (await codex(codexAddArgs(spec))),
  remove: async (name) => void (await codex(["mcp", "remove", name])),
};
