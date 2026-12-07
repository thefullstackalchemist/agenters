import path from "node:path";
import { saveConfig } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";
import { projectDirFor } from "../services/projects.js";

/** Projects, live processes, search, single events, history sync and config. */
export function miscRoutes(r: Router, ctx: DaemonContext) {
  const { store, config } = ctx;

  // `agents`: how many chats each agent has; each project's `agents`: the same, in that project.
  r.get("/api/projects", () => {
    const live = ctx.live.list();
    const perAgent = new Map<string, Record<string, number>>();
    for (const c of store.projectAgentCounts()) perAgent.set(c.project_dir, { ...perAgent.get(c.project_dir), [c.agent]: c.sessions });
    return {
      agents: store.agentCounts(),
      projects: store.listProjects().map((p) => ({
        ...p,
        name: path.posix.basename(p.project_dir) || p.project_dir,
        live: live.filter((l) => projectDirFor(l.cwd) === p.project_dir).length,
        agents: perAgent.get(p.project_dir) ?? {},
      })),
    };
  });
  r.get("/api/live", () => ({ live: ctx.live.list() }));
  r.post("/api/history/sync", () => ({ imported: ctx.syncHistory() }));

  r.get("/api/events/:id", ({ params }) => {
    const ev = store.getEvent(Number(params.id));
    if (!ev) throw new HttpError(404, "no such event");
    return { event: ev };
  });
  r.get("/api/search", ({ url }) => {
    const q = (url.searchParams.get("q") ?? "").trim();
    return { q, hits: q ? store.search(q) : [] };
  });

  r.get("/api/config", () => ({ approvals: config.approvals, port: config.port }));
  r.patch("/api/config", async ({ req }) => {
    const body = await jsonBody<{ approvals?: { enabled?: unknown; timeoutSec?: unknown } }>(req);
    if (typeof body.approvals?.enabled === "boolean") config.approvals.enabled = body.approvals.enabled;
    if (typeof body.approvals?.timeoutSec === "number") config.approvals.timeoutSec = Math.min(Math.max(Math.round(body.approvals.timeoutSec), 1), 100);
    if (ctx.configFile) saveConfig(config, ctx.configFile);
    ctx.broadcast("config", { approvals: config.approvals });
    return { approvals: config.approvals };
  });
}
