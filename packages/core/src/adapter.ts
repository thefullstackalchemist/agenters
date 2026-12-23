/**
 * Agent plug-in contract.
 *
 * An adapter is one coding agent (Claude Code, Cursor, Codex, ...). The daemon, store and UI only ever
 * talk to these interfaces, so adding an agent means writing one package that exports an AgentAdapter.
 *
 * Everything beyond `id` / `displayName` is an optional capability. The UI shows a feature for a
 * session only when that session's adapter provides the capability:
 *
 *   hooks    record live activity (install hooks + normalize raw payloads)          → timeline, status
 *   access   list directories / permission rules / MCP servers / env var names    → Access tab
 *   history  list past sessions and read their transcripts                         → all chats, Chat tab
 *   live     find agent processes running right now (e.g. in a terminal)           → "open in terminal"
 *   chat     drive the agent: start or resume a session and send it messages       → composer
 *   context  memory files and temporary files belonging to a session               → Context tab
 *   usage    plan / quota usage for the signed-in account                          → usage meters
 *
 * Plug-ins are loaded from `config.plugins` (module specifiers or absolute paths). A plug-in module
 * default-exports an AgentAdapter, or a function returning one (sync or async).
 */
import type { AgenterEvent, AgentId, AccessEntry, ApprovalDecision, CollectAccessContext, InstallResult } from "./types.js";
import type { ChatAttachment, ChatMessage, ChatStreamEvent, ContextFile, HistorySession, LiveProcess } from "./chat.js";
import type { AgentAsk, AgentBrand, AskReply, McpScope, McpServer, McpServerSpec, McpTransport, UsageInfo } from "@agenters/shared";


export interface InstallOptions {
  /** Command used to run Node for the hook script. Defaults to "node". */
  nodeCommand?: string;
  /** Env vars set for the hook command, e.g. { ELECTRON_RUN_AS_NODE: "1" } when nodeCommand is the desktop app. */
  nodeEnv?: Record<string, string>;
  /** Absolute path of the installed hook script. */
  hookScriptPath: string;
  /** Override the agent's config dir (tests). */
  configDir?: string;
}

export interface HooksCapability {
  /** Merge hook entries into the agent's settings (backup first, idempotent, preserves existing hooks). */
  installHooks(opts: InstallOptions): InstallResult;
  /** Remove only the entries installHooks added. */
  uninstall(opts?: { configDir?: string }): InstallResult;
  isInstalled(configDir?: string): boolean;
  /** Whether the agent is on this machine at all; when false, Agenters doesn't offer to install its hooks. Default: true. */
  present?(): boolean;
  /** Where the hooks are installed (e.g. a settings file), for status output. */
  location?(configDir?: string): string;
  /** Convert one raw hook payload into an AgenterEvent. Pure: no IO, never throws. */
  normalize(rawEvent: Record<string, unknown>, receivedAt?: string): AgenterEvent;
  /** Hook stdout that answers a permission request (with the user's answers, for an `askFor` one), or undefined when unsupported. */
  approvalOutput?(event: AgenterEvent, decision: ApprovalDecision, message?: string, reply?: AskReply): unknown;
  /** A permission request that needs answers rather than a yes/no (questions, a plan), as a card. */
  askFor?(event: AgenterEvent): AgentAsk | undefined;
}

export interface HistoryCapability {
  /** Every session the agent has stored on disk, newest first. Cheap: no full transcript parse. */
  listSessions(): HistorySession[];
  /** Full conversation of one session in the shared ChatMessage format. */
  readTranscript(externalSessionId: string): ChatMessage[] | undefined;
  /** The bytes of an image the transcript refers to (an ImageRef's `ref`). */
  readImage?(externalSessionId: string, ref: string): ChatAttachment | undefined;
}

export interface LiveCapability {
  /** Agent processes running right now, wherever they were started. */
  listLive(): LiveProcess[];
  /** Ask a live process to exit (used by "Continue here"). Resolves when it is gone or the timeout passes. */
  stop(pid: number, timeoutMs?: number): Promise<boolean>;
}

export interface ChatStartOptions {
  cwd: string;
  /** Resume this session instead of starting a new one. */
  resumeSessionId?: string;
  /** First user message. */
  prompt?: string;
  /** Images sent with the first message. */
  attachments?: ChatAttachment[];
  model?: string;
  /** Reasoning effort, one of the model's `efforts`. */
  effort?: string;
  permissionMode?: string;
  /** Extra env for the agent process (e.g. so its hooks can tell the daemon "this run is driven by Agenters"). */
  env?: Record<string, string>;
}

/** One running agent conversation driven by Agenters. */
export interface ChatRun {
  /** Known once the agent reports it (Claude Code: the init message). */
  readonly sessionId: string | undefined;
  readonly pid: number | undefined;
  /** Send a user message. Adapters without image support may ignore `attachments`. */
  send(text: string, attachments?: ChatAttachment[]): void;
  /** Answer a `permission` event. Adapters that never emit one may omit this. */
  answerPermission?(requestId: string, decision: "allow" | "deny", message?: string, reply?: AskReply): void;
  /** Switch the permission mode now, even mid-turn. The result arrives as a `mode` event. */
  setMode?(mode: string): void;
  /**
   * Use this model (and effort) from the next turn on. Returns false when the run can't switch in place, and
   * the daemon restarts it (resuming the same conversation) with the new options instead.
   */
  setModel?(model: string | undefined, effort: string | undefined): boolean;
  /** Summarize the conversation so far to free up context (Claude's /compact). */
  compact?(): void;
  /** Stop the current turn but keep the session. */
  interrupt(): void;
  /** End the process. */
  close(): void;
  on(listener: (ev: ChatStreamEvent) => void): () => void;
}

/** Slash-command metadata for the composer (the agent reports names; descriptions come from the adapter). */
export interface CommandCatalog {
  descriptions: Record<string, string>;
  /** Internal commands not worth showing. */
  hidden: string[];
  /** Shown before the agent has reported its list. */
  defaults: string[];
}

/**
 * A scout run: a fresh, read-only conversation. The adapter must guarantee all of this, not just ask for it:
 * - only read/search tools for files (no editing, no shell, no web), confined to `cwd`;
 * - connector (MCP) tools only from `mcpConfigFile`, and of those only `allowedTools`; anything else is denied
 *   without asking;
 * - nothing persisted and nothing remembered: no saved session, no memory from earlier conversations, and the
 *   user's own settings, hooks and MCP servers are not loaded.
 */
export interface ScoutRunOptions {
  cwd: string;
  prompt: string;
  /** Appended to the agent's system prompt. */
  instructions: string;
  /** JSON file with `{ mcpServers: { scout: … } }`. Private (0600), deleted by the caller when the run ends. */
  mcpConfigFile?: string;
  /** Bare tool names on the `scout` server that the run may call. */
  allowedTools: string[];
  model?: string;
}

/** A model the user can pick per chat, with the reasoning efforts it supports (none: no effort choice). */
export interface ChatModel {
  id: string;
  label: string;
  description?: string;
  efforts?: string[];
  defaultEffort?: string;
  /** Listed under "More models" (older or less common), as the agent's own picker does. */
  more?: boolean;
}

/** A way of working the user can pick per chat (Claude Code: its permission modes). */
export interface ChatMode {
  id: string;
  label: string;
  description: string;
}

export interface ChatCapability {
  /** Modes to offer, the default first. Switching mid-chat needs ChatRun.setMode. */
  modes?: ChatMode[];
  /** Models to offer (the first is the agent's default), when the agent lets you choose. May ask the agent. */
  models?(): Promise<ChatModel[]>;
  /** Whether the agent binary is available, with a reason when it isn't. */
  available(): { ok: true; command: string } | { ok: false; reason: string };
  start(opts: ChatStartOptions): ChatRun;
  /** Start a read-only scout conversation (see ScoutRunOptions). Adapters that can't enforce read-only omit it. */
  startScout?(opts: ScoutRunOptions): ChatRun;
  commands?: CommandCatalog;
}

export interface ContextCapability {
  /** Memory / instruction files that apply to a session in `cwd`. */
  memories(ctx: { cwd: string; externalSessionId?: string }): ContextFile[];
  /** Temporary files the session created (e.g. a scratchpad dir), if the agent exposes them. */
  tempFiles?(ctx: { externalSessionId: string; scratchpadDir?: string }): ContextFile[];
}

export interface UsageCapability {
  /** Whether usage can be read on this machine (e.g. the CLI is installed). Default: true. */
  available?(): boolean;
  fetch(timeoutMs?: number): Promise<UsageInfo>;
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly displayName: string;
  /** Colour and mark used for this agent everywhere in Agenters. Optional: a neutral default is used. */
  readonly brand?: Omit<AgentBrand, "id" | "displayName">;
  readonly hooks?: HooksCapability;
  readonly access?: { collect(ctx: CollectAccessContext): AccessEntry[] };
  readonly history?: HistoryCapability;
  readonly live?: LiveCapability;
  readonly chat?: ChatCapability;
  readonly context?: ContextCapability;
  readonly usage?: UsageCapability;
  readonly mcp?: McpCapability;
}

/**
 * The agent's MCP servers, through its own config and CLI. `project` is a project folder, for scopes that
 * are per project. Listing never returns env or header values.
 */
export interface McpCapability {
  scopes: McpScope[];
  transports: McpTransport[];
  /** Can set HTTP headers when adding. */
  headers: boolean;
  list(project?: string): Promise<McpServer[]>;
  add(spec: McpServerSpec, scope: string, project?: string): Promise<void>;
  remove(name: string, scope: string, project?: string): Promise<void>;
  /** Turn a server off without removing it, where the agent supports that. */
  setEnabled?(name: string, enabled: boolean, scope: string, project?: string): Promise<void>;
}

export type AdapterFactory = () => AgentAdapter | Promise<AgentAdapter>;

export function isAgentAdapter(v: unknown): v is AgentAdapter {
  return !!v && typeof v === "object" && typeof (v as AgentAdapter).id === "string" && typeof (v as AgentAdapter).displayName === "string";
}

/** Load adapters: built-ins first, then plug-in modules. A broken plug-in is reported, never fatal. */
export async function loadAdapters(
  builtins: AgentAdapter[],
  plugins: string[] = [],
  log: (msg: string) => void = () => {},
): Promise<Map<string, AgentAdapter>> {
  const map = new Map<string, AgentAdapter>(builtins.map((a) => [a.id, a]));
  for (const spec of plugins) {
    try {
      const mod = (await import(spec)) as { default?: unknown };
      const exp = mod.default ?? mod;
      const adapter = typeof exp === "function" ? await (exp as AdapterFactory)() : exp;
      if (!isAgentAdapter(adapter)) throw new Error("module does not export an AgentAdapter");
      if (map.has(adapter.id)) log(`plugin ${spec} replaces built-in adapter "${adapter.id}"`);
      map.set(adapter.id, adapter);
    } catch (e) {
      log(`failed to load plugin ${spec}: ${(e as Error).message}`);
    }
  }
  return map;
}
