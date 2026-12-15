/**
 * What the desktop app knows about the daemon, shaped as the DesktopState its windows render: agents and
 * their brands, sessions with an agent running, pending approvals, plan usage. Refreshed from the API
 * when the event stream says something changed; no periodic polling of the session list.
 */
import { ASK_TITLE, baseName, fallbackBrand, type AgentBrand, type DesktopState, type RunningSession, type SessionActivity, type UsageState } from "@agenters/shared";
import type { DaemonClient } from "./daemon-client.js";

export interface PendingApproval {
  id: string;
  sessionId: string;
  agent: string;
  summary: string;
  tool?: string;
  canRemember?: boolean;
  ask?: { kind: "questions" | "plan" | "form" | "url" };
}
interface AgentRow {
  id: string;
  displayName: string;
  brand: AgentBrand;
  hooksInstalled: boolean | null;
}
interface SessionRowLite {
  id: string;
  agent: string;
  name: string | null;
  cwd: string | null;
  project_dir: string | null;
  activity: SessionActivity;
}

export const stripPermissionPrefix = (s: string) => s.replace(/^Permission requested: /, "");

export class DesktopModel {
  agents: AgentRow[] = [];
  sessions: RunningSession[] = [];
  readonly pending = new Map<string, PendingApproval>();
  private usage: DesktopState["usage"] = { limits: [] };
  private timer?: NodeJS.Timeout;

  constructor(
    private client: DaemonClient,
    private onChange: (s: DesktopState) => void,
  ) {}

  get state(): DesktopState {
    return {
      daemonUp: this.client.up,
      agents: this.agents.map((a) => a.brand),
      sessions: this.sessions,
      approvals: [...this.pending.values()].map((p) => {
        const s = this.sessions.find((x) => x.id === p.sessionId);
        return {
          id: p.id,
          sessionId: p.sessionId,
          agent: p.agent,
          title: `${s?.name ?? this.agentName(p.agent)} ${p.ask ? ASK_TITLE[p.ask.kind] : "wants permission"}`,
          detail: stripPermissionPrefix(p.summary),
          project: s?.project ?? "",
          asks: p.ask?.kind,
          tool: p.tool,
          canRemember: p.canRemember,
        };
      }),
      usage: this.usage,
    };
  }

  agentName(id: string): string {
    return this.agents.find((a) => a.id === id)?.displayName ?? fallbackBrand(id).displayName;
  }

  emit(): void {
    this.onChange(this.state);
  }

  /** Coalesce bursts of stream events into one refresh. */
  refreshSoon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refreshSessions(), 300);
  }

  async refreshAgents(): Promise<void> {
    const r = await this.client.get<{ agents: AgentRow[] }>("/api/agents");
    if (r) this.agents = r.agents;
    this.emit();
  }

  async refreshSessions(): Promise<void> {
    const r = await this.client.get<{ sessions: SessionRowLite[] }>("/api/sessions?active=1&limit=500");
    if (r)
      this.sessions = r.sessions.map((s) => ({ id: s.id, agent: s.agent, name: s.name ?? "Untitled chat", project: baseName(s.project_dir ?? s.cwd), activity: s.activity }));
    this.emit();
  }

  async refreshUsage(force = false): Promise<void> {
    const r = await this.client.get<{ usage: UsageState | null }>(`/api/usage${force ? "?refresh=1" : ""}`);
    if (r?.usage) this.setUsage(r.usage, true);
    else this.emit();
  }

  /** The agent the panel shows usage for: the main one, as /api/usage reports it. */
  private usageAgent?: string;

  setUsage(u: UsageState, main = false): void {
    if (main) this.usageAgent = u.agent;
    else if (this.usageAgent && u.agent !== this.usageAgent) return; // another agent's usage (e.g. Cursor's)
    this.usage = { limits: u.info?.limits ?? this.usage.limits, at: u.info?.fetchedAt ?? u.at, error: u.error };
    this.emit();
  }

  addApproval(a: PendingApproval): void {
    this.pending.set(a.id, a);
    this.emit();
  }
  removeApproval(id: string): void {
    this.pending.delete(id);
    this.emit();
  }
  clearApprovals(): void {
    this.pending.clear();
    this.emit();
  }

  session(id: string | undefined): RunningSession | undefined {
    return this.sessions.find((s) => s.id === id);
  }
}
