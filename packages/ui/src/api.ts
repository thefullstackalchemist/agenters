import type { ConnectionInfo, GitHostKind, GitHostKindInfo, RemoteEvent, RepoPatrol, RepoRef } from "@agenters/shared";
export interface ChatModeInfo {
  id: string;
  label: string;
  description: string;
}

export type { ConnectionInfo, GitHostKind, GitHostKindInfo, RemoteEvent, RepoRef };
import type { DirListing, FileContent, GitBranch, GitCommit, GitCommitDetail, GitStatusInfo } from "@agenters/shared";
import type { KeyInfo, PlanEdit, PuppetRun, PuppetRunRequest, TicketPage, TrackerProject, TrackerState, TrackerTeam } from "@agenters/shared";
import type { AgentAsk, AgentBrand, AgentMcp, AgentShell, ChangesScope, ChatChanges, McpServerSpec, AskReply, ChatShells, AssistantStatus, Beacon, VariantInfo, PatrolInfo, PatrolRun, ProviderKind, ProviderSettings, ScoutConversationSummary, ScoutInfo, ScoutKitInfo, ScoutTool, SessionActivity, UsageState } from "@agenters/shared";
export type { AgentBrand, AgentShell, ChatShells, Beacon, VariantInfo, PatrolInfo, PatrolRun, ProviderKind, ProviderSettings, ScoutConversationSummary, ScoutInfo, ScoutKitInfo, ScoutTool, SessionActivity, UsageState };

export interface ProviderTest {
  ok: boolean;
  models: string[];
  detail?: string;
  error?: string;
}

export interface ScoutProbe {
  ok: boolean;
  tools: ScoutTool[];
  server?: string | null;
  error?: string;
  note?: string;
}

/** Body for creating or editing a scout. `secrets`: a string sets it, null clears it, missing keeps it. */
export interface ScoutInput {
  kit: string;
  name: string;
  project: string;
  instructions: string;
  values: Record<string, string>;
  secrets: Record<string, string | null>;
  allowedTools: string[];
}

export type Status = "idle" | "running" | "waiting" | "ended";

export interface Session {
  id: string;
  agent: string;
  external_id: string;
  kind: "session" | "subagent";
  name: string | null;
  cwd: string | null;
  git_branch: string | null;
  started_at: string;
  last_seen: string;
  status: Status;
  forked_from: string | null;
  parent_session_id: string | null;
  transcript_path: string | null;
  agent_type: string | null;
  project_dir: string | null;
  scratchpad_dir: string | null;
  origin: "hook" | "history" | "agenters";
  live?: { pid: number; kind: string | null } | null;
  chat?: { active: boolean; busy: boolean; mode?: string; queue?: QueuedMessage[]; model?: string; effort?: string; usage?: ChatUsage; todos?: ChatTodo[] };
  canChat?: boolean;
  /** What the session is doing now, computed by the daemon (same everywhere in Agenters). */
  activity: SessionActivity;
  event_count?: number;
  subagent_count?: number;
  last_summary?: string | null;
}

export interface AgentEvent {
  id: number;
  session_id: string;
  ts: string;
  type: string;
  tool: string | null;
  summary: string;
  payload_json: string;
}

export interface Access {
  session_id: string;
  kind: "dir" | "mcp" | "permission_rule" | "env";
  value: string;
  source: string;
  detail: string | null;
  first_seen: string;
}

export type ChatBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean; images?: ImageRef[] }
  | { type: "image"; mediaType?: string; src?: string; ref?: string };

/** An image in a transcript; its bytes load on demand (Api.image). */
export interface ImageRef {
  mediaType?: string;
  ref: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  ts?: string;
  blocks: ChatBlock[];
  sidechain?: boolean;
  /** Typed while the agent was working (reached it mid-turn). */
  aside?: boolean;
  model?: string;
}

export interface Project {
  project_dir: string;
  name: string;
  sessions: number;
  last_seen: string;
  live: number;
  /** Chats per agent in this project. */
  agents: Record<string, number>;
}

export interface ContextFile {
  path: string;
  label: string;
  size: number;
  modifiedAt: string;
}

/** How full the chat's context is, and its cost so far (from the agent). */
export interface ChatUsage {
  contextTokens?: number;
  contextWindow?: number;
  costUsd?: number;
  model?: string;
}

/** One item of the agent's own task list. */
export interface ChatTodo {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

/** A model a chat can use, and its reasoning efforts. */
/** A "!" command run in a chat's folder. */
export interface BangRun {
  id: string;
  sessionId: string;
  command: string;
  startedAt: string;
  log: string;
  result?: { stdout: string; stderr: string; code: number | null; timedOut: boolean; stopped?: boolean };
  endedAt?: string;
}

export interface ChatModel {
  id: string;
  label: string;
  description?: string;
  efforts?: string[];
  defaultEffort?: string;
  /** Under "More models" (older or less common versions). */
  more?: boolean;
}

/** A message sent while the agent was busy, waiting for its turn to end. */
export interface QueuedMessage {
  id: string;
  text: string;
  images: number;
  at: string;
}

export interface Approval {
  id: string;
  sessionId: string;
  agent: string;
  tool?: string;
  summary: string;
  createdAt: string;
  expiresAt: string;
  /** Chats Agenters drives can remember an "allow" for the rest of the chat. */
  canRemember?: boolean;
  /** Answers, a plan approval or a form rather than a yes/no. */
  ask?: AgentAsk;
}

export interface AgentInfo {
  id: string;
  displayName: string;
  capabilities: Record<string, boolean>;
  hooksInstalled: boolean | null;
  chat: { ok: boolean; command?: string; reason?: string } | null;
  brand: AgentBrand;
  /** Slash commands and skills the agent reported the last time a chat started (null until then). */
  commands: { slashCommands: string[]; skills: string[] } | null;
  /** Descriptions / hidden / default commands, from the adapter. */
  commandCatalog: { descriptions: Record<string, string>; hidden: string[]; defaults: string[] } | null;
  /** Ways of working to pick per chat (Claude Code: permission modes), the default first. */
  modes: ChatModeInfo[];
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown>) {
    super(message);
  }
}

export interface SessionDetail {
  session: Session;
  parent: Session | null;
  forkedFrom: Session | null;
  children: Session[];
  access: Access[];
  driven?: boolean;
}

const TOKEN_KEY = "agenters.token";

/** The token arrives in the URL fragment (never sent to a server), then moves to sessionStorage. */
export function takeToken(): string | null {
  const m = /(?:^#|&)token=([^&]+)/.exec(location.hash);
  if (m) {
    const t = decodeURIComponent(m[1]!);
    try {
      sessionStorage.setItem(TOKEN_KEY, t);
    } catch {
      /* storage blocked */
    }
    history.replaceState(null, "", location.pathname + location.search + "#/");
    return t;
  }
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export class Api {
  constructor(private token: string) {}

  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    const r = await fetch(path, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${this.token}` } });
    if (!r.ok) {
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      throw new ApiError(String(body.error ?? `HTTP ${r.status}`), r.status, body);
    }
    return r.json() as Promise<T>;
  }

  private images = new Map<string, Promise<string>>();
  /** A transcript image as an object URL (cached: the bytes of a ref never change). */
  image(sessionId: string, ref: string): Promise<string> {
    const key = `${sessionId}|${ref}`;
    let p = this.images.get(key);
    if (!p) {
      p = fetch(`/api/sessions/${encodeURIComponent(sessionId)}/image?ref=${encodeURIComponent(ref)}`, { headers: { authorization: `Bearer ${this.token}` } }).then(async (r) => {
        if (!r.ok) throw new ApiError(`HTTP ${r.status}`, r.status, {});
        return URL.createObjectURL(await r.blob());
      });
      p.catch(() => this.images.delete(key));
      this.images.set(key, p);
    }
    return p;
  }

  private listeners = new Set<(type: string, data: unknown) => void>();
  /** Subscribe to the daemon's live event stream (the App starts the stream once). */
  subscribe(fn: (type: string, data: unknown) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  dispatch(type: string, data: unknown) {
    for (const l of this.listeners) l(type, data);
  }

  agents() {
    return this.req<{ agents: AgentInfo[] }>("/api/agents").then((r) => r.agents);
  }
  usage(refresh = false, agent?: string) {
    const q = new URLSearchParams({ ...(refresh ? { refresh: "1" } : {}), ...(agent ? { agent } : {}) }).toString();
    return this.req<{ usage: UsageState | null }>(`/api/usage${q ? `?${q}` : ""}`).then((r) => r.usage);
  }
  /** Names given to projects in Agenters (folder → name). */
  projectNames() {
    return this.req<{ names: Record<string, string> }>("/api/projects/names").then((r) => r.names);
  }
  /** Rename a project in Agenters; an empty name goes back to the folder's. */
  renameProject(dir: string, name: string) {
    return this.req<{ names: Record<string, string> }>("/api/projects/name", { method: "POST", body: JSON.stringify({ dir, name }) });
  }
  projects() {
    return this.req<{ projects: Project[] }>("/api/projects").then((r) => r.projects);
  }
  /** Projects, and how many chats each agent has. */
  projectsWithAgents() {
    return this.req<{ projects: Project[]; agents: { agent: string; sessions: number }[] }>("/api/projects");
  }
  transcript(id: string) {
    return this.req<{ messages: ChatMessage[] | null }>(`/api/sessions/${encodeURIComponent(id)}/transcript`).then((r) => r.messages);
  }
  context(id: string) {
    return this.req<{ memories: ContextFile[]; tempFiles: ContextFile[]; access: Access[] }>(`/api/sessions/${encodeURIComponent(id)}/context`);
  }
  contextFile(id: string, path: string) {
    return this.req<{ file: ContextFile; content: string | null; reason?: string }>(`/api/sessions/${encodeURIComponent(id)}/context/file?path=${encodeURIComponent(path)}`);
  }
  chat(body: { sessionId?: string; cwd?: string; agent?: string; text: string; images?: { mediaType: string; data: string }[]; mode?: string; model?: string; effort?: string }) {
    return this.req<{ runKey: string; sessionId?: string }>("/api/chat", { method: "POST", body: JSON.stringify(body) });
  }
  /** Start a command in the chat's folder ("!" in the composer). Its output arrives as "bang" events. */
  runCommand(id: string, command: string) {
    return this.req<{ run: BangRun }>(`/api/sessions/${encodeURIComponent(id)}/run`, { method: "POST", body: JSON.stringify({ command }) }).then((r) => r.run);
  }
  /** The chat's "!" commands: running, or finished and not yet sent on. */
  runs(id: string) {
    return this.req<{ runs: BangRun[] }>(`/api/sessions/${encodeURIComponent(id)}/runs`).then((r) => r.runs);
  }
  stopRun(id: string, runId: string) {
    return this.req<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
  }
  /** The chat took this finished run's output. */
  forgetRun(id: string, runId: string) {
    return this.req<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`, { method: "DELETE" });
  }
  /** Files in the chat's folder matching `q` (for "@" mentions). */
  /** The Files tab: a chat's folder and its git history. */
  private ex(id: string, what: string, params: Record<string, string | number | boolean | undefined> = {}) {
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== "" && v !== false)
      .map(([k, v]) => `${k}=${encodeURIComponent(v === true ? "1" : String(v))}`)
      .join("&");
    return `/api/sessions/${encodeURIComponent(id)}/explorer/${what}${qs ? `?${qs}` : ""}`;
  }
  explorerDir(id: string, path: string) {
    return this.req<DirListing>(this.ex(id, "dir", { path }));
  }
  explorerFile(id: string, path: string, ref?: string) {
    return this.req<FileContent>(this.ex(id, "file", { path, ref }));
  }
  explorerStatus(id: string) {
    return this.req<GitStatusInfo>(this.ex(id, "status"));
  }
  explorerLog(id: string, opts: { ref?: string; all?: boolean; skip?: number; limit?: number; path?: string } = {}) {
    return this.req<{ commits: GitCommit[] }>(this.ex(id, "log", opts)).then((r) => r.commits);
  }
  explorerCommit(id: string, sha: string) {
    return this.req<GitCommitDetail>(this.ex(id, `commit/${encodeURIComponent(sha)}`));
  }
  // ---- keys
  keys() {
    return this.req<{ keys: KeyInfo[] }>("/api/keys").then((r) => r.keys);
  }
  saveKey(k: { id?: string; name?: string; env?: string; shared?: boolean; note?: string; value?: string }) {
    return this.req<KeyInfo>("/api/keys", { method: "PUT", body: JSON.stringify(k) });
  }
  deleteKey(id: string) {
    return this.req<{ ok: true }>(`/api/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  // ---- Linear and Puppetmaster
  linear() {
    return this.req<{ connected: boolean; viewer?: { name: string; organization?: string }; error?: string }>("/api/linear");
  }
  linearKey(key: string) {
    return this.req<{ connected: true; viewer: { name: string; organization?: string } }>("/api/linear/key", { method: "PUT", body: JSON.stringify({ key }) });
  }
  linearTeams() {
    return this.req<{ teams: TrackerTeam[] }>("/api/linear/teams").then((r) => r.teams);
  }
  linearTeam(id: string) {
    return this.req<{ projects: TrackerProject[]; states: TrackerState[] }>(`/api/linear/teams/${encodeURIComponent(id)}`);
  }
  linearIssues(q: { team?: string; project?: string; state?: string; q?: string; after?: string }) {
    const qs = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1]));
    return this.req<TicketPage>(`/api/linear/issues?${qs}`);
  }
  puppetRuns() {
    return this.req<{ runs: PuppetRun[]; maxTickets: number }>("/api/puppetmaster/runs");
  }
  puppetStart(r: PuppetRunRequest) {
    return this.req<PuppetRun>("/api/puppetmaster/runs", { method: "POST", body: JSON.stringify(r) });
  }
  puppetCancel(id: string) {
    return this.req<PuppetRun>(`/api/puppetmaster/runs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
  }
  puppetApprovePlan(id: string, workstreams?: PlanEdit[]) {
    return this.req<PuppetRun>(`/api/puppetmaster/runs/${encodeURIComponent(id)}/plan/approve`, { method: "POST", body: JSON.stringify({ workstreams }) });
  }
  puppetReplan(id: string, note: string) {
    return this.req<PuppetRun>(`/api/puppetmaster/runs/${encodeURIComponent(id)}/plan/redo`, { method: "POST", body: JSON.stringify({ note }) });
  }
  /** Step in on one workstream: reply, supervise (again / start now), send-back, approve, discard. */
  puppetWs(id: string, ws: string, action: "reply" | "supervise" | "send-back" | "approve" | "discard", body: Record<string, string> = {}) {
    return this.req<PuppetRun>(`/api/puppetmaster/runs/${encodeURIComponent(id)}/workstreams/${encodeURIComponent(ws)}/${action}`, { method: "POST", body: JSON.stringify(body) });
  }
  puppetRemove(id: string) {
    return this.req<{ ok: true }>(`/api/puppetmaster/runs/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  explorerBranches(id: string) {
    return this.req<{ branches: GitBranch[] }>(this.ex(id, "branches")).then((r) => r.branches);
  }
  files(id: string, q: string) {
    return this.req<{ files: string[] }>(`/api/sessions/${encodeURIComponent(id)}/files?q=${encodeURIComponent(q)}`).then((r) => r.files);
  }
  /** Free up context: the agent summarizes the conversation so far. */
  compact(id: string) {
    return this.req<{ ok: boolean }>(`/api/chat/${encodeURIComponent(id)}/compact`, { method: "POST" });
  }
  /** The models an agent's chats can use (empty: no choice). */
  models(agent: string) {
    return this.req<{ models: ChatModel[]; error?: string }>(`/api/agents/${encodeURIComponent(agent)}/models`).then((r) => r.models);
  }
  /** Switch a running chat's mode now; `applied: false` means it isn't running (the mode goes with the next message). */
  setChatMode(sessionId: string, mode: string) {
    return this.req<{ applied: boolean }>("/api/chat/mode", { method: "POST", body: JSON.stringify({ sessionId, mode }) });
  }
  /** Drop a message queued while the agent works, or send it now (stops the current turn). */
  unqueue(id: string, qid: string) {
    return this.req<{ ok: boolean }>(`/api/chat/${encodeURIComponent(id)}/queue/${encodeURIComponent(qid)}`, { method: "DELETE" });
  }
  sendQueuedNow(id: string, qid: string) {
    return this.req<{ ok: boolean }>(`/api/chat/${encodeURIComponent(id)}/queue/${encodeURIComponent(qid)}/now`, { method: "POST" });
  }
  interrupt(id: string) {
    return this.req<{ ok: boolean }>(`/api/chat/${encodeURIComponent(id)}/interrupt`, { method: "POST" });
  }
  takeover(id: string) {
    return this.req<{ ok: boolean; stopped: boolean }>(`/api/sessions/${encodeURIComponent(id)}/takeover`, { method: "POST" });
  }
  approvals(sessionId?: string) {
    return this.req<{ approvals: Approval[] }>(`/api/approvals${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`).then((r) => r.approvals);
  }
  decide(id: string, decision: "allow" | "deny", scope: "once" | "tool" | "all" = "once", extra: { reply?: AskReply; message?: string } = {}) {
    return this.req<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ decision, scope, ...extra }) });
  }

  settings() {
    return this.req<{ provider: ProviderSettings | null; secretStore: "keychain" | "file" }>("/api/settings");
  }
  saveProvider(body: { kind: ProviderKind; baseUrl: string; model: string; apiKey?: string | null }) {
    return this.req<{ provider: ProviderSettings }>("/api/settings/provider", { method: "PUT", body: JSON.stringify(body) });
  }
  removeProvider() {
    return this.req<{ provider: null }>("/api/settings/provider", { method: "DELETE" });
  }
  testProvider(body: { kind: ProviderKind; baseUrl: string; apiKey?: string }) {
    return this.req<ProviderTest>("/api/settings/provider/test", { method: "POST", body: JSON.stringify(body) });
  }

  connections() {
    return this.req<{ connections: ConnectionInfo[]; hosts: GitHostKindInfo[]; unread: number }>("/api/connections");
  }
  addConnection(body: { kind: GitHostKind; token: string; email?: string; baseUrl?: string }) {
    return this.req<{ connection: ConnectionInfo }>("/api/connections", { method: "POST", body: JSON.stringify(body) }).then((r) => r.connection);
  }
  connectionRepos(id: string) {
    return this.req<{ repos: RepoRef[] }>(`/api/connections/${encodeURIComponent(id)}/repos`).then((r) => r.repos);
  }
  setConnectionRepos(id: string, repos: string[]) {
    return this.req<{ connection: ConnectionInfo }>(`/api/connections/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ repos }) }).then((r) => r.connection);
  }
  removeConnection(id: string) {
    return this.req<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  pollConnection(id: string) {
    return this.req<{ added: number; error?: string }>(`/api/connections/${encodeURIComponent(id)}/poll`, { method: "POST" });
  }
  remoteEvents(params: { repo?: string; type?: string; unread?: boolean } = {}) {
    const q = new URLSearchParams();
    if (params.repo) q.set("repo", params.repo);
    if (params.type) q.set("type", params.type);
    if (params.unread) q.set("unread", "1");
    return this.req<{ events: RemoteEvent[]; unread: number }>(`/api/remote-events?${q}`);
  }
  // ---- the Agenters assistant
  assistant() {
    return this.req<AssistantStatus & { messages: ChatMessage[] }>("/api/assistant");
  }
  askAssistant(text: string) {
    return this.req<{ ok: boolean }>("/api/assistant", { method: "POST", body: JSON.stringify({ text }) });
  }
  stopAssistant() {
    return this.req<{ ok: boolean }>("/api/assistant/stop", { method: "POST" });
  }
  clearAssistant() {
    return this.req<{ ok: boolean }>("/api/assistant", { method: "DELETE" });
  }

  // ---- variants
  variants(project?: string) {
    return this.req<{ variants: VariantInfo[]; root: string }>(`/api/variants${project ? `?project=${encodeURIComponent(project)}` : ""}`);
  }
  /** Returns at once (status "preparing"); with `chat`, its first chat starts by itself when the copy is ready. */
  createVariant(body: { project: string; branch: string; from?: string; withIgnored?: boolean; chat?: { agent?: string; text: string; images?: { mediaType: string; data: string }[]; mode?: string } }) {
    return this.req<VariantInfo>("/api/variants", { method: "POST", body: JSON.stringify(body) });
  }
  /** Branches a variant of `project` can start from (local first, then ones only on its remote). */
  variantBranches(project: string) {
    return this.req<{ current?: string; branches: string[] }>(`/api/variants/branches?project=${encodeURIComponent(project)}`);
  }
  variant(id: string) {
    return this.req<VariantInfo>(`/api/variants/${encodeURIComponent(id)}`);
  }
  convergeVariant(id: string, push: boolean) {
    return this.req<VariantInfo>(`/api/variants/${encodeURIComponent(id)}/converge`, { method: "POST", body: JSON.stringify({ push }) });
  }
  discardVariant(id: string, force: boolean) {
    return this.req<VariantInfo>(`/api/variants/${encodeURIComponent(id)}/discard`, { method: "POST", body: JSON.stringify({ force }) });
  }
  setVariantsRoot(root: string) {
    return this.req<{ root: string }>("/api/settings/variants", { method: "PUT", body: JSON.stringify({ root }) });
  }

  // ---- patrols and beacons
  patrols(scoutId?: string) {
    return this.req<{ patrols: PatrolInfo[] }>(`/api/patrols${scoutId ? `?scout=${encodeURIComponent(scoutId)}` : ""}`).then((r) => r.patrols);
  }
  createPatrol(body: { scoutId: string; name: string; check: string; everyMinutes: number; enabled?: boolean }) {
    return this.req<PatrolInfo>("/api/patrols", { method: "POST", body: JSON.stringify(body) });
  }
  patchPatrol(id: string, body: Partial<{ name: string; check: string; everyMinutes: number; enabled: boolean }>) {
    return this.req<PatrolInfo>(`/api/patrols/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
  }
  deletePatrol(id: string) {
    return this.req<{ ok: boolean }>(`/api/patrols/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  runPatrol(id: string) {
    return this.req<{ ok: boolean }>(`/api/patrols/${encodeURIComponent(id)}/run`, { method: "POST" });
  }
  beacons() {
    return this.req<{ beacons: Beacon[]; unread: number }>("/api/beacons");
  }
  markBeaconsRead(ids: string[] | "all") {
    return this.req<{ ok: boolean; unread: number }>("/api/beacons/read", { method: "POST", body: JSON.stringify({ ids }) });
  }
  closeBeacon(id: string) {
    return this.req<Beacon>(`/api/beacons/${encodeURIComponent(id)}/close`, { method: "POST" });
  }
  prepareBeacon(id: string, isolated: boolean) {
    return this.req<{ cwd: string; prompt: string; handoff: NonNullable<Beacon["handoff"]> }>(`/api/beacons/${encodeURIComponent(id)}/prepare`, { method: "POST", body: JSON.stringify({ isolated }) });
  }
  pushBeacon(id: string) {
    return this.req<{ ok: boolean; branch: string; commits: number; prUrl?: string }>(`/api/beacons/${encodeURIComponent(id)}/push`, { method: "POST" });
  }

  setRepoPatrol(connectionId: string, repo: string, rule: RepoPatrol | null) {
    return this.req<{ connection: ConnectionInfo }>(`/api/connections/${encodeURIComponent(connectionId)}/patrols`, { method: "PUT", body: JSON.stringify({ repo, rule }) });
  }
  eventClones(id: string) {
    return this.req<{ clones: { path: string; remote: string }[]; remembered: string | null }>(`/api/remote-events/${encodeURIComponent(id)}/clones`);
  }
  /** Where a fix can go: your chats in this repo (with their branches), and the folder's branch and who's working in it. */
  handoffTargets(id: string, folder: string) {
    return this.req<HandoffTargets>(`/api/remote-events/${encodeURIComponent(id)}/targets?folder=${encodeURIComponent(folder)}`);
  }
  prepareHandoff(id: string, body: { folder?: string; isolated?: boolean; sessionId?: string }) {
    return this.req<{ cwd: string; prompt: string; handoff: NonNullable<RemoteEvent["handoff"]> }>(`/api/remote-events/${encodeURIComponent(id)}/prepare`, { method: "POST", body: JSON.stringify(body) });
  }
  pushHandoff(id: string) {
    return this.req<{ ok: boolean; branch: string; commits: number; prUrl?: string }>(`/api/remote-events/${encodeURIComponent(id)}/push`, { method: "POST" });
  }
  markRemoteRead(ids: string[] | "all") {
    return this.req<{ unread: number }>("/api/remote-events/read", { method: "POST", body: JSON.stringify(ids === "all" ? { all: true } : { ids }) });
  }

  scoutKits() {
    return this.req<{ kits: ScoutKitInfo[]; agent: string | null }>("/api/scouts/kits");
  }
  scouts() {
    return this.req<{ scouts: ScoutInfo[] }>("/api/scouts").then((r) => r.scouts);
  }
  scout(id: string) {
    return this.req<{ scout: ScoutInfo; missing: string[]; conversations: ScoutConversationSummary[] }>(`/api/scouts/${encodeURIComponent(id)}`);
  }
  createScout(body: ScoutInput) {
    return this.req<{ scout: ScoutInfo }>("/api/scouts", { method: "POST", body: JSON.stringify(body) }).then((r) => r.scout);
  }
  updateScout(id: string, body: ScoutInput) {
    return this.req<{ scout: ScoutInfo }>(`/api/scouts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }).then((r) => r.scout);
  }
  deleteScout(id: string) {
    return this.req<{ ok: boolean }>(`/api/scouts/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  probeScout(body: { kit: string; values: Record<string, string>; secrets: Record<string, string | null>; scoutId?: string }) {
    return this.req<ScoutProbe>("/api/scouts/probe", { method: "POST", body: JSON.stringify(body) });
  }
  askScout(id: string, text: string, conversationId?: string) {
    return this.req<{ conversationId: string }>(`/api/scouts/${encodeURIComponent(id)}/ask`, { method: "POST", body: JSON.stringify({ text, conversationId }) });
  }
  scoutConversation(id: string, cid: string) {
    return this.req<{ summary: ScoutConversationSummary; messages: ChatMessage[]; busy: boolean }>(`/api/scouts/${encodeURIComponent(id)}/conversations/${encodeURIComponent(cid)}`);
  }
  scoutAction(id: string, cid: string, action: "stop" | "interrupt") {
    return this.req<{ ok: boolean }>(`/api/scouts/${encodeURIComponent(id)}/conversations/${encodeURIComponent(cid)}/${action}`, { method: "POST" });
  }

  sessions(params: { status?: string; projects?: string[]; agent?: string; subagents?: boolean } = {}) {
    const q = new URLSearchParams();
    if (params.subagents) q.set("subagents", "1");
    if (params.status) q.set("status", params.status);
    if (params.agent) q.set("agent", params.agent);
    for (const p of params.projects ?? []) q.append("project", p);
    q.set("limit", "500");
    return this.req<{ sessions: Session[] }>(`/api/sessions?${q}`).then((r) => r.sessions);
  }
  session(id: string) {
    return this.req<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`);
  }
  /** The shells a chat's agent has running (dev servers, watchers, …). */
  shells(id: string) {
    return this.req<{ shells: AgentShell[] }>(`/api/sessions/${encodeURIComponent(id)}/shells`).then((r) => r.shells);
  }
  /** Every live chat's running shells. */
  allShells() {
    return this.req<{ chats: ChatShells[] }>("/api/shells").then((r) => r.chats);
  }
  shellTail(id: string, pid: number, bytes = 16_000) {
    return this.req<{ text: string | null; size: number }>(`/api/sessions/${encodeURIComponent(id)}/shells/${pid}/tail?bytes=${bytes}`);
  }
  /** Every agent's MCP servers: for all projects, plus this project's when given. */
  mcp(project?: string) {
    return this.req<{ agents: AgentMcp[] }>(`/api/mcp${project ? `?project=${encodeURIComponent(project)}` : ""}`).then((r) => r.agents);
  }
  addMcp(agent: string, spec: McpServerSpec, scope: string, project?: string) {
    return this.req<{ ok: boolean }>(`/api/mcp/${encodeURIComponent(agent)}`, { method: "POST", body: JSON.stringify({ spec, scope, project }) });
  }
  removeMcp(agent: string, name: string, scope: string, project?: string) {
    const q = new URLSearchParams({ scope, ...(project ? { project } : {}) });
    return this.req<{ ok: boolean }>(`/api/mcp/${encodeURIComponent(agent)}/${encodeURIComponent(name)}?${q}`, { method: "DELETE" });
  }
  setMcpEnabled(agent: string, name: string, enabled: boolean, scope: string, project?: string) {
    return this.req<{ ok: boolean }>(`/api/mcp/${encodeURIComponent(agent)}/${encodeURIComponent(name)}/enabled`, { method: "POST", body: JSON.stringify({ enabled, scope, project }) });
  }
  /** What the chat changed in its project since its latest turn started, or its first. */
  changes(id: string, scope: ChangesScope, summary = false) {
    return this.req<ChatChanges>(`/api/sessions/${encodeURIComponent(id)}/changes?scope=${scope}${summary ? "&summary=1" : ""}`);
  }
  undoChanges(id: string, scope: ChangesScope, paths: string[]) {
    return this.req<{ undone: string[] }>(`/api/sessions/${encodeURIComponent(id)}/changes/undo`, { method: "POST", body: JSON.stringify({ scope, paths }) });
  }
  /** `detached`: you confirmed stopping a server Agenters can't prove the agent started. */
  stopShell(id: string, pid: number, detached = false) {
    return this.req<{ ok: boolean; stopped: number }>(`/api/sessions/${encodeURIComponent(id)}/shells/${pid}/stop${detached ? "?confirm=detached" : ""}`, { method: "POST" });
  }
  events(id: string, includeSubagents: boolean) {
    return this.req<{ events: AgentEvent[] }>(`/api/sessions/${encodeURIComponent(id)}/events?includeSubagents=${includeSubagents ? 1 : 0}`).then((r) => r.events);
  }
  /** Remove a chat from Agenters (the agent's own history files are kept). */
  deleteSession(id: string) {
    return this.req<{ ok: boolean; removed: number }>(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  rename(id: string, name: string) {
    return this.req<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) });
  }
  search(q: string) {
    return this.req<{ hits: { session: Session; events: AgentEvent[] }[] }>(`/api/search?q=${encodeURIComponent(q)}`).then((r) => r.hits);
  }

  /** Server-sent events over fetch, so the token goes in a header rather than the URL. */
  stream(onEvent: (type: string, data: unknown) => void, onState: (connected: boolean) => void): () => void {
    let stopped = false;
    let ctrl: AbortController;
    const loop = async () => {
      while (!stopped) {
        ctrl = new AbortController();
        try {
          const r = await fetch("/api/stream", { headers: { authorization: `Bearer ${this.token}` }, signal: ctrl.signal });
          if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
          onState(true);
          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const frame = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const type = /^event: (.+)$/m.exec(frame)?.[1];
              const data = /^data: (.+)$/m.exec(frame)?.[1];
              if (type && data) onEvent(type, JSON.parse(data));
            }
          }
        } catch {
          /* reconnect below */
        }
        onState(false);
        if (!stopped) await new Promise((r) => setTimeout(r, 2000));
      }
    };
    void loop();
    return () => {
      stopped = true;
      ctrl?.abort();
    };
  }
}

/** GET /api/remote-events/:id/targets */
export interface HandoffTargets {
  /** The branch the event is about (a failed pipeline: the branch it ran on). */
  branch: string | null;
  folder: { path: string; branch: string | null; working: { id: string; name: string | null; agent: string }[] } | null;
  chats: { id: string; name: string | null; agent: string; activity: SessionActivity; cwd: string | null; branch: string | null; inTerminal: boolean }[];
}
