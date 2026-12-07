import type { AskReply } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";

export function approvalRoutes(r: Router, ctx: DaemonContext) {
  r.get("/api/approvals", ({ url }) => {
    const sid = url.searchParams.get("sessionId");
    return { approvals: ctx.approvals.list().filter((a) => !sid || a.sessionId === sid) };
  });
  r.post("/api/approvals/:id", async ({ params, req }) => {
    const body = await jsonBody<{ decision?: string; message?: string; scope?: string; reply?: AskReply }>(req);
    if (body.decision !== "allow" && body.decision !== "deny") throw new HttpError(400, "decision must be allow or deny");
    const scope = body.scope === "tool" || body.scope === "all" ? body.scope : "once";
    const reply = body.reply && typeof body.reply === "object" ? body.reply : undefined;
    const a = ctx.approvals.decide(params.id!, body.decision, typeof body.message === "string" ? body.message : undefined, scope, reply);
    if (!a) throw new HttpError(404, "approval not pending (it may have timed out)");
    return { ok: true, approval: a };
  });
}
