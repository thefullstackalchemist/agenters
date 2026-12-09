import { ACTIVITY_LABEL } from "@agenters/shared";
import type { Session } from "../api";
import { AgentMark } from "../agents";
import { timeAgo } from "../format";
import { go } from "../routes";

/** One chat in the list: its agent's mark, name, when, status and branch. */
export function SessionRow({ s, selected, finished }: { s: Session; selected: boolean; finished?: boolean }) {
  return (
    <button className={`session-row ${selected ? "selected" : ""} ${finished ? "finished" : ""}`} onClick={() => go.session(s.id)} title={finished ? "Finished: open to see what it did" : undefined}>
      <div className="row-top">
        <AgentMark agent={s.agent} activity={s.activity} />
        <span className="name">{s.name ?? <em>Untitled chat</em>}</span>
        <span className="when" title={s.last_seen}>
          {timeAgo(s.last_seen)}
        </span>
      </div>
      <div className="row-meta">
        <span className={`activity-label ${s.activity}`}>{finished ? "Done" : ACTIVITY_LABEL[s.activity]}</span>
        {s.origin === "agenters" && <span className="badge mine">Agenters</span>}
        {s.git_branch && <span className="branch">⎇ {s.git_branch}</span>}
      </div>
    </button>
  );
}
