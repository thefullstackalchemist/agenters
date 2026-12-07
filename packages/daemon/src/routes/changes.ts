import type { ChangesScope } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";

const scopeOf = (v: unknown): ChangesScope => (v === "chat" ? "chat" : "turn");

/** What a chat changed in its project since its latest turn (or its first), and undoing it file by file. */
export function changesRoutes(r: Router, ctx: DaemonContext) {
  const chat = (id: string) => {
    const s = ctx.store.getSession(id);
    if (!s) throw new HttpError(404, "no such session");
    return s;
  };

  r.get("/api/sessions/:id/changes", ({ params, url }) => {
    const s = chat(params.id!);
    return ctx.checkpoints.changes(s.id, scopeOf(url.searchParams.get("scope")), s.cwd ?? undefined, url.searchParams.get("summary") !== "1");
  });

  r.post("/api/sessions/:id/changes/undo", async ({ params, req }) => {
    const s = chat(params.id!);
    const body = await jsonBody<{ scope?: string; paths?: unknown }>(req);
    const paths = Array.isArray(body?.paths) ? body.paths.filter((p): p is string => typeof p === "string") : [];
    if (!paths.length) throw new HttpError(400, "paths required");
    if (ctx.chats.status(s.id).busy) throw new HttpError(409, "The agent is still working. Undo once its turn ends.");
    try {
      return { undone: await ctx.checkpoints.undo(s.id, scopeOf(body?.scope), s.cwd ?? undefined, paths) };
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
  });
}
