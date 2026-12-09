import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ACTIVITY_LABEL, fallbackBrand, type AgentBrand, type SessionActivity } from "@agenters/shared";
import type { AgentInfo, Api } from "./api";
import { AgentGlyph } from "./components/AgentGlyph";

/**
 * The installed agents (GET /api/agents): names, brands, slash commands. Loaded once and refreshed when a
 * chat starts (that's when an agent reports its commands). Everything agent-specific in the UI reads
 * from here instead of hard-coding an agent.
 */
interface Agents {
  list: AgentInfo[];
  get(id: string): AgentInfo | undefined;
  brand(id: string): AgentBrand;
  reload(): void;
}

const Ctx = createContext<Agents>({ list: [], get: () => undefined, brand: (id) => fallbackBrand(id), reload: () => {} });

export function AgentsProvider({ api, children }: { api: Api; children: ReactNode }) {
  const [list, setList] = useState<AgentInfo[]>([]);
  const reload = useCallback(() => void api.agents().then(setList, () => {}), [api]);
  // Until it loads (e.g. the daemon is still starting), keep trying: without it chats lose their modes and commands.
  useEffect(() => {
    let tries = 0;
    let timer: number | undefined;
    const load = () =>
      api.agents().then(setList, () => {
        if (++tries < 30) timer = window.setTimeout(load, Math.min(1000 * tries, 5000));
      });
    void load();
    return () => window.clearTimeout(timer);
  }, [api]);
  useEffect(() => api.subscribe((type, data) => type === "chat" && (data as { event?: { type?: string } }).event?.type === "started" && reload()), [api, reload]);
  const value = useMemo<Agents>(() => {
    const byId = new Map(list.map((a) => [a.id, a]));
    return { list, reload, get: (id) => byId.get(id), brand: (id) => byId.get(id)?.brand ?? fallbackBrand(id) };
  }, [list, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAgents = () => useContext(Ctx);

/** A session's agent mark: brand colour while active, turning while it works, pulsing while it waits. */
export function AgentMark({ agent, activity, size = 16 }: { agent: string; activity: SessionActivity; size?: number }) {
  const brand = useAgents().brand(agent);
  const active = activity === "working" || activity === "waiting" || activity === "terminal";
  return (
    <span className={`agent-mark ${activity}`} title={`${brand.displayName} · ${ACTIVITY_LABEL[activity]}`}>
      <AgentGlyph brand={brand} size={size} active={active} motion={activity === "working" ? "spin" : activity === "waiting" ? "breathe" : undefined} />
    </span>
  );
}
