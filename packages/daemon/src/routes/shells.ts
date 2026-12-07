import { platform, shellsOf, stopTree, tailFile, type ChatShells, type SessionRow } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError } from "../http.js";
import type { Router } from "../router.js";

/**
 * The shells agents have running (dev servers, watchers, …): per chat, and across every live chat. Only
 * processes under an agent process Agenters knows (a terminal session it detected, or a chat it runs) are
 * listed, tailed or stopped.
 */
export function shellRoutes(r: Router, ctx: DaemonContext) {
  const { store } = ctx;
  const agentPid = (s: SessionRow): number | undefined => ctx.live.forSession(s)?.pid ?? ctx.chats.running().find((c) => c.rowId === s.id)?.pid;
  const chat = (id: string): SessionRow => {
    const s = store.getSession(id);
    if (!s) throw new HttpError(404, "no such session");
    return s;
  };
  /** The chat's shell with this pid, re-checked against the process table (never trust the pid alone). */
  const shell = (s: SessionRow, pid: number) => {
    const root = agentPid(s);
    const sh = root ? shellsOf(root).find((x) => x.pid === pid) : undefined;
    if (!sh) throw new HttpError(404, "that shell isn't running under this chat");
    return sh;
  };

  r.get("/api/sessions/:id/shells", ({ params }) => {
    const root = agentPid(chat(params.id!));
    return { shells: root ? shellsOf(root) : [] };
  });

  r.get("/api/shells", () => {
    const procs = platform.listProcesses();
    const roots = [
      ...ctx.live.list().map((p) => ({ id: `${p.agent}:${p.externalSessionId ?? ""}`, pid: p.pid })),
      ...ctx.chats.running().map((c) => ({ id: c.rowId, pid: c.pid })),
    ];
    const chats: ChatShells[] = roots.flatMap(({ id, pid }) => {
      const s = store.getSession(id);
      const shells = s ? shellsOf(pid, procs) : [];
      return s && shells.length ? [{ session: { id: s.id, name: s.name, agent: s.agent, project_dir: s.project_dir }, shells }] : [];
    });
    return { chats };
  });

  r.get("/api/sessions/:id/shells/:pid/tail", ({ params, url }) => {
    const sh = shell(chat(params.id!), Number(params.pid));
    if (!sh.output) return { text: null, size: 0 };
    const bytes = Math.min(Math.max(Number(url.searchParams.get("bytes")) || 16_000, 1000), 256_000);
    return tailFile(sh.output, bytes);
  });

  r.post("/api/sessions/:id/shells/:pid/stop", ({ params }) => {
    const sh = shell(chat(params.id!), Number(params.pid));
    return { ok: true, stopped: stopTree(sh.pid) };
  });
}
