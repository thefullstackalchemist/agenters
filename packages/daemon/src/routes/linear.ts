/** The Linear browser: key, teams, projects, states and issues. Nothing here knows about Puppetmaster. */
import { LinearClient } from "@agenters/linear";
import { LINEAR_KEY_ID } from "@agenters/shared";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import { linearClient, linearErrors } from "../integrations/linear.js";
import type { Router } from "../router.js";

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
    const key = typeof b.key === "string" ? b.key.trim() : "";
    if (!key) throw new HttpError(400, "Paste your Linear API key.");
    const viewer = await linearErrors(() => new LinearClient(key).viewer());
    keys.save({ id: LINEAR_KEY_ID, name: "Linear", env: keys.get(LINEAR_KEY_ID)?.env ?? "LINEAR_API_KEY", value: key, note: "Agenters reads your Linear tickets with it." });
    return { connected: true, viewer };
  });
  r.get("/api/linear/teams", () => linearErrors(async () => ({ teams: await linearClient(keys).teams() })));
  r.get("/api/linear/teams/:id", ({ params }) => linearErrors(() => linearClient(keys).team(params.id!)));
  r.get("/api/linear/issues", ({ url }) => {
    const q = (k: string) => url.searchParams.get(k) || undefined;
    return linearErrors(() => linearClient(keys).issues({ teamId: q("team"), projectId: q("project"), stateId: q("state"), q: q("q")?.slice(0, 200), after: q("after") }));
  });
}
