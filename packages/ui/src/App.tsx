import { ProjectNamesProvider } from "./projectNames";
import { useFinished } from "./useFinished";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Api, takeToken } from "./api";
import { AgentsProvider } from "./agents";
import { HubLogo } from "./components/HubLogo";
import { ThemeSwitch } from "./ThemeSwitch";
import { DetailPane } from "./layout/DetailPane";
import { Resizer, useListWidth } from "./layout/Resizer";
import { TopBar } from "./layout/TopBar";
import { ListPane } from "./list/ListPane";
import { HUB_TAB } from "./list/AgentTabs";
import { useRoute } from "./routes";
import { useStoredString } from "./storage";
import { useLiveUpdates, useSessions } from "./useSessions";

/** Needs the local access token (from `agenters open`); without it, says how to get in. */
export function App() {
  const [token] = useState(takeToken);
  const api = useMemo(() => (token ? new Api(token) : null), [token]);
  if (!api) return <Gate />;
  return (
    <AgentsProvider api={api}>
      <ProjectNamesProvider api={api}>
        <Shell api={api} />
      </ProjectNamesProvider>
    </AgentsProvider>
  );
}

/** The app: top bar, then the chat list | the page you're on. */
function Shell({ api }: { api: Api }) {
  const route = useRoute();
  const [agent, setAgent] = useStoredString("agenters.agent"); // the tab: an agent, HUB_TAB, or null for every agent
  const { sessions, projects, agentCounts, error, reload } = useSessions(api, agent === HUB_TAB ? null : agent);
  const finished = useFinished(sessions, route.name === "session" ? route.id : undefined);
  const { connected, tick } = useLiveUpdates(api, reload);
  const [listWidth, setListWidth] = useListWidth();
  const hooksMissing = useHooksMissing(api);
  useShortcuts();
  useMinuteTick();

  // The agent has no chats any more (all deleted): back to every agent.
  useEffect(() => {
    if (agent && agent !== HUB_TAB && agentCounts.length && !agentCounts.some((a) => a.agent === agent)) setAgent(null);
  }, [agent, agentCounts]);

  return (
    <div className={`app ${route.name !== "list" ? "has-detail" : ""}`}>
      <TopBar api={api} route={route} connected={connected} />
      {error && <div className="banner">Could not reach the daemon: {error}</div>}
      {hooksMissing.length > 0 && (
        <div className="banner warn">
          {hooksMissing.join(", ")} hooks aren't installed, so terminal sessions won't be recorded live. Run <code>agenters init</code> or use the menu-bar app's settings.
        </div>
      )}
      <main className="panes" style={{ "--list-w": `${listWidth}px` } as CSSProperties}>
        <ListPane api={api} route={route} sessions={sessions} finished={finished} projects={projects} agentsWithChats={agentCounts.map((c) => c.agent)} agent={agent} onAgent={setAgent} />
        <Resizer width={listWidth} onChange={setListWidth} />
        <DetailPane api={api} route={route} tick={tick} projects={projects} onChanged={reload} />
      </main>
    </div>
  );
}

function Gate() {
  return (
    <div className="gate">
      <div className="gate-theme">
        <ThemeSwitch />
      </div>
      <HubLogo />
      <h1>Open Agenters from your terminal</h1>
      <p>
        The UI needs your local access token. Run <code>agenters open</code>, or open the link printed by <code>agenters url</code>.
      </p>
    </div>
  );
}

/** Agents installed here whose hooks aren't. */
function useHooksMissing(api: Api): string[] {
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => {
    api.agents().then((a) => setMissing(a.filter((x) => x.hooksInstalled === false).map((x) => x.displayName)), () => {});
  }, [api]);
  return missing;
}

/** ⌘K (Ctrl+K): talk to Agenters from anywhere in the app. */
function useShortcuts() {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        location.hash = "/agenters";
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}

/** Re-render every 30s so "5m ago" labels stay current. */
function useMinuteTick() {
  const [, setNow] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setNow((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);
}
