import type { DaemonContext } from "../context.js";
import { HttpError } from "../http.js";
import type { Router } from "../router.js";
import { gitBranches, gitCommit, gitLog, gitStatus, listDir, readFile, realRoot } from "../services/explorer.js";

/** The Files tab: browse a chat's working folder and its git history (read-only). */
export function explorerRoutes(r: Router, ctx: DaemonContext) {
  const rootOf = (id: string) => {
    const s = ctx.store.getSession(id);
    if (!s) throw new HttpError(404, "no such session");
    if (!s.cwd) throw new HttpError(404, "This chat has no folder.");
    return realRoot(s.cwd);
  };
  const base = "/api/sessions/:id/explorer";
  const q = (url: URL, k: string) => url.searchParams.get(k) ?? undefined;

  r.get(`${base}/dir`, ({ params, url }) => listDir(rootOf(params.id!), q(url, "path") ?? ""));
  r.get(`${base}/file`, ({ params, url }) => readFile(rootOf(params.id!), q(url, "path") ?? "", q(url, "ref")));
  r.get(`${base}/status`, ({ params }) => gitStatus(rootOf(params.id!)));
  r.get(`${base}/log`, async ({ params, url }) => ({
    commits: await gitLog(rootOf(params.id!), { limit: Number(q(url, "limit")) || undefined, skip: Number(q(url, "skip")) || undefined, ref: q(url, "ref"), all: q(url, "all") === "1", file: q(url, "path") }),
  }));
  r.get(`${base}/commit/:sha`, ({ params }) => gitCommit(rootOf(params.id!), params.sha!));
  r.get(`${base}/branches`, async ({ params }) => ({ branches: await gitBranches(rootOf(params.id!)) }));
}
