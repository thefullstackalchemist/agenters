/** Puppetmaster's runs. Tickets come from any tracker by source and id; the engine never talks to one itself. */
import { findGitRoot, toStoredPath } from "@agenters/core";
import { PuppetError, Puppetmaster } from "@agenters/puppetmaster";
import { PUPPET_MAX_TICKETS } from "@agenters/shared";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import { trackerFor, trackers } from "../integrations/trackers.js";
import type { Router } from "../router.js";
import { defaultChatAgent, validMode } from "../services/chat-send.js";

async function engineErrors<T>(p: () => T | Promise<T>): Promise<T> {
  try {
    return await p();
  } catch (e) {
    if (e instanceof PuppetError) throw new HttpError(400, e.message);
    throw e;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export function puppetmasterRoutes(r: Router, ctx: DaemonContext) {
  const pm = () => ctx.puppetmaster;
  r.get("/api/puppetmaster/runs", () => ({ runs: pm().list(), maxTickets: PUPPET_MAX_TICKETS, sources: Object.keys(trackers(ctx.keys)) }));
  /** Assign tickets: `source` and its ticket ids; they're fetched fresh from the source. */
  r.post("/api/puppetmaster/runs", async ({ req }) => {
    const b = await jsonBody<Record<string, unknown>>(req);
    const ids = [...new Set(Array.isArray(b.ticketIds) ? b.ticketIds.filter((x): x is string => typeof x === "string") : [])];
    await engineErrors(() => Puppetmaster.checkCount(ids.length));
    const tracker = trackerFor(ctx.keys, str(b.source) ?? "");
    const root = typeof b.project === "string" && b.project ? findGitRoot(b.project) : undefined;
    if (!root) throw new HttpError(400, "Pick a project folder inside a git repository.");
    const agent = str(b.agent) ?? defaultChatAgent(ctx);
    const avail = agent ? ctx.adapters.get(agent)?.chat?.available() : undefined;
    if (!agent || !avail) throw new HttpError(400, "No installed agent can chat.");
    if (!avail.ok) throw new HttpError(400, avail.reason);
    const tickets = await tracker.tickets(ids);
    return engineErrors(() =>
      pm().start({ source: str(b.source)!, tickets, project: toStoredPath(root), agent, mode: validMode(ctx, agent, b.mode), from: str(b.from)?.trim(), push: b.push !== false, planGate: b.planGate !== false, updateTracker: b.updateTracker === true }),
    );
  });
  // ---- the plan gate
  r.post("/api/puppetmaster/runs/:id/plan/approve", async ({ params, req }) => {
    const b = await jsonBody<{ workstreams?: unknown }>(req);
    const edits = Array.isArray(b.workstreams)
      ? b.workstreams.map((w: Record<string, unknown>) => ({
          name: str(w?.name) ?? "",
          tickets: Array.isArray(w?.tickets) ? w.tickets.filter((t): t is string => typeof t === "string") : [],
          after: Array.isArray(w?.after) ? w.after.filter((t): t is string => typeof t === "string") : undefined,
        }))
      : undefined;
    return engineErrors(() => pm().approvePlan(params.id!, edits));
  });
  r.post("/api/puppetmaster/runs/:id/plan/redo", async ({ params, req }) => {
    const b = await jsonBody<{ note?: unknown }>(req);
    return engineErrors(() => pm().replan(params.id!, str(b.note) ?? ""));
  });
  // ---- one workstream: you step in
  const ws = (path: string, fn: (run: string, ws: string, b: Record<string, unknown>) => unknown) =>
    r.post(`/api/puppetmaster/runs/:id/workstreams/:ws/${path}`, async ({ params, req }) => {
      const b = await jsonBody<Record<string, unknown>>(req);
      return engineErrors(() => fn(params.id!, params.ws!, b));
    });
  ws("reply", (run, w, b) => pm().reply(run, w, str(b.text) ?? ""));
  ws("supervise", (run, w) => pm().superviseNow(run, w));
  ws("send-back", (run, w, b) => pm().sendBack(run, w, str(b.comment) ?? ""));
  ws("approve", (run, w) => pm().approve(run, w));
  ws("discard", (run, w) => pm().discard(run, w));
  r.post("/api/puppetmaster/runs/:id/cancel", ({ params }) => engineErrors(() => pm().cancel(params.id!)));
  r.delete("/api/puppetmaster/runs/:id", ({ params }) =>
    engineErrors(() => {
      pm().remove(params.id!);
      return { ok: true };
    }),
  );
}
