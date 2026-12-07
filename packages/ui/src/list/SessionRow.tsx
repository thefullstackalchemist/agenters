import { ACTIVITY_LABEL } from "@agenters/shared";
import type { Session } from "../api";
import { AgentMark } from "../agents";
import { timeAgo } from "../format";
import { go } from "../routes";

/** One chat in the list: its agent's mark, name, when, status and branch. */
export function SessionRow({ s, selected }: { s: Session; selected: boolean }) {
  return (
    <button className={`session-row ${selected ? "selected" : ""}`} onClick={() => go.session(s.id)}>
      <div className="row-top">
        <AgentMark agent={s.agent} activity={s.activity} />
        <span className="name">{s.name ?? <em>Untitled chat</em>}</span>
        <span className="when" title={s.last_seen}>
          {timeAgo(s.last_seen)}
        </span>
      </div>
      <div className="row-meta">
        <span className={`activity-label ${s.activity}`}>{ACTIVITY_LABEL[s.activity]}</span>
        {s.origin === "agenters" && <span className="badge mine">Agenters</span>}
        {s.git_branch && <span className="branch">⎇ {s.git_branch}</span>}
      </div>
    </button>
  );
}
