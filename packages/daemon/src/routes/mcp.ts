import fs from "node:fs";
import path from "node:path";
import { MCP_NAME_RE, type AgentAdapter, type AgentMcp, type McpCapability, type McpServerSpec, type McpTransport } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";

const LIST_TIMEOUT_MS = 15_000;

/**
 * MCP servers of every agent that has them (Settings → MCP servers): list, add, remove, turn on or off.
 * Each agent's own config and CLI do the work; secret values are written, never read back.
 */
export function mcpRoutes(r: Router, ctx: DaemonContext) {
  const withMcp = (): [AgentAdapter, McpCapability][] => [...ctx.adapters.values()].flatMap((a) => (a.mcp ? [[a, a.mcp] as [AgentAdapter, McpCapability]] : []));
  const mcpOf = (agent: string): McpCapability => {
    const m = ctx.adapters.get(agent)?.mcp;
    if (!m) throw new HttpError(404, `${agent} has no MCP settings in Agenters`);
    return m;
  };
  /** A project folder for per-project scopes: absolute and existing. */
  const projectOf = (m: McpCapability, scope: string, project: unknown): string | undefined => {
    const sc = m.scopes.find((s) => s.id === scope);
    if (!sc) throw new HttpError(400, `unknown scope "${scope}"`);
    if (sc.readOnly) throw new HttpError(400, `${sc.label}: these are managed there, not in Agenters`);
    if (!sc.perProject) return undefined;
    if (typeof project !== "string" || !path.isAbsolute(project) || !fs.existsSync(project) || !fs.statSync(project).isDirectory()) throw new HttpError(400, "pick a project folder for this scope");
    return project;
  };
  const fail = (e: unknown): never => {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, (e as Error).message);
  };

  r.get("/api/mcp", async ({ url }) => {
    const project = url.searchParams.get("project") ?? undefined;
    if (project && (!path.isAbsolute(project) || !fs.existsSync(project))) throw new HttpError(400, "no such project folder");
    const agents: AgentMcp[] = await Promise.all(
      withMcp().map(async ([a, m]) => {
        const base = { agent: a.id, displayName: a.displayName, scopes: m.scopes, transports: m.transports, headers: m.headers, toggle: !!m.setEnabled };
        try {
          const servers = await Promise.race([m.list(project), new Promise<never>((_, no) => setTimeout(() => no(new Error("took too long to answer")), LIST_TIMEOUT_MS))]);
          return { ...base, servers };
        } catch (e) {
          return { ...base, servers: [], error: (e as Error).message };
        }
      }),
    );
    return { agents };
  });

  r.post("/api/mcp/:agent", async ({ params, req }) => {
    const m = mcpOf(params.agent!);
    const body = await jsonBody<{ spec?: McpServerSpec; scope?: string; project?: string }>(req);
    const spec = validSpec(body?.spec, m);
    const scope = String(body?.scope ?? "");
    const project = projectOf(m, scope, body?.project);
    await m.add(spec, scope, project).catch(fail);
    return { ok: true };
  });

  r.delete("/api/mcp/:agent/:name", async ({ params, url }) => {
    const m = mcpOf(params.agent!);
    if (!MCP_NAME_RE.test(params.name!)) throw new HttpError(400, "bad server name");
    const scope = url.searchParams.get("scope") ?? "";
    await m.remove(params.name!, scope, projectOf(m, scope, url.searchParams.get("project") ?? undefined)).catch(fail);
    return { ok: true };
  });

  r.post("/api/mcp/:agent/:name/enabled", async ({ params, req }) => {
    const m = mcpOf(params.agent!);
    if (!m.setEnabled) throw new HttpError(400, "this agent can't turn servers off; remove it instead");
    if (!MCP_NAME_RE.test(params.name!)) throw new HttpError(400, "bad server name");
    const body = await jsonBody<{ enabled?: boolean; scope?: string; project?: string }>(req);
    const scope = String(body?.scope ?? "");
    await m.setEnabled(params.name!, body?.enabled === true, scope, projectOf(m, scope, body?.project)).catch(fail);
    return { ok: true };
  });
}

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;

/** A server to add, checked: a safe name, a transport the agent has, a command or an http(s) URL. */
function validSpec(s: McpServerSpec | undefined, m: McpCapability): McpServerSpec {
  if (!s || typeof s !== "object") throw new HttpError(400, "spec required");
  if (typeof s.name !== "string" || !MCP_NAME_RE.test(s.name)) throw new HttpError(400, "name: a letter or digit, then letters, digits, dot, dash or underscore (up to 64)");
  if (!m.transports.includes(s.transport as McpTransport)) throw new HttpError(400, `this agent doesn't take ${String(s.transport)} servers`);
  const strMap = (o: unknown, what: string): Record<string, string> | undefined => {
    if (o === undefined) return undefined;
    if (!o || typeof o !== "object") throw new HttpError(400, `${what} must be name/value pairs`);
    for (const [k, v] of Object.entries(o)) if (!KEY_RE.test(k) || typeof v !== "string" || /[\r\n]/.test(v)) throw new HttpError(400, `${what}: bad entry "${k}"`);
    return o as Record<string, string>;
  };
  if (s.transport === "stdio") {
    if (typeof s.command !== "string" || !s.command.trim() || /[\r\n]/.test(s.command)) throw new HttpError(400, "command required");
    const args = s.args ?? [];
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string" || /[\r\n]/.test(a))) throw new HttpError(400, "args must be strings");
    return { name: s.name, transport: "stdio", command: s.command.trim(), args, env: strMap(s.env, "env") };
  }
  if (typeof s.url !== "string" || !/^https?:\/\/\S+$/.test(s.url)) throw new HttpError(400, "an http(s) URL is required");
  const headers = strMap(s.headers, "headers");
  if (headers && Object.keys(headers).length && !m.headers) throw new HttpError(400, "this agent can't set headers on a server");
  return { name: s.name, transport: s.transport, url: s.url, headers };
}
