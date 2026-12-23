/**
 * Drives Claude Code headless: `claude -p --input-format stream-json --output-format stream-json --verbose`.
 * Flags per https://code.claude.com/docs/en/cli-reference and /headless. One process handles many turns:
 * each user message is one JSON line on stdin; each turn ends with a `result` line.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentAsk, AskQuestion, AskReply, ChatAttachment, ChatModel, ChatTodo, ChatCapability, ChatMode, ChatRun, ChatStartOptions, ChatStreamEvent, ScoutRunOptions } from "@agenters/core";
import { homeDir, platform } from "@agenters/core";
import { toBlocks } from "./history.js";
import { summarizeTool } from "./normalize.js";

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

export function findClaude(): string | undefined {
  return process.env.AGENTERS_CLAUDE_BIN || platform.findExecutable("claude", [path.join(homeDir(), ".claude", "local")]);
}

const STREAM_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];

function chatArgs(opts: ChatStartOptions): string[] {
  // `--permission-prompt-tool stdio`: when a tool needs permission, Claude Code sends a `control_request`
  // (subtype can_use_tool) on stdout and waits for our `control_response` on stdin, so the user can
  // answer in Agenters. Without it, print mode denies anything that would prompt. This is the protocol
  // the Agent SDK uses; it isn't documented for direct use, so the parsing below is defensive.
  const args = [...STREAM_ARGS, "--permission-prompt-tool", "stdio"];
  if (opts.resumeSessionId) args.push("--resume", opts.resumeSessionId);
  if (opts.model && opts.model !== "default") args.push("--model", opts.model);
  if (opts.effort) args.push("--effort", opts.effort);
  if (opts.permissionMode && opts.permissionMode !== "default") args.push("--permission-mode", opts.permissionMode);
  return args;
}

/**
 * Claude Code's permission modes offered in Agenters (Shift+Tab in its terminal UI). Left out on purpose:
 * bypassPermissions (skips every check, including Agenters' approvals) and dontAsk (for scripts).
 */
export const CLAUDE_MODES: ChatMode[] = [
  { id: "default", label: "Ask", description: "Asks before editing files and running commands." },
  { id: "acceptEdits", label: "Accept edits", description: "Edits files without asking; commands still ask." },
  { id: "plan", label: "Plan", description: "Reads and plans only; changes nothing until you approve the plan." },
  { id: "auto", label: "Auto", description: "Claude Code approves safe actions itself and asks about risky ones." },
];

/** Claude Code's model aliases (`claude --help`, v2.1), each following the latest of its family: the fallback list. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const CLAUDE_MODELS: ChatModel[] = [
  { id: "default", label: "Default", description: "Your plan's default model." },
  { id: "fable", label: "Fable", description: "The most capable model.", efforts: EFFORTS },
  { id: "opus", label: "Opus", description: "Strong all-round, for complex work.", efforts: EFFORTS },
  { id: "sonnet", label: "Sonnet", description: "Fast and capable.", efforts: EFFORTS },
  { id: "haiku", label: "Haiku", description: "Fastest, for simple tasks." },
];

let modelCache: { at: number; models: Promise<ChatModel[]> } | undefined;

/**
 * The models Claude Code offers this account, as its /model picker lists them (aliases first, then "More
 * models" such as older versions). Asked of a throwaway `claude` with the stream-json `initialize` request:
 * no prompt, nothing saved, no user settings (so no hooks fire). Cached 10 minutes; the aliases if it fails.
 */
export function listClaudeModels(timeoutMs = 20_000): Promise<ChatModel[]> {
  if (modelCache && Date.now() - modelCache.at < 10 * 60_000) return modelCache.models;
  const models = askClaudeModels(timeoutMs).then((m) => (m.length ? m : (modelCache = undefined, CLAUDE_MODELS)));
  modelCache = { at: Date.now(), models };
  return models;
}

function askClaudeModels(timeoutMs: number): Promise<ChatModel[]> {
  const bin = findClaude();
  if (!bin) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = spawn(bin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", ""], {
      cwd: os.tmpdir(),
      env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const done = (m: ChatModel[]) => (clearTimeout(timer), child.kill(), resolve(m));
    const timer = setTimeout(() => done([]), timeoutMs);
    child.on("error", () => done([]));
    child.on("exit", () => done([]));
    let buf = "";
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const o = JSON.parse(line) as { type?: string; response?: { request_id?: string; response?: { models?: unknown } } };
          if (o.type === "control_response" && o.response?.request_id === "models") done(claudeModelsFrom(o.response.response?.models));
        } catch {
          /* not JSON */
        }
      }
    });
    child.stdin.write(JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } }) + "\n");
  });
}

/** The `models` of Claude Code's initialize response as ChatModels. */
export function claudeModelsFrom(raw: unknown): ChatModel[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((m: Record<string, unknown>) => {
    if (typeof m?.value !== "string" || typeof m.displayName !== "string") return [];
    const efforts = m.supportsEffort === true && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is string => typeof e === "string") : undefined;
    return [{ id: m.value, label: m.displayName, description: typeof m.description === "string" ? m.description : undefined, efforts: efforts?.length ? efforts : undefined, more: m.overflow === true || undefined }];
  });
}

/** Built-in tools a scout gets: read and search files, nothing else. */
export const SCOUT_TOOLS = ["Read", "Grep", "Glob"];
const MCP_TOOL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Read-only, memoryless run (flags per `claude --help`, v2.1):
 * - `--tools Read,Grep,Glob`: no Edit/Write/Bash/Web tools exist in the session at all.
 * - `--restricted`: ignores user/project/local settings files (their allow rules, hooks and MCP servers), keeps
 *   file tools inside the working directory, and refuses bypassPermissions.
 * - `--strict-mcp-config --mcp-config <file>`: only the scout's connector.
 * - `--allowedTools mcp__scout__<tool>` for the tools the user allowed, and `--permission-prompts none` so anything
 *   else that would need permission is denied without asking.
 * - `--no-session-persistence` and CLAUDE_CODE_DISABLE_AUTO_MEMORY=1: nothing saved, nothing remembered.
 * The project's CLAUDE.md still loads: that's the repo context a scout should have.
 */
export function scoutArgs(opts: ScoutRunOptions): string[] {
  const args = [...STREAM_ARGS, "--tools", SCOUT_TOOLS.join(","), "--restricted", "--strict-mcp-config", "--permission-prompts", "none", "--no-session-persistence"];
  args.push("--mcp-config", opts.mcpConfigFile ?? JSON.stringify({ mcpServers: {} }));
  const allowed = opts.allowedTools.filter((t) => MCP_TOOL_RE.test(t)).map((t) => `mcp__scout__${t}`);
  if (allowed.length) args.push("--allowedTools", allowed.join(","));
  if (opts.model) args.push("--model", opts.model);
  args.push("--append-system-prompt", opts.instructions);
  return args;
}

/** TodoWrite's list ({ todos: [{ content, status }] }). */
export function todosOf(input: unknown): ChatTodo[] {
  const list = (input as { todos?: unknown } | undefined)?.todos;
  return (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).flatMap((t) =>
    typeof t.content === "string" ? [{ text: t.content, status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending" } as ChatTodo] : [],
  );
}

/** Claude's tools that need answers rather than a yes/no: its questions, and a plan to approve. */
export function claudeAsk(tool: string, input: Record<string, unknown>): AgentAsk | undefined {
  if (tool === "ExitPlanMode") return { kind: "plan", plan: typeof input.plan === "string" ? input.plan : "" };
  if (tool !== "AskUserQuestion" || !Array.isArray(input.questions)) return undefined;
  const questions = (input.questions as Record<string, unknown>[]).flatMap((q): AskQuestion[] =>
    typeof q.question === "string"
      ? [{
          id: q.question,
          question: q.question,
          header: typeof q.header === "string" ? q.header : undefined,
          multiSelect: q.multiSelect === true,
          allowOther: true, // Claude Code always offers "Other"
          options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).flatMap((o) => (typeof o.label === "string" ? [{ label: o.label, description: typeof o.description === "string" ? o.description : undefined }] : [])),
        }]
      : [],
  );
  return questions.length ? { kind: "questions", questions } : undefined;
}

class ClaudeChatRun implements ChatRun {
  sessionId: string | undefined;
  private proc: ChildProcessWithoutNullStreams | undefined;
  private listeners = new Set<(ev: ChatStreamEvent) => void>();
  private buf = "";
  private apiMessageId = "";
  private announced = false;

  constructor(bin: string, opts: ChatStartOptions, args: string[] = chatArgs(opts)) {
    this.sessionId = opts.resumeSessionId;
    this.effort = opts.effort;
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, AGENTERS_DRIVEN: "1" };
    delete env.ELECTRON_RUN_AS_NODE; // the desktop app's runtime flag must not leak into Claude Code
    delete env.AGENTERS_UI_DIR; // daemon-internal settings; the agent and its tools don't need them
    delete env.AGENTERS_HOOK_SOURCE;
    // Defer so callers can subscribe before the first events.
    queueMicrotask(() => {
      if (!fs.existsSync(opts.cwd)) {
        this.emit({ type: "stderr", text: `Folder does not exist: ${opts.cwd}` });
        this.emit({ type: "exit", code: 1 });
        return;
      }
      this.proc = spawn(bin, args, { cwd: opts.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      this.proc.stdout.setEncoding("utf8");
      this.proc.stdout.on("data", (c: string) => this.onData(c));
      this.proc.stderr.setEncoding("utf8");
      this.proc.stderr.on("data", (c: string) => this.emit({ type: "stderr", text: c }));
      this.proc.on("error", (e) => this.emit({ type: "stderr", text: e.message }));
      this.proc.on("exit", (code) => this.emit({ type: "exit", code }));
      if (opts.prompt || opts.attachments?.length) this.send(opts.prompt ?? "", opts.attachments);
    });
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  on(listener: (ev: ChatStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(ev: ChatStreamEvent) {
    for (const l of this.listeners) l(ev);
  }

  send(text: string, attachments: ChatAttachment[] = []): void {
    if (!this.proc || this.proc.exitCode !== null) return;
    // Plain string for text-only turns; Messages-API content blocks when images are attached.
    const content = attachments.length
      ? [
          ...attachments.map((a) => ({ type: "image", source: { type: "base64", media_type: a.mediaType, data: a.data } })),
          ...(text ? [{ type: "text", text }] : []),
        ]
      : text;
    this.proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null }) + "\n");
  }

  private permissionInputs = new Map<string, unknown>();

  answerPermission(requestId: string, decision: "allow" | "deny", message?: string, reply?: AskReply): void {
    if (!this.proc || this.proc.exitCode !== null) return;
    const input = (this.permissionInputs.get(requestId) ?? {}) as Record<string, unknown>;
    this.permissionInputs.delete(requestId);
    // AskUserQuestion takes its answers in the tool input: { answers: { "<question>": "<label>[, <label>…]" } }.
    const updatedInput = reply?.answers ? { ...input, answers: Object.fromEntries(Object.entries(reply.answers).map(([q, a]) => [q, a.join(", ")])) } : input;
    const response = decision === "allow" ? { behavior: "allow", updatedInput } : { behavior: "deny", message: message || "The user denied this in Agenters." };
    this.proc.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } }) + "\n");
    // An approved plan leaves plan mode for "default"; the user may have picked another mode to go on in.
    if (decision === "allow" && reply?.mode && reply.mode !== "default") this.setMode(reply.mode);
  }

  private effort: string | undefined;
  private lastModel: string | undefined;

  /** The model switches in place (`set_model`, the Agent SDK's setModel); effort is fixed per process, so a new effort means a restart. */
  setModel(model: string | undefined, effort: string | undefined): boolean {
    if (!this.proc || this.proc.exitCode !== null || (effort ?? undefined) !== this.effort) return false;
    this.proc.stdin.write(JSON.stringify({ type: "control_request", request_id: `model-${crypto.randomUUID()}`, request: { subtype: "set_model", model: model && model !== "default" ? model : undefined } }) + "\n");
    return true;
  }

  /** Claude Code runs its built-in /compact when sent as a message. */
  compact(): void {
    this.send("/compact");
  }

  private modeRequests = new Set<string>();

  /** `set_permission_mode` control request (the Agent SDK's setPermissionMode); Claude Code confirms with a status message. */
  setMode(mode: string): void {
    if (!this.proc || this.proc.exitCode !== null) return;
    const id = `mode-${crypto.randomUUID()}`;
    this.modeRequests.add(id);
    this.proc.stdin.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "set_permission_mode", mode } }) + "\n");
  }

  interrupt(): void {
    if (this.proc?.pid) platform.interrupt(this.proc.pid);
  }

  close(): void {
    if (!this.proc || this.proc.exitCode !== null) return;
    this.proc.stdin.end();
    const p = this.proc;
    setTimeout(() => p.exitCode === null && p.kill(), 5000).unref();
  }

  private onData(chunk: string) {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      this.handle(o);
    }
  }

  private handle(o: Record<string, unknown>) {
    switch (o.type) {
      case "system":
        // The mode in effect: reported at start and whenever it changes (by us, or by Claude leaving plan mode).
        if ((o.subtype === "init" || o.subtype === "status") && typeof o.permissionMode === "string") this.emit({ type: "mode", mode: o.permissionMode });
        if (o.subtype === "init" && typeof o.session_id === "string") {
          this.sessionId = o.session_id;
          if (!this.announced) {
            this.announced = true;
            this.emit({ type: "started", sessionId: o.session_id, model: o.model as string | undefined, cwd: o.cwd as string | undefined, tools: o.tools as string[] | undefined, slashCommands: strings(o.slash_commands), skills: strings(o.skills) });
          }
        }
        break;
      case "control_response": {
        const r = o.response as { subtype?: string; request_id?: string; error?: string; response?: Record<string, unknown> } | undefined;
        // get_context_usage: Claude Code's own count (what its /context shows), the most accurate.
        if (r?.request_id?.startsWith("ctx-") && r.subtype === "success") {
          const c = r.response ?? {};
          if (typeof c.totalTokens === "number") this.emit({ type: "usage", usage: { contextTokens: c.totalTokens, contextWindow: typeof c.maxTokens === "number" ? c.maxTokens : undefined } });
          break;
        }
        if (!r?.request_id || !this.modeRequests.delete(r.request_id)) break;
        if (r.subtype === "error") this.emit({ type: "mode", error: r.error ?? "Claude Code refused the mode change." });
        break;
      }
      case "control_request": {
        const req = o.request as { subtype?: string; tool_name?: string; input?: unknown; description?: string } | undefined;
        if (req?.subtype !== "can_use_tool" || typeof o.request_id !== "string") break;
        const tool = req.tool_name ?? "tool";
        const input = req.input && typeof req.input === "object" ? (req.input as Record<string, unknown>) : {};
        this.permissionInputs.set(o.request_id, input);
        this.emit({ type: "permission", requestId: o.request_id, tool, summary: summarizeTool(tool, input), input, ask: claudeAsk(tool, input) });
        break;
      }
      case "stream_event": {
        const ev = o.event as { type?: string; message?: { id?: string }; delta?: { type?: string; text?: string } } | undefined;
        if (o.parent_tool_use_id) break; // subagent internals
        if (ev?.type === "message_start" && ev.message?.id) this.apiMessageId = ev.message.id;
        if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text)
          this.emit({ type: "delta", messageId: this.apiMessageId, text: ev.delta.text });
        break;
      }
      case "assistant":
      case "user": {
        const msg = o.message as { content?: unknown; model?: string; usage?: Record<string, number> } | undefined;
        const blocks = toBlocks(msg?.content, typeof o.uuid === "string" ? o.uuid : undefined);
        // "<synthetic>": a local command's reply (/context, /cost), not a model call: no usage to read.
        if (o.type === "assistant" && !o.parent_tool_use_id && msg?.model !== "<synthetic>") {
          const u = msg?.usage;
          // What this request sent plus what it wrote: the context the conversation now takes up.
          if (u) this.emit({ type: "usage", usage: { contextTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0), model: msg?.model } });
          if (msg?.model) this.lastModel = msg.model;
          for (const b of blocks) if (b.type === "tool_use" && b.name === "TodoWrite") this.emit({ type: "todos", todos: todosOf(b.input) });
        }
        if (!blocks.length) break;
        this.emit({
          type: "message",
          message: { id: String(o.uuid ?? Math.random()), role: o.type, ts: new Date().toISOString(), blocks, sidechain: !!o.parent_tool_use_id || undefined, model: msg?.model },
        });
        break;
      }
      case "result": {
        const models = (o.modelUsage ?? {}) as Record<string, { contextWindow?: number }>;
        const window = (this.lastModel && models[this.lastModel]?.contextWindow) || Math.max(0, ...Object.values(models).map((m) => m.contextWindow ?? 0)) || undefined;
        this.emit({ type: "usage", usage: { contextWindow: window, costUsd: typeof o.total_cost_usd === "number" ? o.total_cost_usd : undefined } });
        if (this.proc && this.proc.exitCode === null)
          this.proc.stdin.write(JSON.stringify({ type: "control_request", request_id: `ctx-${crypto.randomUUID()}`, request: { subtype: "get_context_usage" } }) + "\n");
        this.emit({
          type: "turn_end",
          ok: o.is_error !== true && o.subtype === "success",
          error: Array.isArray(o.errors) ? (o.errors as string[]).join("; ") : o.is_error ? String(o.result ?? o.subtype) : undefined,
          costUsd: typeof o.total_cost_usd === "number" ? o.total_cost_usd : undefined,
          durationMs: typeof o.duration_ms === "number" ? o.duration_ms : undefined,
        });
        break;
      }
    }
  }
}

export const claudeChat: ChatCapability = {
  models: () => listClaudeModels(),
  available() {
    const bin = findClaude();
    return bin ? { ok: true, command: bin } : { ok: false, reason: "Claude Code (`claude`) was not found. Install it or set AGENTERS_CLAUDE_BIN." };
  },
  start(opts) {
    const bin = findClaude();
    if (!bin) throw new Error("Claude Code (`claude`) was not found");
    return new ClaudeChatRun(bin, opts);
  },
  startScout(opts) {
    const bin = findClaude();
    if (!bin) throw new Error("Claude Code (`claude`) was not found");
    return new ClaudeChatRun(bin, { cwd: opts.cwd, prompt: opts.prompt, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } }, scoutArgs(opts));
  },
};
