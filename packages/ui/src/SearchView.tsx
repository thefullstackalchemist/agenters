import { useEffect, useState } from "react";
import type { AgentEvent, Api, Session } from "./api";
import { shortPath, timeAgo } from "./format";
import { AgentMark, useAgents } from "./agents";
import { Timeline } from "./Timeline";
import { go } from "./routes";

export function SearchView({ api, q, tick }: { api: Api; q: string; tick: number }) {
  const agents = useAgents();
  const [hits, setHits] = useState<{ session: Session; events: AgentEvent[] }[] | null>(null);
  useEffect(() => {
    let live = true;
    if (!q) return setHits([]);
    api.search(q).then((h) => live && setHits(h), () => live && setHits([]));
    return () => {
      live = false;
    };
  }, [api, q, tick]);

  return (
    <article className="detail">
      <button className="back" onClick={go.home}>
        ← Sessions
      </button>
      <h1 className="search-title">
        Results for “{q}” {hits && <span className="count">{hits.length}</span>}
      </h1>
      {!hits ? (
        <div className="empty">Searching…</div>
      ) : hits.length === 0 ? (
        <div className="empty">Nothing matched. Search looks at session names, folders, branches, prompts, commands and file paths.</div>
      ) : (
        <ul className="hits">
          {hits.map(({ session: s, events }) => (
            <li key={s.id} className="hit">
              <button className="hit-head" onClick={() => go.session(s.id)}>
                <AgentMark agent={s.agent} activity={s.activity} />
                <span className="name">{s.name ?? "Untitled session"}</span>
                <span className="muted">
                  {s.kind === "subagent" ? "subagent · " : ""}
                  {agents.get(s.agent)?.displayName ?? s.agent} · {shortPath(s.cwd)} · {timeAgo(s.last_seen)}
                </span>
              </button>
              {events.length > 0 && <Timeline events={events} />}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
