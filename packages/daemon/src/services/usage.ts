import type { AgentAdapter, UsageState } from "@agenters/core";

/**
 * Plan usage per agent (adapter.usage: Claude Code's /usage, Cursor's `grok usage`). Fetched on demand and,
 * while someone is watching, every `pollMs`. Never more than once a minute per agent unless forced;
 * concurrent callers share one fetch.
 */
export class UsageService {
  private states = new Map<string, UsageState>();
  private inflight = new Map<string, Promise<UsageState | undefined>>();
  private timer?: NodeJS.Timeout;

  constructor(
    private adapters: Map<string, AgentAdapter>,
    private onUpdate: (u: UsageState) => void,
    readonly pollMs: number,
    watching: () => boolean,
  ) {
    if (pollMs > 0) {
      this.timer = setInterval(() => watching() && void this.refreshAll(), pollMs);
      this.timer.unref();
    }
  }

  /** Agents that can report usage here (installed and set up). The first is the main one. */
  agents(): AgentAdapter[] {
    return [...this.adapters.values()].filter((a) => a.usage && (a.usage.available?.() ?? true));
  }

  /** The main agent's usage (the first that reports it), kept for callers that show one. */
  get current(): UsageState | undefined {
    const first = this.agents()[0];
    return first && this.states.get(first.id);
  }

  refresh(force = false, agentId?: string): Promise<UsageState | undefined> {
    const adapter = agentId ? this.agents().find((a) => a.id === agentId) : this.agents()[0];
    if (!adapter?.usage) return Promise.resolve(undefined);
    const last = this.states.get(adapter.id);
    if (!force && last && Date.now() - Date.parse(last.at) < 60_000) return Promise.resolve(last);
    let p = this.inflight.get(adapter.id);
    if (!p) {
      const at = () => new Date().toISOString();
      p = adapter.usage
        .fetch()
        .then(
          (info): UsageState => ({ agent: adapter.id, at: at(), info }),
          (e: Error): UsageState => ({ agent: adapter.id, at: at(), error: e.message, info: this.states.get(adapter.id)?.info }),
        )
        .then((u) => {
          this.states.set(adapter.id, u);
          this.inflight.delete(adapter.id);
          this.onUpdate(u);
          return u;
        });
      this.inflight.set(adapter.id, p);
    }
    return p;
  }

  refreshAll(force = false): Promise<UsageState[]> {
    return Promise.all(this.agents().map((a) => this.refresh(force, a.id))).then((l) => l.filter((u): u is UsageState => !!u));
  }

  /** The last result, fetching once if there is none and polling is on. */
  async get(agentId?: string): Promise<UsageState | undefined> {
    const id = agentId ?? this.agents()[0]?.id;
    const last = id ? this.states.get(id) : undefined;
    return last ?? (this.pollMs > 0 ? this.refresh(false, id) : undefined);
  }

  close(): void {
    clearInterval(this.timer);
  }
}
