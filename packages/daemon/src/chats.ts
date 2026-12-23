import crypto from "node:crypto";
import { projectDirFor } from "./services/projects.js";
import { readGitBranch } from "@agenters/core";
import type { AgentAdapter, ApprovalDecision, AskReply, ChatAttachment, ChatRun, ChatStreamEvent, ChatTodo, ChatUsage, Store } from "@agenters/core";
import type { ApprovalAnswer, ApprovalSubject } from "./approvals.js";
import type { Checkpoints } from "./checkpoints.js";

/** Ask the user (Approve / Deny in the UI, tray or island). Resolves undefined on timeout or abort. */
export type AskPermission = (subject: ApprovalSubject, signal: AbortSignal) => Promise<ApprovalAnswer | undefined>;

interface Active {
  runKey: string;
  agent: string;
  rowId?: string;
  run: ChatRun;
  busy: boolean;
  lastActivity: number;
  /** Aborts open permission requests when the run exits. */
  abort: AbortController;
  /** "Always allow" answers for the rest of this chat: tool names, or every tool. */
  allowTools: Set<string>;
  allowAll: boolean;
  /** Permission mode in effect, as the agent last reported it. */
  mode?: string;
  onSession?: (rowId: string | undefined) => void;
  /** Messages sent while the agent was busy, sent one per turn as each turn ends. */
  queue: Queued[];
  /** The model and effort chosen for this chat (undefined: the agent's default). */
  model?: string;
  effort?: string;
  /** Context and cost, as the agent last reported them. */
  usage: ChatUsage;
  /** The agent's own task list, as last reported. */
  todos: ChatTodo[];
  /** Stop hearing this run's events (it was replaced). */
  off?: () => void;
  cwd: string;
  /** The project's files when a new chat's first turn started, recorded once the chat has an id. */
  firstCheckpoint?: ReturnType<Checkpoints["begin"]>;
}

interface Queued extends QueuedMessage {
  attachments?: ChatAttachment[];
  mode?: string;
  allowTools?: string[];
  model?: string;
  effort?: string;
}

/** What the UI shows for a running chat. */
export interface ChatStatus {
  active: boolean;
  busy: boolean;
  mode?: string;
  queue: QueuedMessage[];
  model?: string;
  effort?: string;
  usage?: ChatUsage;
  todos?: ChatTodo[];
}

/** A message waiting for the agent to finish its turn (what the UI shows as "queued"). */
export interface QueuedMessage {
  id: string;
  text: string;
  images: number;
  at: string;
}

const publicQueue = (q: Queued[]): QueuedMessage[] => q.map(({ id, text, images, at }) => ({ id, text, images, at }));

const IDLE_CLOSE_MS = 15 * 60 * 1000;

/** Chats Agenters is driving: one agent process per session, kept alive between turns. */
export class ChatManager {
  private byKey = new Map<string, Active>();
  private listeners = new Set<(rowId: string | undefined, ev: ChatStreamEvent) => void>();

  /** Extra environment for the agent processes chats start (shared keys). */
  env?: () => Record<string, string>;

  /** Every event of every chat Agenters runs, after it's handled (for Puppetmaster). */
  listen(fn: (rowId: string | undefined, ev: ChatStreamEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private timer: NodeJS.Timeout;

  constructor(
    private adapters: Map<string, AgentAdapter>,
    private store: Store,
    private broadcast: (type: string, data: unknown) => void,
    private askPermission?: AskPermission,
    private checkpoints?: Checkpoints,
  ) {
    this.timer = setInterval(() => this.reap(), 60_000);
    this.timer.unref();
  }

  /** Pids of agent processes we started (so they aren't shown as "open in a terminal"). */
  /** Slash commands / skills each agent reported the last time a chat started (Claude Code: the init message). */
  private commands = new Map<string, { slashCommands: string[]; skills: string[] }>();
  commandsFor(agent: string): { slashCommands: string[]; skills: string[] } | undefined {
    return this.commands.get(agent);
  }

  ownedPids(): Set<number> {
    return new Set([...this.byKey.values()].map((a) => a.run.pid).filter((p): p is number => !!p));
  }

  /** The session a run belongs to, once the agent has reported it. */
  sessionOf(runKey: string): string | undefined {
    return this.byKey.get(runKey)?.rowId;
  }

  /** Chats Agenters is running right now, with the agent's process (for its shells). */
  running(): { rowId: string; pid: number }[] {
    return [...this.byKey.values()].flatMap((a) => (a.rowId && a.run.pid ? [{ rowId: a.rowId, pid: a.run.pid }] : []));
  }

  find(rowId: string): Active | undefined {
    return [...this.byKey.values()].find((a) => a.rowId === rowId);
  }

  status(rowId: string): ChatStatus {
    const a = this.find(rowId);
    return { active: !!a, busy: !!a?.busy, mode: a?.mode, queue: publicQueue(a?.queue ?? []), model: a?.model, effort: a?.effort, usage: a?.usage, todos: a?.todos };
  }

  /** Free up context (the agent summarizes the conversation so far). Only between turns. */
  compact(rowId: string): "ok" | "busy" | "unsupported" | "not running" {
    const a = this.find(rowId);
    if (!a) return "not running";
    if (!a.run.compact) return "unsupported";
    if (a.busy) return "busy";
    a.busy = true;
    a.lastActivity = Date.now();
    a.run.compact();
    this.broadcast("chat", { runKey: a.runKey, sessionId: a.rowId, event: { type: "user_sent", text: "/compact", images: 0 } });
    return "ok";
  }

  /** Drop a queued message before it's sent. */
  unqueue(rowId: string, id: string): boolean {
    const a = this.find(rowId);
    const i = a ? a.queue.findIndex((q) => q.id === id) : -1;
    if (!a || i < 0) return false;
    a.queue.splice(i, 1);
    this.broadcastQueue(a);
    return true;
  }

  /** Send a queued message now: it goes first, and the current turn is stopped so it's sent right away. */
  sendNow(rowId: string, id: string): boolean {
    const a = this.find(rowId);
    const i = a ? a.queue.findIndex((q) => q.id === id) : -1;
    if (!a || i < 0) return false;
    a.queue.unshift(...a.queue.splice(i, 1));
    this.broadcastQueue(a);
    if (a.busy) a.run.interrupt();
    else this.dequeue(a);
    return true;
  }

  private broadcastQueue(a: Active, dropped?: string[]) {
    this.broadcast("chat", { runKey: a.runKey, sessionId: a.rowId, event: { type: "queue", queue: publicQueue(a.queue), dropped } });
  }

  /** Send the next queued message, if any, now that the agent is free. */
  private dequeue(a: Active) {
    const next = a.queue.shift();
    if (!next) return;
    this.broadcastQueue(a);
    this.deliver(a, next.text, next);
  }

  private deliver(a: Active, text: string, opts: { attachments?: ChatAttachment[]; mode?: string; allowTools?: string[]; id?: string; model?: string; effort?: string }) {
    for (const t of opts.allowTools ?? []) a.allowTools.add(t);
    if (opts.model !== undefined && (opts.model !== a.model || opts.effort !== a.effort) && a.run.setModel?.(opts.model, opts.effort)) (a.model = opts.model), (a.effort = opts.effort);
    if (opts.mode && opts.mode !== (a.mode ?? "default")) a.run.setMode?.(opts.mode);
    a.busy = true;
    a.lastActivity = Date.now();
    if (a.rowId) void this.checkpoints?.turnStarted(a.rowId, a.cwd);
    a.run.send(text, opts.attachments);
    this.broadcast("chat", { runKey: a.runKey, sessionId: a.rowId, event: { type: "user_sent", text, images: opts.attachments?.length ?? 0, queuedId: opts.id } });
  }

  /** Switch a running chat's mode now (even mid-turn). False when it isn't running or can't switch. */
  setMode(rowId: string, mode: string): boolean {
    const a = this.find(rowId);
    if (!a?.run.setMode) return false;
    a.run.setMode(mode);
    return true;
  }

  /**
   * Send to an existing run, or start one (resuming `resumeExternalId` when given). Returns the run key.
   * `allowTools` are approved without asking for this run (automation: file edits inside a variant copy).
   * `mode` is the permission mode to work in: used to start the run, or switched to before this message.
   * `onSession` hears the new chat's id once the agent reports it, or undefined if it exits before that.
   */
  send(opts: {
    agent: string;
    text: string;
    attachments?: ChatAttachment[];
    cwd: string;
    rowId?: string;
    resumeExternalId?: string;
    allowTools?: string[];
    mode?: string;
    /** The model and effort for this message on (undefined: keep the chat's). */
    model?: string;
    effort?: string;
    onSession?: (rowId: string | undefined) => void;
  }): string {
    const sent = { type: "user_sent", text: opts.text, images: opts.attachments?.length ?? 0 };
    let existing = opts.rowId ? this.find(opts.rowId) : undefined;
    // A new model or effort the run can't switch to in place: restart it on the same conversation, keeping what was allowed.
    if (existing && !existing.busy && opts.model !== undefined && (opts.model !== existing.model || opts.effort !== existing.effort) && !existing.run.setModel?.(opts.model, opts.effort) && opts.resumeExternalId) {
      opts = { ...opts, allowTools: [...existing.allowTools, ...(opts.allowTools ?? [])], mode: opts.mode ?? existing.mode };
      this.release(existing.rowId!);
      existing = undefined;
    }
    if (existing) {
      // Busy: hold it until the turn ends, visibly, instead of slipping it into the agent mid-turn.
      if (existing.busy) {
        existing.queue.push({ id: crypto.randomUUID(), text: opts.text, images: opts.attachments?.length ?? 0, at: new Date().toISOString(), attachments: opts.attachments, mode: opts.mode, allowTools: opts.allowTools, model: opts.model, effort: opts.effort });
        this.broadcastQueue(existing);
        return existing.runKey;
      }
      this.deliver(existing, opts.text, opts);
      return existing.runKey;
    }
    const adapter = this.adapters.get(opts.agent);
    if (!adapter?.chat) throw new Error(`${opts.agent} does not support chat`);
    const avail = adapter.chat.available();
    if (!avail.ok) throw new Error(avail.reason);
    const model = opts.model && opts.model !== "default" ? opts.model : undefined;
    const run = adapter.chat.start({ cwd: opts.cwd, resumeSessionId: opts.resumeExternalId, prompt: opts.text, attachments: opts.attachments, permissionMode: opts.mode, model, effort: opts.effort, env: this.env?.() });
    const active: Active = { runKey: crypto.randomUUID(), agent: opts.agent, rowId: opts.rowId, run, busy: true, lastActivity: Date.now(), abort: new AbortController(), allowTools: new Set(opts.allowTools), allowAll: false, onSession: opts.onSession, queue: [], model: opts.model, effort: opts.effort, usage: {}, todos: [], cwd: opts.cwd };
    // The files before the agent starts on its first message (a new chat gets its id later, from "started").
    if (opts.rowId) void this.checkpoints?.turnStarted(opts.rowId, opts.cwd);
    else active.firstCheckpoint = this.checkpoints?.begin(opts.cwd);
    this.byKey.set(active.runKey, active);
    this.broadcast("chat", { runKey: active.runKey, sessionId: active.rowId, event: sent });
    active.off = run.on((ev) => this.onEvent(active, ev));
    return active.runKey;
  }

  interrupt(rowId: string): boolean {
    const a = this.find(rowId);
    if (!a) return false;
    a.run.interrupt();
    return true;
  }

  close(rowId: string): boolean {
    const a = this.find(rowId);
    if (!a) return false;
    a.run.close();
    return true;
  }

  /** Close a run and forget it right away, so the next message starts a fresh one (e.g. in a new folder). */
  release(rowId: string): boolean {
    const a = this.find(rowId);
    if (!a) return false;
    a.off?.(); // its late "exit" must not end the chat that replaces it
    a.abort.abort();
    a.run.close();
    this.byKey.delete(a.runKey);
    return true;
  }

  closeAll(): void {
    clearInterval(this.timer);
    for (const a of this.byKey.values()) a.run.close();
  }

  private onEvent(a: Active, ev: ChatStreamEvent) {
    a.lastActivity = Date.now();
    if (ev.type === "started" && ev.slashCommands) this.commands.set(a.agent, { slashCommands: ev.slashCommands, skills: ev.skills ?? [] });
    if (ev.type === "started" && !a.rowId) {
      a.rowId = `${a.agent}:${ev.sessionId}`;
      const now = new Date().toISOString();
      // Create the row right away so the UI can open it before the first hook event lands.
      this.store.upsertHistorySession({ id: a.rowId, agent: a.agent, externalId: ev.sessionId, cwd: ev.cwd, projectDir: projectDirFor(ev.cwd), gitBranch: readGitBranch(ev.cwd), startedAt: now, lastSeen: now, origin: "agenters" });
      this.broadcast("session", this.store.getSession(a.rowId));
      a.onSession?.(a.rowId);
      a.onSession = undefined;
      const rowId = a.rowId;
      void a.firstCheckpoint?.then((snap) => snap && this.checkpoints?.record(rowId, snap));
    }
    if (ev.type === "permission") void this.onPermission(a, ev);
    // The agent working with no message from you (a background task finished, or it took up something sent
    // mid-turn): it's busy again, so what you send next waits in the queue instead of cutting in.
    if (!a.busy && (ev.type === "delta" || ev.type === "permission" || (ev.type === "message" && ev.message.role === "assistant"))) {
      a.busy = true;
      if (a.rowId) this.store.setStatus(a.rowId, "running");
    }
    if (ev.type === "turn_end") a.busy = false;
    if (ev.type === "mode" && ev.mode) a.mode = ev.mode;
    if (ev.type === "usage") a.usage = { ...a.usage, ...Object.fromEntries(Object.entries(ev.usage).filter(([, v]) => v !== undefined)) };
    if (ev.type === "todos") a.todos = ev.todos;
    if (ev.type === "exit") {
      a.onSession?.(undefined);
      a.onSession = undefined;
      a.busy = false;
      a.abort.abort();
      this.byKey.delete(a.runKey);
    }
    if (a.rowId && (ev.type === "turn_end" || ev.type === "exit")) {
      const s = this.store.getSession(a.rowId);
      if (s && s.status !== "ended") this.store.setStatus(a.rowId, ev.type === "exit" ? "ended" : "idle");
    }
    this.broadcast("chat", { runKey: a.runKey, sessionId: a.rowId, event: ev });
    for (const l of this.listeners) l(a.rowId, ev);
    if (ev.type === "turn_end") this.dequeue(a);
    // The agent stopped: what was still queued goes back to the user (the UI puts it back in the composer).
    if (ev.type === "exit" && a.queue.length) this.broadcastQueue(a, a.queue.splice(0).map((q) => q.text));
  }

  private async onPermission(a: Active, ev: Extract<ChatStreamEvent, { type: "permission" }>) {
    const answerRun = (decision: ApprovalDecision, message?: string, reply?: AskReply) => a.run.answerPermission?.(ev.requestId, decision, message, reply);
    if (!this.askPermission || !a.rowId) return answerRun("deny", "Agenters could not ask for permission.");
    const rowId = a.rowId;
    // Questions, plans and forms always wait for the user: "Allow everything" covers tools, not answers.
    if (!ev.ask && (a.allowAll || a.allowTools.has(ev.tool))) {
      answerRun("allow");
      const row = this.store.logEvent(rowId, "approval.decision", `Allowed automatically (${a.allowAll ? "everything" : `always allow ${ev.tool}`}): ${ev.summary}`, { auto: true }, ev.tool);
      if (row) this.broadcast("event", { event: row, session: this.store.getSession(rowId) });
      return;
    }
    // The PermissionRequest hook (when installed) records the request in the timeline.
    this.setStatus(rowId, "waiting");
    const answer = await this.askPermission({ sessionId: rowId, agent: a.agent, tool: ev.tool, summary: ev.summary, canRemember: !ev.ask, ask: ev.ask }, a.abort.signal);
    if (a.abort.signal.aborted) return;
    if (answer?.decision === "allow" && answer.scope === "all") a.allowAll = true;
    if (answer?.decision === "allow" && answer.scope === "tool") a.allowTools.add(ev.tool);
    answerRun(answer?.decision ?? "deny", answer ? answer.message : "No answer in Agenters before the request timed out.", answer?.reply);
    this.setStatus(rowId, "running");
  }

  private setStatus(rowId: string, status: "waiting" | "running") {
    const s = this.store.getSession(rowId);
    if (!s || s.status === "ended") return;
    this.store.setStatus(rowId, status);
    this.broadcast("session", this.store.getSession(rowId));
  }

  private reap() {
    const now = Date.now();
    for (const a of this.byKey.values()) if (!a.busy && now - a.lastActivity > IDLE_CLOSE_MS) a.run.close();
  }
}
