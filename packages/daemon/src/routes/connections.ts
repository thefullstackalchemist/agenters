import fs from "node:fs";
import path from "node:path";
import { ACTIONABLE_EVENTS, agentersPaths, eventBranch, GIT_HOSTS, isActive, redactString, type GitHostKind, type Handoff } from "@agenters/core";
import { addWorktree, commitsAhead, defaultBranch, findClones, git, isSafeBranch, protectedBranches, pushHead, webHost } from "../githost/git.js";
import { buildPrompt } from "../githost/handoff.js";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";

const isKind = (v: unknown): v is GitHostKind => typeof v === "string" && v in GIT_HOSTS;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);

/** Code host connections (read-only) and their activity feed. */
export function connectionRoutes(r: Router, ctx: DaemonContext) {
  const { connections } = ctx;

  r.get("/api/connections", () => ({ connections: connections.list(), hosts: Object.values(GIT_HOSTS), unread: connections.unreadCount() }));

  r.post("/api/connections", async ({ req }) => {
    const b = await jsonBody<{ kind?: unknown; token?: unknown; email?: unknown; baseUrl?: unknown }>(req);
    if (!isKind(b.kind)) throw new HttpError(400, "unknown host");
    const token = str(b.token);
    if (!token) throw new HttpError(400, "paste a token");
    const email = str(b.email);
    if (GIT_HOSTS[b.kind].needsEmail && !email) throw new HttpError(400, "Bitbucket Cloud needs your Atlassian account email");
    try {
      return { connection: await connections.add(b.kind, { token, email, baseUrl: str(b.baseUrl) }) };
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });

  r.get("/api/connections/:id/repos", async ({ params }) => {
    if (!connections.get(params.id!)) throw new HttpError(404, "no such connection");
    try {
      return { repos: await connections.host(params.id!).listRepos() };
    } catch (e) {
      throw new HttpError(502, (e as Error).message);
    }
  });

  r.patch("/api/connections/:id", async ({ req, params }) => {
    const b = await jsonBody<{ repos?: unknown }>(req);
    if (!Array.isArray(b.repos)) throw new HttpError(400, "repos must be a list");
    const c = connections.setRepos(params.id!, b.repos.filter((x): x is string => typeof x === "string"));
    if (!c) throw new HttpError(404, "no such connection");
    return { connection: c };
  });

  /** A repo's auto-fix rule (null clears it). */
  r.put("/api/connections/:id/patrols", async ({ req, params }) => {
    const b = await jsonBody<{ repo?: unknown; rule?: { enabled?: unknown; events?: unknown; authors?: unknown } | null }>(req);
    const repo = str(b.repo);
    if (!repo) throw new HttpError(400, "repo required");
    const rule = b.rule
      ? {
          enabled: b.rule.enabled === true,
          events: (Array.isArray(b.rule.events) ? b.rule.events : []).filter((t): t is (typeof ACTIONABLE_EVENTS)[number] => ACTIONABLE_EVENTS.includes(t)),
          authors: (Array.isArray(b.rule.authors) ? b.rule.authors : []).filter((a): a is string => typeof a === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(a.trim())).map((a) => a.trim()),
        }
      : null;
    try {
      const c = connections.setPatrol(params.id!, repo, rule);
      if (!c) throw new HttpError(404, "no such connection");
      return { connection: c };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
  });

  r.delete("/api/connections/:id", ({ params }) => ({ ok: connections.remove(params.id!) }));
  r.post("/api/connections/:id/poll", async ({ params }) => connections.poll(params.id!));

  r.get("/api/remote-events", ({ url }) => {
    const q = url.searchParams;
    return {
      events: connections.events({ repo: q.get("repo") ?? undefined, type: q.get("type") ?? undefined, unread: q.get("unread") === "1", limit: Number(q.get("limit")) || undefined }),
      unread: connections.unreadCount(),
    };
  });
  // ---- hand-offs to a coding agent ("Fix with …")

  const actionable = (id: string) => {
    const ev = connections.getEvent(id);
    if (!ev) throw new HttpError(404, "no such event");
    if (!ACTIONABLE_EVENTS.includes(ev.type)) throw new HttpError(400, "this event can't be handed to an agent");
    const conn = connections.get(ev.connectionId);
    if (!conn) throw new HttpError(404, "the connection for this event was removed");
    return { ev, conn };
  };

  /** Local clones of the event's repo among known projects, plus the one used last time. */
  r.get("/api/remote-events/:id/clones", async ({ params }) => {
    const { ev, conn } = actionable(params.id!);
    const remembered = connections.rememberedClone(conn.id, ev.repo);
    const dirs = [...(remembered ? [remembered] : []), ...ctx.store.listProjects().map((p) => p.project_dir)];
    const clones = await findClones(dirs, webHost(conn.baseUrl), ev.repo);
    return { clones, remembered: clones.some((c) => c.path === remembered) ? remembered : null };
  });

  /**
   * Where a fix can go: your chats in clones of the repo (with the branch each one's folder is on), and the
   * chosen folder's branch and the chats working in it, so the UI can warn before work lands on the wrong branch.
   */
  r.get("/api/remote-events/:id/targets", async ({ params, url }) => {
    const { ev, conn } = actionable(params.id!);
    const folder = url.searchParams.get("folder") ?? "";
    const dirs = ctx.store.listProjects().map((p) => p.project_dir);
    const clones = await findClones(dirs, webHost(conn.baseUrl), ev.repo);
    const sessions = clones.length ? ctx.store.listSessions({ projectDir: clones.map((c) => c.path), limit: 30 }).map(ctx.decorate) : [];
    const branchOf = (dir: string | null | undefined) =>
      dir && fs.existsSync(dir) ? git(dir, ["rev-parse", "--abbrev-ref", "HEAD"], 3000).then((b) => b.trim() || null, () => null) : Promise.resolve(null);
    const chats = await Promise.all(
      sessions.map(async (s) => ({ id: s.id, name: s.name, agent: s.agent, activity: s.activity, cwd: s.cwd, branch: await branchOf(s.cwd), inTerminal: s.activity === "terminal" })),
    );
    const working = (dir: string) => chats.filter((c) => c.cwd === dir && isActive(c.activity)).map((c) => ({ id: c.id, name: c.name, agent: c.agent }));
    return {
      branch: eventBranch(ev) ?? null,
      folder: folder && fs.existsSync(folder) ? { path: folder, branch: await branchOf(folder), working: working(folder) } : null,
      chats,
    };
  });

  /**
   * Prepare the agent's task: by default an isolated worktree of the branch in ~/.agenters/worktrees (your own
   * checkout is untouched), the failing CI log when there is one, and the prompt. The chat itself starts from
   * the UI, after the user has read the prompt.
   */
  r.post("/api/remote-events/:id/prepare", async ({ params, req }) => {
    const { ev, conn } = actionable(params.id!);
    const b = await jsonBody<{ folder?: unknown; isolated?: unknown; sessionId?: unknown }>(req);
    const branch = eventBranch(ev);
    if (!isSafeBranch(branch)) throw new HttpError(400, "This event has no usable branch name.");

    // To a chat you picked: it works where it is, so the task says which branch the work belongs on.
    const sessionId = str(b.sessionId);
    if (sessionId) {
      const s = ctx.store.getSession(sessionId);
      if (!s?.cwd || !fs.existsSync(s.cwd)) throw new HttpError(400, "That chat's folder is gone.");
      const [clone] = await findClones([s.cwd], webHost(conn.baseUrl), ev.repo);
      if (!clone) throw new HttpError(400, `That chat isn't working in a clone of ${ev.repo}.`);
      const { log, logError } = await connections.failureLog(ev);
      const prompt = buildPrompt(ev, { isolated: false, branch, remote: clone.remote, log, logError });
      const handoff: Handoff = { at: new Date().toISOString(), cwd: s.cwd, worktree: false, remote: clone.remote, toChat: true, sessionId: s.id };
      connections.setHandoff(ev.id, handoff);
      return { cwd: s.cwd, prompt, handoff };
    }

    const folder = str(b.folder);
    if (!folder || !path.isAbsolute(folder) || !fs.existsSync(folder)) throw new HttpError(400, "Pick your local clone of the repo (an existing folder).");
    const isolated = b.isolated !== false;
    const [clone] = await findClones([folder], webHost(conn.baseUrl), ev.repo);
    if (!clone) throw new HttpError(400, `${folder} isn't a clone of ${ev.repo} (no git remote points at it).`);
    if (ev.type === "pr.conflict" && !isSafeBranch(ev.pr?.base)) throw new HttpError(400, "This PR has no usable base branch.");

    let cwd = folder;
    const handoff: Handoff = { at: new Date().toISOString(), cwd, worktree: isolated, remote: clone.remote };
    if (isolated) {
      const guarded = await protectedBranches(folder, clone.remote);
      try {
        const wt = await addWorktree({
          clone: folder,
          remote: clone.remote,
          branch,
          base: ev.type === "pr.conflict" ? ev.pr?.base : undefined,
          prNumber: ev.host === "github" ? ev.pr?.number : undefined,
          root: path.join(agentersPaths().home, "worktrees", ev.repo.replace("/", "-")),
          label: ev.type === "ci.failed" ? `fix-ci-${branch}` : ev.type === "pr.conflict" ? `merge-${branch}` : `review-${branch}`,
        });
        cwd = handoff.cwd = wt.path;
        if (!wt.onRemote) handoff.noPushReason = "This PR's branch lives in a fork, so Agenters can't push to it.";
        else if (guarded.has(branch)) Object.assign(handoff, { pushTo: wt.localBranch, newBranch: true }); // never push to the default branch
        else handoff.pushTo = branch;
      } catch (e) {
        throw new HttpError(400, `Couldn't prepare a copy of \`${branch}\`: ${(e as Error).message}`);
      }
    }

    const { log, logError } = await connections.failureLog(ev);
    const prompt = buildPrompt(ev, { isolated, branch, remote: clone.remote, pushTo: handoff.pushTo, newBranch: handoff.newBranch, log, logError });
    connections.rememberClone(conn.id, ev.repo, folder);
    connections.setHandoff(ev.id, handoff);
    return { cwd, prompt, handoff };
  });

  /** Push the agent's commits from the worktree. Never to the default branch, never forced. */
  r.post("/api/remote-events/:id/push", async ({ params }) => {
    const { ev, conn } = actionable(params.id!);
    const h = ev.handoff;
    if (!h?.worktree || !h.remote) throw new HttpError(400, "Only fixes prepared in an isolated copy can be pushed from Agenters.");
    if (!h.pushTo) throw new HttpError(400, h.noPushReason ?? "There's no branch to push to.");
    if (!fs.existsSync(h.cwd)) throw new HttpError(400, "The isolated copy is gone.");
    const guarded = await protectedBranches(h.cwd, h.remote);
    if (guarded.has(h.pushTo)) throw new HttpError(400, `Agenters never pushes to ${h.pushTo}.`);
    const def = await defaultBranch(h.cwd, h.remote);
    const from = eventBranch(ev) ?? "";
    const pushed = await git(h.cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${h.remote}/${h.pushTo}`], 5000).then(() => true, () => false);
    const ahead = await commitsAhead(h.cwd, `refs/remotes/${h.remote}/${pushed ? h.pushTo : from}`);
    if (!ahead) throw new HttpError(400, pushed && h.pushedAt ? "Already pushed: no new commits since." : "Nothing to push yet: the agent hasn't committed anything.");
    try {
      await pushHead(h.cwd, h.remote, h.pushTo);
    } catch (e) {
      throw new HttpError(400, `Push failed: ${(e as Error).message}`);
    }
    connections.setHandoff(ev.id, { ...h, pushedAt: new Date().toISOString() });
    const web = webHost(conn.baseUrl);
    const prUrl = h.newBranch
      ? conn.kind === "github"
        ? `https://${web}/${ev.repo}/compare/${encodeURIComponent(def)}...${encodeURIComponent(h.pushTo)}?expand=1`
        : `https://${web}/${ev.repo}/pull-requests/new?source=${encodeURIComponent(h.pushTo)}&dest=${encodeURIComponent(def)}`
      : undefined;
    return { ok: true, branch: h.pushTo, commits: ahead, prUrl };
  });

  r.post("/api/remote-events/read", async ({ req }) => {
    const b = await jsonBody<{ ids?: unknown; all?: unknown }>(req);
    const ids = b.all === true ? "all" : Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string") : [];
    return { marked: connections.markRead(ids), unread: connections.unreadCount() };
  });
}
