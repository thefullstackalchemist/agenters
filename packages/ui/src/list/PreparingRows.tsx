import type { VariantInfo } from "../api";
import { useAgents } from "../agents";
import { ProjectPill } from "../ProjectPill";
import { goVariant, variantStatusText } from "../VariantProgress";

/** Variants being made (their chat starts when ready), above the chats. */
export function PreparingRows({ variants, selected }: { variants: VariantInfo[]; selected?: string }) {
  const agents = useAgents();
  if (!variants.length) return null;
  const agentName = agents.list.find((a) => a.capabilities.chat)?.displayName ?? "the agent";
  return (
    <ul className="sessions preparing">
      {variants.map((v) => {
        const status = variantStatusText(v, agentName);
        return (
          <li key={v.id}>
            <button className={`session-row ${v.id === selected ? "selected" : ""}`} onClick={() => goVariant(v.id)}>
              <div className="row-top">
                {status === "Failed" ? <span className="variant-mark failed">!</span> : <span className="spinner" aria-hidden="true" />}
                <span className="name">New chat in a variant</span>
              </div>
              <div className="row-meta">
                <span className={`activity-label ${status === "Failed" ? "ended" : "working"}`}>{status}</span>
                <span className="branch">⎇ {v.branch}</span>
                <ProjectPill dir={v.project} />
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
