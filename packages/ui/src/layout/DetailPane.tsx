import { GraphView } from "../GraphView";
import type { Api, Project } from "../api";
import { go, type Route } from "../routes";
import { SessionView } from "../SessionView";
import { VariantProgress } from "../VariantProgress";
import { AssistantView } from "../AssistantView";
import { SearchView } from "../SearchView";
import { NewChat } from "../NewChat";
import { SettingsView } from "../SettingsView";
import { ActivityView } from "../ActivityView";
import { ScoutsHome } from "../scouts/ScoutsHome";
import { ScoutSetup } from "../scouts/ScoutSetup";
import { ScoutView } from "../scouts/ScoutView";
import { PuppetmasterView } from "../puppet/PuppetmasterView";
import { KeysView } from "../KeysView";
import { LinearView } from "../linear/LinearView";

/** Pages that fill the pane edge to edge (they have their own header and scrolling). */
const FLUSH = new Set<Route["name"]>(["session", "scout", "assistant"]);

/** The right-hand pane: whatever the address points at. */
export function DetailPane({ api, route, tick, projects, onChanged }: { api: Api; route: Route; tick: number; projects: Project[]; onChanged: () => void }) {
  return (
    <section className={`pane detail-pane ${FLUSH.has(route.name) ? "flush" : ""}`}>
      <Page api={api} route={route} tick={tick} projects={projects} onChanged={onChanged} />
    </section>
  );
}

function Page({ api, route, tick, projects, onChanged }: { api: Api; route: Route; tick: number; projects: Project[]; onChanged: () => void }) {
  switch (route.name) {
    case "session":
      return <SessionView key={route.id} api={api} id={route.id} tab={route.tab} tick={tick} onChanged={onChanged} />;
    case "variant":
      return <VariantProgress key={route.id} api={api} id={route.id} />;
    case "assistant":
      return <AssistantView api={api} />;
    case "search":
      return <SearchView api={api} q={route.q} tick={tick} />;
    case "new":
      return <NewChat key={`${route.cwd ?? ""}/${route.agent ?? ""}`} api={api} projects={projects} project={route.cwd ?? null} agent={route.agent} />;
    case "settings":
      return <SettingsView api={api} />;
    case "activity":
      return <ActivityView api={api} />;
    case "graph":
      return <GraphView api={api} tick={tick} />;
    case "scouts":
      return <ScoutsHome api={api} />;
    case "puppetmaster":
      return <PuppetmasterView api={api} />;
    case "linear":
      return <LinearView api={api} projects={projects} />;
    case "keys":
      return <KeysView api={api} />;
    case "scout-new":
      return <ScoutSetup key={`new-${route.kit}`} api={api} projects={projects} kitId={route.kit} />;
    case "scout-edit":
      return <ScoutSetup key={`edit-${route.id}`} api={api} projects={projects} scoutId={route.id} />;
    case "scout":
      return <ScoutView key={route.id} api={api} id={route.id} conversation={route.conversation} />;
    case "list":
      return (
        <div className="empty-detail">
          <div>
            <p>Pick a chat, or start a new one.</p>
            <button className="primary" onClick={() => go.newChat()}>
              + New chat
            </button>
          </div>
        </div>
      );
  }
}
