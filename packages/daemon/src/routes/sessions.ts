import fs from "node:fs";
import { isActive, listProjectFiles, matchFiles, type ContextFile, type SessionRow } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";

const MAX_PREVIEW = 512 * 1024;

export function sessionRoutes(r: Router, ctx: DaemonContext) {
  const { store, adapters } = ctx;
  const sessionOr404 = (id: string): SessionRow => {
    const s = store.getSession(id);
    if (!s) throw new HttpError(404, "no such session");
    return s;
  };
  const contextFor = (s: SessionRow): { memories: ContextFile[]; tempFiles: ContextFile[] } => {
    const adapter = adapters.get(s.agent);
    const root = s.parent_session_id ? (store.getSession(s.parent_session_id) ?? s) : s;
    const cwd = root.cwd ?? undefined;
    return {
      memories: cwd && adapter?.context ? adapter.context.memories({ cwd, externalSessionId: root.external_id }) : [],
      tempFiles: adapter?.context?.tempFiles?.({ externalSessionId: root.external_id, scratchpadDir: root.scratchpad_dir ?? undefined }) ?? [],
    };
  };

  // ?active=1 returns only sessions with an agent running right now (working, waiting or in a terminal);
  // ?subagents=1 includes subagents (each with parent_session_id), for the graph.
  r.get("/api/sessions", ({ url }) => {
    const p = url.searchParams;
    const active = p.get("active") === "1";
    let sessions = store
      .listSessions({ q: p.get("q") ?? undefined, status: (p.get("status") ?? undefined) as never, agent: p.get("agent") ?? undefined, projectDir: p.getAll("project"), includeSubagents: p.get("subagents") === "1", limit: Number(p.get("limit")) || 500 })
      .map(ctx.decorate);
    if (active) sessions = sessions.filter((s) => isActive(s.activity));
    return { sessions };
  });

  r.get("/api/sessions/:id", ({ params }) => {
    const s = sessionOr404(params.id!);
    return {
      session: ctx.decorate(s),
      parent: s.parent_session_id ? store.getSession(s.parent_session_id) : null,
      forkedFrom: s.forked_from ? store.getSession(s.forked_from) : null,
      children: store.listChildren(s.id),
      access: store.listAccess(s.id),
      driven: ctx.drivenSessions.has(s.id),
    };
  });

  /** "!" in the composer: run a command in the chat's folder, as the user (like Claude Code's bash mode). */
  r.post("/api/sessions/:id/run", async ({ params, req }) => {
    const s = sessionOr404(params.id!);
    const { command } = await jsonBody<{ command?: unknown }>(req);
    if (typeof command !== "string" || !command.trim() || command.length > 10_000) throw new HttpError(400, "command required");
    if (!s.cwd || !fs.existsSync(s.cwd)) throw new HttpError(400, "this chat's folder doesn't exist");
    try {
      return { run: ctx.bang.start(s.id, command.trim(), s.cwd) };
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
  });

  /** The chat's "!" commands: running, or finished with output the chat hasn't taken yet. */
  r.get("/api/sessions/:id/runs", ({ params }) => ({ runs: ctx.bang.list(sessionOr404(params.id!).id) }));

  r.post("/api/sessions/:id/runs/:rid/stop", ({ params }) => {
    if (!ctx.bang.stop(sessionOr404(params.id!).id, params.rid!)) throw new HttpError(404, "that command isn't running");
    return { ok: true };
  });

  r.delete("/api/sessions/:id/runs/:rid", ({ params }) => ({ ok: ctx.bang.forget(sessionOr404(params.id!).id, params.rid!) }));

  /** Files in the chat's folder matching what was typed after "@" in the composer. */
  r.get("/api/sessions/:id/files", ({ params, url }) => {
    const s = sessionOr404(params.id!);
    if (!s.cwd || !fs.existsSync(s.cwd)) return { files: [] };
    return { files: matchFiles(listProjectFiles(s.cwd), (url.searchParams.get("q") ?? "").slice(0, 200)) };
  });

  r.get("/api/sessions/:id/events", ({ params, url }) => {
    const s = sessionOr404(params.id!);
    return { events: store.listEvents(s.id, { includeSubagents: url.searchParams.get("includeSubagents") === "1", limit: Number(url.searchParams.get("limit")) || undefined }) };
  });

  r.get("/api/sessions/:id/transcript", ({ params }) => {
    const s = sessionOr404(params.id!);
    const adapter = adapters.get(s.agent);
    if (!adapter?.history || s.kind !== "session") return { messages: null };
    return { messages: adapter.history.readTranscript(s.external_id) ?? null };
  });

  // An image from the transcript (attached, or returned by a tool), by the `ref` the transcript gave it.
  r.get("/api/sessions/:id/image", ({ params, url, res }) => {
    const s = sessionOr404(params.id!);
    const img = adapters.get(s.agent)?.history?.readImage?.(s.external_id, url.searchParams.get("ref") ?? "");
    if (!img) throw new HttpError(404, "no such image");
    res.writeHead(200, { "content-type": img.mediaType, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
    res.end(Buffer.from(img.data, "base64"));
    return undefined;
  });

  r.get("/api/sessions/:id/context", ({ params }) => {
    const s = sessionOr404(params.id!);
    const rootId = s.parent_session_id ?? s.id;
    let access: unknown[] = store.listAccess(rootId);
    // Imported (pre-Agenters) sessions have no recorded access: read it from the agent's config now.
    const adapter = adapters.get(s.agent);
    if (!access.length && s.cwd && adapter?.access) {
      try {
        access = adapter.access.collect({ cwd: s.cwd }).map((e) => ({ session_id: rootId, ...e, detail: e.detail ?? null, first_seen: "", source: `${e.source} (current)` }));
      } catch {
        /* best effort */
      }
    }
    return { ...contextFor(s), access };
  });

  r.get("/api/sessions/:id/context/file", ({ params, url }) => {
    const s = sessionOr404(params.id!);
    const want = url.searchParams.get("path") ?? "";
    const c = contextFor(s);
    const f = [...c.memories, ...c.tempFiles].find((x) => x.path === want);
    if (!f) throw new HttpError(404, "file is not part of this session's context");
    if (f.size > MAX_PREVIEW) return { file: f, content: null, reason: "too large to preview" };
    const buf = fs.readFileSync(f.path);
    const binary = buf.subarray(0, 8000).includes(0);
    return { file: f, content: binary ? null : buf.toString("utf8"), reason: binary ? "binary file" : undefined };
  });

  r.patch("/api/sessions/:id", async ({ params, req }) => {
    const s = sessionOr404(params.id!);
    const body = await jsonBody<{ name?: unknown }>(req);
    if (typeof body.name !== "string" || !body.name.trim()) throw new HttpError(400, "name required");
    const ev = store.renameSession(s.id, body.name);
    const session = store.getSession(s.id);
    ctx.broadcast("event", { event: ev, session });
    return { session, event: ev };
  });

  // Delete from Agenters only (the agent's own history files stay). Refused while the chat is running.
  r.delete("/api/sessions/:id", ({ params }) => {
    const s = sessionOr404(params.id!);
    if (s.kind !== "session") throw new HttpError(400, "delete the main chat; its subagents go with it");
    if (ctx.chats.status(s.id).active) throw new HttpError(409, "This chat is running in Agenters. Stop it first.");
    const live = ctx.live.forSession(s);
    if (live) throw new HttpError(409, `This chat is open in a terminal (pid ${live.pid}). Close it first.`);
    const removed = store.deleteSession(s.id);
    ctx.broadcast("sessions", { deleted: removed });
    return { ok: true, removed: removed.length };
  });

  // "Continue here": stop the terminal copy so Agenters can resume without two writers.
  r.post("/api/sessions/:id/takeover", async ({ params }) => {
    const s = sessionOr404(params.id!);
    const live = ctx.live.forSession(s);
    if (!live) return { ok: true, stopped: false };
    const adapter = adapters.get(s.agent);
    if (!adapter?.live) throw new HttpError(400, "agent cannot stop live sessions");
    const stopped = await adapter.live.stop(live.pid);
    ctx.live.invalidate();
    if (!stopped) throw new HttpError(409, `the ${adapter.displayName} process (pid ${live.pid}) did not exit`);
    return { ok: true, stopped: true, pid: live.pid };
  });
}
