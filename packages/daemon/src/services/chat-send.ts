/** Sending a message to a chat, shared by the chat API and automation (auto-fix). */
import fs from "node:fs";
import type { ChatAttachment, SessionRow } from "@agenters/core";
import type { DaemonContext } from "../context.js";
import { HttpError } from "../http.js";

/** A mode the agent offers, or undefined (so a bad value from a client never reaches the agent's command line). */
export function validMode(ctx: Pick<DaemonContext, "adapters">, agent: string, mode: unknown): string | undefined {
  return typeof mode === "string" && ctx.adapters.get(agent)?.chat?.modes?.some((m) => m.id === mode) ? mode : undefined;
}

/** First installed agent that can chat. */
export function defaultChatAgent(ctx: Pick<DaemonContext, "adapters">): string | undefined {
  return [...ctx.adapters.values()].find((a) => a.chat)?.id;
}

/**
 * Continue an existing chat. A chat open in a terminal can't be driven from here. A chat from a variant whose
 * copy is gone (converged or discarded) reopens the variant and continues there, same conversation.
 */
export async function sendToSession(ctx: Pick<DaemonContext, "chats" | "live" | "variants" | "drivenSessions" | "adapters">, s: SessionRow, text: string, opts: { attachments?: ChatAttachment[]; allowTools?: string[]; mode?: string; model?: string; effort?: string } = {}): Promise<{ runKey: string; sessionId: string }> {
  const { chats } = ctx;
  if (s.kind !== "session") throw new HttpError(400, "open the parent session to chat");
  if (!chats.find(s.id)) {
    const live = ctx.live.forSession(s);
    if (live) throw new HttpError(409, "This chat is open in a terminal.", { live: { pid: live.pid } });
  }
  if (!s.cwd) throw new HttpError(400, "session has no working directory");
  let cwd = s.cwd;
  let message = text;
  const variant = ctx.variants.forPath(s.cwd);
  if (variant && !chats.find(s.id) && !fs.existsSync(s.cwd)) {
    const v = await ctx.variants.reopen(variant.id);
    cwd = v.path;
    message = `[Agenters: this conversation continues in a fresh copy of the project at ${v.path}, on branch ${v.branch}. Paths earlier in this conversation pointed to a copy that no longer exists; use this folder now.]\n\n${text}`;
  }
  const runKey = chats.send({ agent: s.agent, text: message, attachments: opts.attachments, cwd, rowId: s.id, resumeExternalId: s.external_id, allowTools: opts.allowTools, mode: validMode(ctx, s.agent, opts.mode), model: opts.model, effort: opts.effort });
  ctx.drivenSessions.add(s.id);
  return { runKey, sessionId: s.id };
}
