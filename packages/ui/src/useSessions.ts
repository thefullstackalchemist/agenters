import { useCallback, useEffect, useState } from "react";
import type { Api, Project, Session } from "./api";

/** The chat list (one agent's, or every agent's), the projects, and how many chats each agent has. */
export function useSessions(api: Api, agent: string | null) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [agentCounts, setAgentCounts] = useState<{ agent: string; sessions: number }[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    api.sessions({ agent: agent ?? undefined }).then(
      (s) => (setSessions(s), setError(null)),
      (e: Error) => setError(e.message),
    );
    api.projectsWithAgents().then((r) => (setProjects(r.projects), setAgentCounts(r.agents)), () => {});
  }, [api, agent]);
  useEffect(reload, [reload]);

  return { sessions, projects, agentCounts, error, reload };
}

/**
 * The daemon's live stream: hands every event to api.subscribe listeners, and calls `onChange` (debounced)
 * when chats change. `tick` counts those changes, for views that reload with them.
 */
export function useLiveUpdates(api: Api, onChange: () => void) {
  const [connected, setConnected] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    const stop = api.stream((type, data) => {
      api.dispatch(type, data);
      if (type === "chat" && (data as { event?: { type?: string } }).event?.type === "delta") return; // too chatty to refresh lists
      if (!["event", "session", "sessions", "chat", "live"].includes(type)) return; // terminal sessions starting or stopping arrive as "live"
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (onChange(), setTick((t) => t + 1)), 400);
    }, setConnected);
    return () => (window.clearTimeout(timer), stop());
  }, [api, onChange]);
  return { connected, tick };
}
