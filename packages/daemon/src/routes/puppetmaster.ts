import { findGitRoot, toStoredPath } from "@agenters/core";
import { LinearClient, LinearError, PuppetError } from "@agenters/puppetmaster";
import { LINEAR_KEY_ID, PUPPET_MAX_TICKETS } from "@agenters/shared";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";
import { defaultChatAgent, validMode } from "../services/chat-send.js";
import { linearClient } from "../services/puppetmaster.js";

/** Tracker and engine errors are the user's to fix: 400 with their message. */
async function friendly<T>(p: () => Promise<T> | T): Promise<T> {
  try {
    return await p();
  } catch (e) {
    if (e instanceof LinearError) throw new HttpError(e.auth ? 401 : 502, e.message);
    if (e instanceof PuppetError) throw new HttpError(400, e.message);
    throw e;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export function keyRoutes(r: Router, ctx: DaemonContext) {
  const { keys } = ctx;
  r.get("/api/keys", () => ({ keys: keys.list() }));
  /** Add a key (no id) or change one; `value` only when replacing it. The value never comes back. */
  r.put("/api/keys", async ({ req }) => {
    const b = await jsonBody<Record<string, unknown>>(req);
    return keys.save({ id: str(b.id), name: str(b.name), env: str(b.env), shared: typeof b.shared === "boolean" ? b.shared : undefined, note: str(b.note), value: str(b.value) });
  });
  r.delete("/api/keys/:id", ({ params }) => {
    keys.remove(params.id!);
    return { ok: true };
  });
}

export function linearRoutes(r: Router, ctx: DaemonContext) {
  const { keys } = ctx;
  /** Whether a key is saved, and whose it is (checks it with Linear). */
  r.get("/api/linear", async () => {
    if (!keys.value(LINEAR_KEY_ID)) return { connected: false };
    try {
      return { connected: true, viewer: await linearClient(keys).viewer() };
    } catch (e) {
      return { connected: true, error: (e as Error).message };
    }
  });
  /** Save the Linear key after checking it works. */
  r.put("/api/linear/key", async ({ req }) => {
    const b = await jsonBody<{ key?: unknown }>(req);
    const key = str(b.key)?.trim() ?? "";
    if (!key) throw new HttpError(400, "Paste your Linear API key.");
    const viewer = await friendly(() => new LinearClient(key).viewer());
    keys.save({ id: LINEAR_KEY_ID, name: "Linear", env: keys.get(LINEAR_KEY_ID)?.env ?? "LINEAR_API_KEY", value: key, note: "Puppetmaster reads Linear with it." });
    return { connected: true, viewer };
  });
  r.get("/api/linear/teams", () => friendly(async () => ({ teams: await linearClient(keys).teams() })));
  r.get("/api/linear/teams/:id", ({ params }) => friendly(() => linearClient(keys).team(params.id!)));
  r.get("/api/linear/issues", ({ url }) => {
    const q = (k: string) => url.searchParams.get(k) || undefined;
    return friendly(() => linearClient(keys).issues({ teamId: q("team"), projectId: q("project"), stateId: q("state"), q: q("q")?.slice(0, 200), after: q("after") }));
  });
}

export function puppetmasterRoutes(r: Router, ctx: DaemonContext) {
  const pm = () => ctx.puppetmaster;
  r.get("/api/puppetmaster/runs", () => ({ runs: pm().list(), maxTickets: PUPPET_MAX_TICKETS }));
  r.post("/api/puppetmaster/runs", async ({ req }) => {
    const b = await jsonBody<Record<string, unknown>>(req);
    const ids = Array.isArray(b.ticketIds) ? b.ticketIds.filter((x): x is string => typeof x === "string") : [];
    const root = typeof b.project === "string" && b.project ? findGitRoot(b.project) : undefined;
    if (!root) throw new HttpError(400, "Pick a project folder inside a git repository.");
    const agent = str(b.agent) ?? defaultChatAgent(ctx);
    const avail = agent ? ctx.adapters.get(agent)?.chat?.available() : undefined;
    if (!agent || !avail) throw new HttpError(400, "No installed agent can chat.");
    if (!avail.ok) throw new HttpError(400, avail.reason);
    return friendly(() => pm().start({ ticketIds: ids, project: toStoredPath(root), agent, mode: validMode(ctx, agent, b.mode), from: str(b.from)?.trim(), push: b.push !== false }));
  });
  r.post("/api/puppetmaster/runs/:id/cancel", ({ params }) => friendly(() => pm().cancel(params.id!)));
  r.post("/api/puppetmaster/runs/:id/workstreams/:ws/check", ({ params }) => friendly(() => pm().recheck(params.id!, params.ws!)));
  r.delete("/api/puppetmaster/runs/:id", ({ params }) =>
    friendly(() => {
      pm().remove(params.id!);
      return { ok: true };
    }),
  );
}
