/**
 * Chat with Codex from Agenters through `codex app-server`. One process per chat: thread/start (or
 * thread/resume to continue one), turn/start per message. Codex streams item/* notifications (the reply as
 * deltas, commands, file changes) and ends each turn with turn/completed. When a command or a file change
 * needs your yes/no, it asks with a request that waits for the answer.
 */
import crypto from "node:crypto";
import type { AgentAsk, AskField, AskReply, ChatAttachment, ChatModel, ChatTodo, ChatCapability, ChatMessage, ChatMode, ChatRun, ChatStartOptions, ChatStreamEvent } from "@agenters/core";
import { AppServer, findCodex } from "./appserver.js";

type Json = Record<string, unknown>;

/** Codex's approval presets: how far it may go on its own (its /approvals). */
export const CODEX_MODES: ChatMode[] = [
  { id: "auto", label: "Auto", description: "Works in this folder; asks before going outside it or online" },
  { id: "read-only", label: "Read only", description: "Reads and answers; asks before changing anything" },
  { id: "full-access", label: "Full access", description: "No sandbox and no questions. Use with care" },
];

/** The thread settings and per-turn policy for a mode. */
export function modeSettings(mode: string | undefined) {
  switch (mode) {
    case "read-only":
      return { approvalPolicy: "on-request", sandbox: "read-only", sandboxPolicy: { type: "readOnly", networkAccess: false } };
    case "full-access":
      return { approvalPolicy: "never", sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" } };
    default:
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        sandboxPolicy: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
      };
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** A thread item as the tool call Agenters shows: name and input. Undefined for items that aren't tools. */
export function toolOf(item: Json): { name: string; input: unknown } | undefined {
  switch (item.type) {
    case "commandExecution":
      return { name: "Bash", input: { command: item.command, cwd: item.cwd } };
    case "fileChange": {
      const files = Array.isArray(item.changes) ? (item.changes as Json[]).map((c) => String(c.path)) : [];
      return { name: "Edit", input: { file_path: files[0], files } };
    }
    case "mcpToolCall":
      return { name: `mcp__${str(item.server) ?? "mcp"}__${str(item.tool) ?? "tool"}`, input: item.arguments ?? {} };
    case "dynamicToolCall":
      return { name: str(item.tool) ?? "Tool", input: item.arguments ?? {} };
    case "webSearch":
      return { name: "WebSearch", input: { query: item.query } };
    default:
      return undefined;
  }
}

/** What a finished tool item showed, and whether it failed. */
export function resultOf(item: Json): { content: string; isError: boolean } {
  const failed = item.status === "failed" || item.status === "declined";
  switch (item.type) {
    case "commandExecution":
      return { content: str(item.aggregatedOutput) ?? "", isError: failed || (typeof item.exitCode === "number" && item.exitCode !== 0) };
    case "fileChange":
      return { content: Array.isArray(item.changes) ? (item.changes as Json[]).map((c) => str(c.diff) ?? String(c.path)).join("\n") : "", isError: failed };
    case "mcpToolCall": {
      const err = str((item.error as Json | null)?.message);
      return { content: err ?? JSON.stringify((item.result as Json | null)?.content ?? ""), isError: !!err || failed };
    }
    case "dynamicToolCall":
      return { content: JSON.stringify(item.contentItems ?? ""), isError: item.success === false || failed };
    default:
      return { content: "", isError: failed };
  }
}

export class CodexChatRun implements ChatRun {
  sessionId: string | undefined;
  private listeners = new Set<(ev: ChatStreamEvent) => void>();
  private server?: AppServer;
  private ready: Promise<void>;
  private queue: Promise<void> = Promise.resolve();
  private mode: string;
  /** The turn in progress, and how to end the wait for it. */
  private turn?: { id?: string; started: number; done: (ev: { ok: boolean; error?: string }) => void };
  private permissions = new Map<string, (decision: "allow" | "deny", reply?: AskReply) => void>();
  /** The reply being streamed, per item id (its text so far). */
  private replies = new Map<string, string>();

  /** Applied per turn: Codex takes the model and effort with each turn/start. */
  private model: string | undefined;
  private effort: string | undefined;

  constructor(bin: string, private opts: ChatStartOptions, version = "1") {
    this.model = opts.model && opts.model !== "default" ? opts.model : undefined;
    this.effort = opts.effort;
    this.mode = opts.permissionMode && CODEX_MODES.some((m) => m.id === opts.permissionMode) ? opts.permissionMode : "auto";
    this.ready = this.open(bin, version);
    this.ready.catch((e: Error) => this.emit({ type: "turn_end", ok: false, error: `Codex didn't start: ${e.message}` }));
    if (opts.prompt) this.send(opts.prompt, opts.attachments);
  }

  /** The process Agenters started for this chat; undefined when it joined Codex's shared server. */
  get pid() {
    return this.server?.child?.pid;
  }

  private async open(bin: string, version: string) {
    const server = (this.server = await AppServer.open(bin, { cwd: this.opts.cwd, env: { ...this.opts.env, AGENTERS_DRIVEN: "1" } }));
    server.child?.stderr.on("data", (c: Buffer) => this.emit({ type: "stderr", text: c.toString("utf8") }));
    server.onClose = () => {
      this.turn?.done({ ok: false, error: "Codex stopped." });
      this.emit({ type: "exit", code: server.child?.exitCode ?? null });
    };
    server.onNotification = (m, p) => this.onNotification(m, p);
    server.onRequest = (m, p) => this.onRequest(m, p);
    await server.initialize(version);
    const { approvalPolicy, sandbox } = modeSettings(this.mode);
    const common = { cwd: this.opts.cwd, approvalPolicy, sandbox, ...(this.model ? { model: this.model } : {}) };
    const res = this.opts.resumeSessionId
      ? await this.server!.request<{ thread: { id: string }; model?: string }>("thread/resume", { threadId: this.opts.resumeSessionId, ...common, excludeTurns: true })
      : await this.server!.request<{ thread: { id: string }; model?: string }>("thread/start", common);
    this.sessionId = res.thread.id;
    this.emit({ type: "started", sessionId: res.thread.id, cwd: this.opts.cwd, model: res.model });
    this.emit({ type: "mode", mode: this.mode });
  }

  private onNotification(method: string, p: Json) {
    if (p.threadId && p.threadId !== this.sessionId) return; // another chat (a subagent's, or the shared server's others)
    const item = p.item as Json | undefined;
    switch (method) {
      case "turn/started":
        if (this.turn) this.turn.id = str((p.turn as Json | undefined)?.id);
        return;
      case "thread/tokenUsage/updated": {
        const u = p.tokenUsage as { last?: { totalTokens?: number }; modelContextWindow?: number | null } | undefined;
        this.emit({ type: "usage", usage: { contextTokens: u?.last?.totalTokens, contextWindow: u?.modelContextWindow ?? undefined } });
        return;
      }
      case "turn/plan/updated":
        this.emit({ type: "todos", todos: codexTodos(p.plan) });
        return;
      case "item/agentMessage/delta": {
        const id = String(p.itemId);
        this.replies.set(id, (this.replies.get(id) ?? "") + String(p.delta ?? ""));
        this.emit({ type: "delta", messageId: id, text: String(p.delta ?? "") });
        return;
      }
      case "item/started": {
        const t = item && toolOf(item);
        if (t) this.message("assistant", [{ type: "tool_use", id: String(item!.id), name: t.name, input: t.input }]);
        return;
      }
      case "item/completed": {
        if (!item) return;
        const id = String(item.id);
        if (item.type === "agentMessage") {
          const text = str(item.text) ?? this.replies.get(id) ?? "";
          this.replies.delete(id);
          if (text) this.message("assistant", [{ type: "text", text }], id);
        } else if (item.type === "reasoning") {
          const text = [...((item.summary as string[]) ?? []), ...((item.content as string[]) ?? [])].join("\n\n");
          if (text) this.message("assistant", [{ type: "thinking", text }], id);
        } else if (toolOf(item)) {
          const r = resultOf(item);
          this.message("user", [{ type: "tool_result", toolUseId: id, content: r.content, isError: r.isError }]);
        }
        return;
      }
      case "turn/completed": {
        const turn = (p.turn ?? {}) as Json;
        const error = str((turn.error as Json | null)?.message);
        this.turn?.done({ ok: turn.status === "completed" || turn.status === "interrupted", error: error ?? (turn.status === "failed" ? "Codex couldn't finish." : undefined) });
        return;
      }
      case "error":
        if (p.willRetry === false) this.emit({ type: "stderr", text: str((p.error as Json | undefined)?.message) ?? "Codex reported an error." });
        return;
    }
  }

  /** Codex asks before acting: a command, a file change, or more permissions. Waits for Approve / Deny. */
  private async onRequest(method: string, p: Json): Promise<unknown> {
    // On the shared server, another chat's question is for whoever has that chat open: never answer it.
    const thread = p.threadId ?? p.conversationId;
    if (thread && thread !== this.sessionId) return new Promise(() => {});
    const ask = (tool: string, summary: string, input: unknown) => askFull(tool, summary, input).then((a) => a.decision);
    const askFull = (tool: string, summary: string, input: unknown, card?: AgentAsk) =>
      new Promise<{ decision: "allow" | "deny"; reply?: AskReply }>((resolve) => {
        const requestId = crypto.randomUUID();
        this.permissions.set(requestId, (decision, reply) => resolve({ decision, reply }));
        this.emit({ type: "permission", requestId, tool, summary, input, ask: card });
      });
    switch (method) {
      case "item/commandExecution/requestApproval": {
        const d = await ask("Bash", str(p.command) ?? str(p.reason) ?? "Run a command", { command: p.command, cwd: p.cwd, reason: p.reason });
        return { decision: d === "allow" ? "accept" : "decline" };
      }
      case "item/fileChange/requestApproval": {
        const d = await ask("Edit", str(p.reason) ?? "Change files", { reason: p.reason, grantRoot: p.grantRoot });
        return { decision: d === "allow" ? "accept" : "decline" };
      }
      case "item/permissions/requestApproval": {
        const d = await ask("Permissions", str(p.reason) ?? "More access", p.permissions);
        return { permissions: d === "allow" ? (p.permissions ?? {}) : {}, scope: "turn" };
      }
      // The older names of the same two questions.
      case "execCommandApproval": {
        const cmd = Array.isArray(p.command) ? (p.command as string[]).join(" ") : "";
        const d = await ask("Bash", cmd || "Run a command", { command: cmd, cwd: p.cwd, reason: p.reason });
        return { decision: d === "allow" ? "approved" : { denied: { rejection: "Denied from Agenters" } } };
      }
      case "applyPatchApproval": {
        const d = await ask("Edit", str(p.reason) ?? "Change files", { files: Object.keys((p.fileChanges as Json) ?? {}) });
        return { decision: d === "allow" ? "approved" : { denied: { rejection: "Denied from Agenters" } } };
      }
      case "item/tool/requestUserInput": {
        const card = codexQuestions(p);
        if (!card) return { answers: {} };
        const a = await askFull("Question", card.questions[0]!.question, p.questions, card);
        const answers = a.decision === "allow" ? a.reply?.answers ?? {} : {};
        return { answers: Object.fromEntries(Object.entries(answers).map(([id, list]) => [id, { answers: list }])) };
      }
      case "mcpServer/elicitation/request": {
        const card = elicitationAsk(p);
        if (!card) return { action: "decline", content: null, _meta: null };
        const a = await askFull(`MCP: ${str(p.serverName) ?? "server"}`, card.message, p, card);
        if (a.decision !== "allow") return { action: "decline", content: null, _meta: null };
        return { action: "accept", content: card.kind === "form" ? (a.reply?.values ?? {}) : null, _meta: null };
      }
      default:
        throw new Error(`${method} isn't supported by Agenters`);
    }
  }

  private message(role: ChatMessage["role"], blocks: ChatMessage["blocks"], id: string = crypto.randomUUID()) {
    this.emit({ type: "message", message: { id, role, ts: new Date().toISOString(), blocks } });
  }

  send(text: string, attachments: ChatAttachment[] = []) {
    // One turn at a time, in order: each waits for the previous turn/completed.
    this.queue = this.queue.then(async () => {
      try {
        await this.ready;
        const started = Date.now();
        const ended = new Promise<{ ok: boolean; error?: string }>((done) => (this.turn = { started, done }));
        const { approvalPolicy, sandboxPolicy } = modeSettings(this.mode);
        const input = [
          ...attachments.map((a) => ({ type: "image", url: `data:${a.mediaType};base64,${a.data}` })),
          { type: "text", text, text_elements: [] },
        ];
        const res = await this.server!.request<{ turn?: { id?: string } }>("turn/start", {
          threadId: this.sessionId,
          input,
          approvalPolicy,
          sandboxPolicy,
          ...(this.model ? { model: this.model } : {}),
          ...(this.effort ? { effort: this.effort } : {}),
        });
        if (this.turn && !this.turn.id) this.turn.id = res.turn?.id;
        const r = await ended;
        this.emit({ type: "turn_end", ok: r.ok, error: r.error, durationMs: Date.now() - started });
      } catch (e) {
        this.emit({ type: "turn_end", ok: false, error: (e as Error).message });
      } finally {
        this.turn = undefined;
      }
    });
  }

  answerPermission(requestId: string, decision: "allow" | "deny", _message?: string, reply?: AskReply) {
    this.permissions.get(requestId)?.(decision, reply);
    this.permissions.delete(requestId);
  }

  /** From the next message on: Codex takes the model and effort per turn. */
  setModel(model: string | undefined, effort: string | undefined): boolean {
    this.model = model && model !== "default" ? model : undefined;
    this.effort = effort;
    return true;
  }

  /** Codex's own compaction of the thread. */
  compact() {
    void this.ready.then(() => this.server!.request("thread/compact/start", { threadId: this.sessionId })).catch((e: Error) => this.emit({ type: "stderr", text: `Couldn't compact: ${e.message}` }));
  }

  /** Takes effect from the next message (Codex applies the policy per turn). */
  setMode(mode: string) {
    if (!CODEX_MODES.some((m) => m.id === mode)) return this.emit({ type: "mode", error: `Codex has no "${mode}" mode.` });
    this.mode = mode;
    this.emit({ type: "mode", mode });
  }

  interrupt() {
    for (const [id, answer] of this.permissions) (answer("deny"), this.permissions.delete(id));
    if (this.sessionId && this.turn?.id) void this.server!.request("turn/interrupt", { threadId: this.sessionId, turnId: this.turn.id }).catch(() => {});
  }

  close() {
    // Leaving the shared server: stop following this chat there first (the terminal keeps it open).
    const s = this.server;
    if (s && !s.child && this.sessionId) void s.request("thread/unsubscribe", { threadId: this.sessionId }).catch(() => {}).finally(() => s.close());
    else s?.close();
  }

  on(listener: (ev: ChatStreamEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private emit(ev: ChatStreamEvent) {
    for (const l of this.listeners) l(ev);
  }
}

export const codexChat: ChatCapability = {
  modes: CODEX_MODES,
  models: () => listCodexModels(),
  available() {
    const bin = findCodex();
    return bin ? { ok: true, command: bin } : { ok: false, reason: "Codex isn't installed. Install it with: npm i -g @openai/codex" };
  },
  start(opts) {
    const bin = findCodex();
    if (!bin) throw new Error("Codex isn't installed.");
    return new CodexChatRun(bin, opts);
  },
};

/** Codex's request_user_input: questions with options (or free text, or a secret). */
export function codexQuestions(p: Json): Extract<AgentAsk, { kind: "questions" }> | undefined {
  const qs = Array.isArray(p.questions) ? (p.questions as Json[]) : [];
  const questions = qs.flatMap((q) =>
    typeof q.id === "string" && typeof q.question === "string"
      ? [{
          id: q.id,
          question: q.question,
          header: str(q.header),
          allowOther: q.isOther === true || !Array.isArray(q.options),
          secret: q.isSecret === true,
          options: (Array.isArray(q.options) ? (q.options as Json[]) : []).flatMap((o) => (typeof o.label === "string" ? [{ label: o.label, description: str(o.description) }] : [])),
        }]
      : [],
  );
  return questions.length ? { kind: "questions", questions } : undefined;
}

/** An MCP server's elicitation: a flat form (MCP's requestedSchema) or a URL to visit. */
export function elicitationAsk(p: Json): Extract<AgentAsk, { kind: "form" | "url" }> | undefined {
  const source = str(p.serverName);
  const message = str(p.message) ?? "The server needs some input.";
  if (p.mode === "url" && typeof p.url === "string") return { kind: "url", source, message, url: p.url };
  const schema = p.requestedSchema as Json | undefined;
  const props = schema && typeof schema.properties === "object" ? (schema.properties as Record<string, Json>) : undefined;
  if (!props) return undefined;
  const required = new Set(Array.isArray(schema!.required) ? (schema!.required as string[]) : []);
  const fields = Object.entries(props).map(([key, s]): AskField => {
    const base = { key, label: str(s.title) ?? key, description: str(s.description), required: required.has(key), default: s.default as AskField["default"] };
    const opts = (list: Json[] | undefined) => list?.map((o) => ({ value: String(o.const), label: str(o.title) ?? String(o.const) }));
    const items = s.items as Json | undefined;
    if (s.type === "array") return { ...base, kind: "choices", options: opts(items?.anyOf as Json[]) ?? (items?.enum as string[] | undefined)?.map((v) => ({ value: v, label: v })) ?? [] };
    if (Array.isArray(s.oneOf)) return { ...base, kind: "choice", options: opts(s.oneOf as Json[]) };
    if (Array.isArray(s.enum)) return { ...base, kind: "choice", options: (s.enum as string[]).map((v, i) => ({ value: v, label: (s.enumNames as string[] | undefined)?.[i] ?? v })) };
    if (s.type === "boolean") return { ...base, kind: "boolean" };
    if (s.type === "number" || s.type === "integer") return { ...base, kind: "number" };
    return { ...base, kind: "text" };
  });
  return { kind: "form", source, message, fields };
}

/** Codex's plan steps as a task list. */
export function codexTodos(plan: unknown): ChatTodo[] {
  return (Array.isArray(plan) ? (plan as Json[]) : []).flatMap((s) =>
    typeof s.step === "string" ? [{ text: s.step, status: s.status === "completed" ? "completed" : s.status === "inProgress" ? "in_progress" : "pending" } as ChatTodo] : [],
  );
}

let modelCache: { at: number; models: ChatModel[] } | undefined;

/** The models this Codex account can use (model/list), with their reasoning efforts. Cached for 10 minutes. */
export async function listCodexModels(timeoutMs = 15_000): Promise<ChatModel[]> {
  if (modelCache && Date.now() - modelCache.at < 10 * 60_000) return modelCache.models;
  const bin = findCodex();
  if (!bin) return [];
  const server = await AppServer.open(bin);
  const timer = setTimeout(() => server.close(), timeoutMs);
  try {
    await server.initialize("1");
    const res = await server.request<{ data?: Json[] }>("model/list", {});
    const models: ChatModel[] = [
      { id: "default", label: "Default", description: "Codex's default model." },
      ...(res.data ?? [])
        .filter((m) => m.hidden !== true && typeof m.id === "string")
        .map((m) => ({
          id: String(m.model ?? m.id),
          label: str(m.displayName) ?? String(m.id),
          description: str(m.description),
          efforts: Array.isArray(m.supportedReasoningEfforts) ? (m.supportedReasoningEfforts as Json[]).flatMap((e) => (typeof e.reasoningEffort === "string" ? [e.reasoningEffort] : [])) : undefined,
          defaultEffort: str(m.defaultReasoningEffort),
        })),
    ];
    modelCache = { at: Date.now(), models };
    return models;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}
