import type { Api, Project, Session } from "../api";
import type { Route } from "../routes";
import { usePendingVariants } from "../VariantProgress";
import { AgentTabs, HUB_TAB } from "./AgentTabs";
import { HubList } from "./HubList";
import { PreparingRows } from "./PreparingRows";
import { ProjectGroups } from "./ProjectGroups";

/**
 * The left-hand pane: the tabs on top; under an agent tab (or All), variants being made and the chats grouped
 * by project; under the Agenters tab, its own chat, scouts and activity.
 */
export function ListPane({
  api,
  route,
  sessions,
  finished,
  projects,
  agentsWithChats,
  agent,
  onAgent,
}: {
  api: Api;
  route: Route;
  sessions: Session[];
  /** Chats that finished a turn you haven't looked at. */
  finished: Set<string>;
  projects: Project[];
  agentsWithChats: string[];
  agent: string | null;
  onAgent: (agent: string | null) => void;
}) {
  const preparing = usePendingVariants(api);
  if (agent === HUB_TAB)
    return (
      <section className="pane list-pane">
        <div className="list-head">
          <AgentTabs withChats={agentsWithChats} selected={agent} onChange={onAgent} />
        </div>
        <HubList api={api} route={route} />
      </section>
    );
  return (
    <section className="pane list-pane">
      <div className="list-head">
        <AgentTabs withChats={agentsWithChats} selected={agent} onChange={onAgent} />
      </div>
      <PreparingRows variants={preparing} selected={route.name === "variant" ? route.id : undefined} />
      {sessions.length > 0 ? (
        <ProjectGroups api={api} sessions={sessions} finished={finished} selectedId={route.name === "session" ? route.id : undefined} projects={projects} agent={agent} onAgent={onAgent} />
      ) : (
        preparing.length === 0 && (
          <div className="empty">
            <p>
              <strong>No chats here yet.</strong> Start one with <strong>+</strong> next to the search, or keep using your agent in a terminal and it shows up here.
            </p>
          </div>
        )
      )}
    </section>
  );
}
