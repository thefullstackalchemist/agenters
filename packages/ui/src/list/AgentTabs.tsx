import { useAgents } from "../agents";
import { AgentGlyph } from "../components/AgentGlyph";
import { HubLogo } from "../components/HubLogo";
import allAgentsIcon from "../assets/all-agents.png";
import { MaskIcon } from "../components/MaskIcon";

/** The tab for Agenters' own things (its chat, scouts, activity) rather than an agent's chats. */
export const HUB_TAB = "agenters";


/**
 * Logo tabs over the list: All (every agent's chats), each agent that's installed or has chats, then
 * Agenters (its chat, scouts and activity).
 */
export function AgentTabs({ withChats, selected, onChange }: { withChats: string[]; selected: string | null; onChange: (agent: string | null) => void }) {
  const agents = useAgents();
  const shown = agents.list.filter((a) => a.hooksInstalled !== null || withChats.includes(a.id));
  return (
    <nav className="agent-tabs" role="tablist" aria-label="Agents">
      <button role="tab" className={`agent-tab ${!selected ? "active" : ""}`} aria-selected={!selected} title="All agents" onClick={() => onChange(null)}>
        <MaskIcon src={allAgentsIcon} size={20} className="all-agents-icon" />
      </button>
      {shown.map((a) => (
        <button key={a.id} role="tab" className={`agent-tab ${selected === a.id ? "active" : ""}`} aria-selected={selected === a.id} title={a.displayName} onClick={() => onChange(a.id)}>
          <AgentGlyph brand={a.brand} size={20} active />
        </button>
      ))}
      <button role="tab" className={`agent-tab ${selected === HUB_TAB ? "active" : ""}`} aria-selected={selected === HUB_TAB} title="Agenters: its chat, scouts and activity" onClick={() => onChange(HUB_TAB)}>
        <HubLogo className="agent-tab-hub" />
      </button>
    </nav>
  );
}
