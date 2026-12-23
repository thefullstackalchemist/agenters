import type { DaemonContext } from "../context.js";
import { jsonBody } from "../http.js";
import type { Router } from "../router.js";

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
