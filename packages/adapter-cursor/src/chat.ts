/**
 * Chat with Cursor from Agenters, through its CLI (Grok Build) in agent mode: `grok agent stdio` speaks the
 * Agent Client Protocol (JSON-RPC over stdio), driven here with the official ACP SDK. One process per chat:
 * session/new (or session/load to continue one), session/prompt per message, session/update notifications
 * for the streamed reply and tool calls, and session/request_permission when a tool needs your yes/no.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { PROTOCOL_VERSION, client, methods, ndJsonStream, type ClientConnection, type ContentBlock, type SessionUpdate } from "@agentclientprotocol/sdk";
import type { ChatAttachment, ChatCapability, ChatMessage, ChatMode, ChatRun, ChatStartOptions, ChatStreamEvent } from "@agenters/core";

/** The modes Cursor's agent offers over ACP (session/new reports them; checked against grok 2.0.9). */
export const CURSOR_MODES: ChatMode[] = [
  { id: "default", label: "Agent", description: "Works on the task; asks before acting" },
  { id: "plan", label: "Plan", description: "Plans first, changes nothing until you approve" },
  { id: "ask", label: "Ask", description: "Answers questions about the code; changes nothing" },
];

/** The grok binary: on PATH, or where its installer puts it. */
export function findGrok(): string | undefined {
  const candidates = [
    ...(process.env.PATH ?? "").split(path.delimiter).map((d) => path.join(d, "grok")),
    path.join(os.homedir(), ".local", "bin", "grok"),
    path.join(os.homedir(), ".grok", "bin", "grok"),
  ];
  return candidates.find((c) => {
    try {
      return fs.statSync(c).isFile();
    } catch {
      return false;
    }
  });
}

const textOf = (c: ContentBlock | ContentBlock[] | undefined): string =>
  (Array.isArray(c) ? c : c ? [c] : []).map((b) => (b.type === "text" ? b.text : "")).join("");

/** What a tool call showed: its text content, else its raw output. */
function resultText(update: { content?: unknown; rawOutput?: unknown }): string {
  const parts = Array.isArray(update.content)
    ? (update.content as { type?: string; content?: ContentBlock; text?: string }[]).map((c) => (c.type === "content" ? textOf(c.content) : (c.text ?? ""))).filter(Boolean)
    : [];
  if (parts.length) return parts.join("\n");
  return update.rawOutput === undefined ? "" : typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput);
}

export class CursorChatRun implements ChatRun {
  sessionId: string | undefined;
  readonly pid: number | undefined;
  private listeners = new Set<(ev: ChatStreamEvent) => void>();
  private child: ChildProcessWithoutNullStreams;
  private conn: ClientConnection;
  private ready: Promise<void>;
  private queue: Promise<void> = Promise.resolve();
  /** The reply being streamed: its id and text so far (sent as one message when it ends). */
  private reply?: { id: string; text: string; thinking: string };
  private permissions = new Map<string, (decision: "allow" | "deny") => void>();
  /** While a continued session loads, Cursor replays its history as updates; the chat already shows it. */
  private loading = false;

  constructor(bin: string, private opts: ChatStartOptions) {
    this.child = spawn(bin, ["agent", "stdio"], { cwd: opts.cwd, env: { ...process.env, ...opts.env, AGENTERS_DRIVEN: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.child.pid;
    this.child.stderr.on("data", (c: Buffer) => this.emit({ type: "stderr", text: c.toString("utf8") }));
    this.child.on("exit", (code) => this.emit({ type: "exit", code }));
    this.child.on("error", (e) => this.emit({ type: "stderr", text: e.message }));

    const app = client({ name: "agenters" })
      .onNotification(methods.client.session.update, ({ params }) => this.onUpdate(params.update))
      .onRequest(methods.client.session.requestPermission, async ({ params }) => {
        this.flush();
        const requestId = crypto.randomUUID();
        const call = params.toolCall;
        const decision = await new Promise<"allow" | "deny">((resolve) => {
          this.permissions.set(requestId, resolve);
          this.emit({ type: "permission", requestId, tool: call.title ?? call.kind ?? "Tool", summary: call.title ?? "Run a tool", input: call.rawInput });
        });
        const option = params.options.find((o) => o.kind === (decision === "allow" ? "allow_once" : "reject_once")) ?? params.options.find((o) => o.kind.startsWith(decision === "allow" ? "allow" : "reject"));
        return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
      });
    this.conn = app.connect(ndJsonStream(Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>));
    this.ready = this.open();
    this.ready.catch((e: Error) => this.emit({ type: "turn_end", ok: false, error: `Cursor didn't start: ${e.message}` }));
    if (opts.prompt) this.send(opts.prompt, opts.attachments);
  }

  private async open() {
    const agent = this.conn.agent;
    await agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
    this.loading = !!this.opts.resumeSessionId;
    const res = this.opts.resumeSessionId
      ? await agent.request(methods.agent.session.load, { sessionId: this.opts.resumeSessionId, cwd: this.opts.cwd, mcpServers: [] }).then((r) => ({ ...r, sessionId: this.opts.resumeSessionId! }))
      : await agent.request(methods.agent.session.new, { cwd: this.opts.cwd, mcpServers: [] });
    this.loading = false;
    this.sessionId = res.sessionId;
    this.emit({ type: "started", sessionId: res.sessionId, cwd: this.opts.cwd });
    const current = res.modes?.currentModeId;
    if (this.opts.permissionMode && this.opts.permissionMode !== current) await this.applyMode(this.opts.permissionMode);
    else if (current) this.emit({ type: "mode", mode: current });
  }

  private onUpdate(u: SessionUpdate) {
    if (this.loading) return;
    switch (u.sessionUpdate) {
      case "agent_message_chunk": {
        const text = textOf(u.content);
        if (!text) return;
        this.reply ??= { id: crypto.randomUUID(), text: "", thinking: "" };
        this.reply.text += text;
        this.emit({ type: "delta", messageId: this.reply.id, text });
        return;
      }
      case "agent_thought_chunk":
        this.reply ??= { id: crypto.randomUUID(), text: "", thinking: "" };
        this.reply.thinking += textOf(u.content);
        return;
      case "tool_call":
        this.flush();
        this.message("assistant", [{ type: "tool_use", id: u.toolCallId, name: u.title || u.kind || "Tool", input: u.rawInput ?? {} }]);
        if (u.status === "completed" || u.status === "failed") this.message("user", [{ type: "tool_result", toolUseId: u.toolCallId, content: resultText(u), isError: u.status === "failed" }]);
        return;
      case "tool_call_update":
        if (u.status === "completed" || u.status === "failed") this.message("user", [{ type: "tool_result", toolUseId: u.toolCallId, content: resultText(u), isError: u.status === "failed" }]);
        return;
      case "current_mode_update":
        this.emit({ type: "mode", mode: u.currentModeId });
        return;
    }
  }

  private message(role: ChatMessage["role"], blocks: ChatMessage["blocks"], id: string = crypto.randomUUID()) {
    this.emit({ type: "message", message: { id, role, ts: new Date().toISOString(), blocks } });
  }

  /** Send the reply streamed so far as one message. */
  private flush() {
    const r = this.reply;
    this.reply = undefined;
    if (!r || (!r.text && !r.thinking)) return;
    this.message("assistant", [...(r.thinking ? [{ type: "thinking" as const, text: r.thinking }] : []), ...(r.text ? [{ type: "text" as const, text: r.text }] : [])], r.id);
  }

  send(text: string, attachments: ChatAttachment[] = []) {
    // One prompt at a time, in order: ACP answers session/prompt when the turn ends.
    this.queue = this.queue.then(async () => {
      try {
        await this.ready;
        const prompt: ContentBlock[] = [...attachments.map((a): ContentBlock => ({ type: "image", data: a.data, mimeType: a.mediaType })), { type: "text", text }];
        const started = Date.now();
        const r = await this.conn.agent.request(methods.agent.session.prompt, { sessionId: this.sessionId!, prompt });
        this.flush();
        this.emit({ type: "turn_end", ok: r.stopReason === "end_turn" || r.stopReason === "cancelled", error: r.stopReason === "refusal" ? "Cursor declined to continue." : undefined, durationMs: Date.now() - started });
      } catch (e) {
        this.flush();
        this.emit({ type: "turn_end", ok: false, error: (e as Error).message });
      }
    });
  }

  answerPermission(requestId: string, decision: "allow" | "deny") {
    this.permissions.get(requestId)?.(decision);
    this.permissions.delete(requestId);
  }

  setMode(mode: string) {
    void this.ready.then(() => this.applyMode(mode));
  }

  private async applyMode(mode: string) {
    try {
      await this.conn.agent.request(methods.agent.session.setMode, { sessionId: this.sessionId!, modeId: mode });
      this.emit({ type: "mode", mode });
    } catch (e) {
      this.emit({ type: "mode", error: (e as Error).message });
    }
  }

  interrupt() {
    for (const [id, answer] of this.permissions) (answer("deny"), this.permissions.delete(id));
    if (this.sessionId) void this.conn.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId }).catch(() => {});
  }

  close() {
    this.conn.close();
    this.child.kill();
  }

  on(listener: (ev: ChatStreamEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private emit(ev: ChatStreamEvent) {
    for (const l of this.listeners) l(ev);
  }
}

export const cursorChat: ChatCapability = {
  modes: CURSOR_MODES,
  available() {
    const bin = findGrok();
    return bin ? { ok: true, command: bin } : { ok: false, reason: "Cursor's CLI isn't installed. Install it with: curl -fsSL https://grok.com/product/build/install.sh | bash" };
  },
  start(opts) {
    const bin = findGrok();
    if (!bin) throw new Error("Cursor's CLI (grok) isn't installed.");
    return new CursorChatRun(bin, opts);
  },
};
