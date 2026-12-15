import { readGitBranch, type AgentAdapter, type AgenterEvent, type RawHookEnvelope } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody, sendJson } from "../http.js";
import type { Router } from "../router.js";
import { projectDirFor } from "../services/projects.js";

/** POST /events: one raw hook payload from an agent. Permission requests may be held for an answer. */
export function ingestRoutes(r: Router, ctx: DaemonContext) {
  const { store, adapters, config } = ctx;
  /** session id → last cwd we computed git branch / access for */
  const seenCwd = new Map<string, string>();

  function enrich(ev: AgenterEvent, adapter: AgentAdapter): { gitBranch?: string; projectDir?: string } {
    if (!ev.cwd || ev.session.kind !== "session") return {};
    const prev = seenCwd.get(ev.sessionId);
    const isNew = !store.getSession(ev.sessionId);
    if (ev.type !== "session.start" && !isNew && prev === ev.cwd) return {};
    seenCwd.set(ev.sessionId, ev.cwd);
    if (adapter.access) {
      try {
        ev.access = [...(ev.access ?? []), ...adapter.access.collect({ cwd: ev.cwd })];
      } catch (e) {
        ctx.log(`collectAccess failed: ${(e as Error).message}`);
      }
    }
    return { gitBranch: readGitBranch(ev.cwd), projectDir: projectDirFor(ev.cwd) };
  }

  r.post("/events", async ({ req, res }) => {
    const env = await jsonBody<RawHookEnvelope>(req);
    const adapter = adapters.get(env?.agent);
    if (!adapter?.hooks) throw new HttpError(400, `unknown agent ${String(env?.agent)}`);
    if (!env.payload || typeof env.payload !== "object") throw new HttpError(400, "missing payload");

    const ev = adapter.hooks.normalize(env.payload, typeof env.receivedAt === "string" ? env.receivedAt : undefined);
    const driven = env.driven === true;
    if (driven) ctx.drivenSessions.add(ev.parentSessionId ?? ev.sessionId);
    const result = store.ingest(ev, enrich(ev, adapter));
    if (!result) return { ok: true }; // a chat the user deleted
    // Ended with nothing in it (opened and quit, /clear, a launch with no prompt): not worth a row in the list.
    if (ev.type === "session.end" && !ev.parentSessionId && store.dropIfEmpty(ev.sessionId)) {
      ctx.broadcast("sessions", { deleted: [ev.sessionId] });
      return { ok: true };
    }
    ctx.broadcast("event", { event: result.event, session: ctx.decorate(store.getSession(ev.sessionId)!) });
    if (ev.child) ctx.broadcast("session", store.getSession(ev.child.sessionId));
    // A turn starting in a terminal: note the project's files (chats Agenters runs do this when they send).
    if (ev.type === "prompt" && !driven && ev.session.kind === "session") void ctx.checkpoints.turnStarted(ev.sessionId, ev.cwd ?? store.getSession(ev.sessionId)?.cwd ?? undefined);

    // Chats Agenters drives ask through the chat process itself (ChatManager), so their hook only records.
    const hold = ev.approvable && adapter.hooks.approvalOutput && !driven && config.approvals.enabled && ctx.approverCount() > 0;
    if (!hold) return { ok: true };
    const ac = new AbortController();
    res.on("close", () => ac.abort());
    const answer = await ctx.approvals.wait({ ...ev, ask: adapter.hooks.askFor?.(ev) }, config.approvals.timeoutSec, ac.signal);
    if (res.writableEnded || res.destroyed) return undefined;
    sendJson(res, 200, { ok: true, hookOutput: answer ? adapter.hooks.approvalOutput!(ev, answer.decision, answer.message, answer.reply) : undefined });
    return undefined;
  });
}
