import fs from "node:fs";
import path from "node:path";
import type { ChatAttachment } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError, jsonBody } from "../http.js";
import type { Router } from "../router.js";
import { defaultChatAgent, sendToSession, validMode } from "../services/chat-send.js";

// Chat messages can carry images (up to MAX_IMAGES of IMAGE_MAX_BYTES each, base64 adds ~1/3).
export const MAX_CHAT_BODY = 40 * 1024 * 1024;
const MAX_IMAGES = 8;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function parseAttachments(v: unknown): ChatAttachment[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new HttpError(400, "images must be an array");
  if (v.length > MAX_IMAGES) throw new HttpError(400, `at most ${MAX_IMAGES} images per message`);
  return v.map((x) => {
    const a = x as { mediaType?: unknown; data?: unknown };
    if (typeof a.mediaType !== "string" || !IMAGE_TYPES.has(a.mediaType)) throw new HttpError(400, "images must be PNG, JPEG, GIF or WebP");
    if (typeof a.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(a.data)) throw new HttpError(400, "image data must be base64");
    if (Math.floor((a.data.length * 3) / 4) > IMAGE_MAX_BYTES) throw new HttpError(413, "each image must be 5 MB or smaller");
    return { mediaType: a.mediaType as ChatAttachment["mediaType"], data: a.data };
  });
}

export function chatRoutes(r: Router, ctx: DaemonContext) {
  const { store, chats } = ctx;
  const defaultAgent = () => defaultChatAgent(ctx);

  r.post("/api/chat", async ({ req }) => {
    const body = await jsonBody<{ sessionId?: string; agent?: string; cwd?: string; text?: string; images?: unknown; mode?: unknown; model?: unknown; effort?: unknown }>(req, MAX_CHAT_BODY);
    // Model names go on the agent's command line: only plain names.
    const model = typeof body.model === "string" && /^[\w.:\[\]-]{1,80}$/.test(body.model) ? body.model : undefined;
    const effort = typeof body.effort === "string" && /^[a-z]{1,20}$/.test(body.effort) ? body.effort : undefined;
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const attachments = parseAttachments(body.images);
    if (!text && !attachments.length) throw new HttpError(400, "text or images required");
    if (body.sessionId) {
      const s = store.getSession(body.sessionId);
      if (!s) throw new HttpError(404, "no such session");
      return sendToSession(ctx, s, text, { attachments, mode: typeof body.mode === "string" ? body.mode : undefined, model, effort });
    }
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd)) throw new HttpError(400, "cwd must be an existing absolute folder");
    const agent = body.agent ?? defaultAgent();
    if (!agent) throw new HttpError(400, "no installed agent supports chat");
    return { runKey: chats.send({ agent, text, attachments, cwd, mode: validMode(ctx, agent, body.mode), model, effort }) };
  });

  /** Switch a running chat's mode now. A chat that isn't running gets the mode with its next message. */
  r.post("/api/chat/mode", async ({ req }) => {
    const body = await jsonBody<{ sessionId?: string; mode?: unknown }>(req);
    const s = body.sessionId ? store.getSession(body.sessionId) : undefined;
    if (!s) throw new HttpError(404, "no such session");
    const mode = validMode(ctx, s.agent, body.mode);
    if (!mode) throw new HttpError(400, "unknown mode");
    return { applied: chats.setMode(s.id, mode) };
  });
  r.post("/api/chat/:id/interrupt", ({ params }) => ({ ok: chats.interrupt(params.id!) }));
  r.post("/api/chat/:id/close", ({ params }) => ({ ok: chats.close(params.id!) }));
  r.post("/api/chat/:id/compact", ({ params }) => {
    const r = chats.compact(params.id!);
    if (r === "busy") throw new HttpError(409, "Wait for the agent to finish its turn.");
    if (r === "unsupported") throw new HttpError(400, "This agent can't compact from Agenters.");
    if (r === "not running") throw new HttpError(409, "Send a message first: the chat isn't running.");
    return { ok: true };
  });
  /** The models a chat can use, with their reasoning efforts (empty: the agent doesn't let you choose). */
  r.get("/api/agents/:id/models", async ({ params }) => {
    const a = ctx.adapters.get(params.id!);
    if (!a?.chat) throw new HttpError(404, "no such agent");
    try {
      return { models: (await a.chat.models?.()) ?? [] };
    } catch (e) {
      return { models: [], error: (e as Error).message };
    }
  });
  /** Messages queued while the agent works: drop one, or send it now (stops the current turn). */
  r.delete("/api/chat/:id/queue/:qid", ({ params }) => ({ ok: chats.unqueue(params.id!, params.qid!) }));
  r.post("/api/chat/:id/queue/:qid/now", ({ params }) => ({ ok: chats.sendNow(params.id!, params.qid!) }));
}
