import { detachedServers, platform, shellsOf, stopTree, tailFile, type AgentShell, type ChatShells, type SessionRow } from "@agenters/core";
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
  /** When a chat was going: from its start to now while its agent runs, else to when it was last seen. */
  const span = (s: SessionRow, live: boolean) => ({ from: Date.parse(s.started_at), to: live ? Date.now() : Date.parse(s.last_seen) });
  /**
   * Servers left running in the chat's folder while it was going. When several chats there overlap, a server
   * goes to the latest one started before it.
   */
  const detachedOf = (s: SessionRow, attached: AgentShell[]): AgentShell[] => {
    if (!s.cwd) return [];
    const mine = span(s, !!agentPid(s));
    const taken = new Set(attached.map((x) => x.pid));
    const others = (store.db.prepare("SELECT * FROM sessions WHERE cwd = ? AND kind = 'session' AND id != ?").all(s.cwd, s.id) as SessionRow[]).map((o) => span(o, !!agentPid(o)));
    return detachedServers(s.cwd, mine.from, mine.to).filter((d) => {
      const t = Date.parse(d.startedAt);
      return !taken.has(d.pid) && !others.some((o) => o.from > mine.from && o.from <= t + 60_000 && o.to >= t - 60_000);
    });
  };
  const shellsFor = (s: SessionRow): AgentShell[] => {
    const root = agentPid(s);
    const attached = root ? shellsOf(root) : [];
    return [...attached, ...detachedOf(s, attached)];
  };
  /** The chat's shell with this pid, re-checked against the process table (never trust the pid alone). */
  const shell = (s: SessionRow, pid: number) => {
    const sh = shellsFor(s).find((x) => x.pid === pid);
    if (!sh) throw new HttpError(404, "that shell isn't running under this chat");
    return sh;
  };

  r.get("/api/sessions/:id/shells", ({ params }) => ({ shells: shellsFor(chat(params.id!)) }));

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

  r.post("/api/sessions/:id/shells/:pid/stop", ({ params, url }) => {
    const sh = shell(chat(params.id!), Number(params.pid));
    // Not provably the agent's: only when the user said so after being told.
    if (sh.detached && url.searchParams.get("confirm") !== "detached") throw new HttpError(409, "This server is running on its own in the project; Agenters can't tell for sure that the agent started it. Confirm to stop it.");
    return { ok: true, stopped: stopTree(sh.pid) };
  });
}
