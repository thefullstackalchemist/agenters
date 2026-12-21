import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentEvent, Api, SessionDetail } from "./api";
import { ACTIVITY_LABEL } from "@agenters/shared";
import { dateTime, shortPath, timeAgo } from "./format";
import { AgentMark, useAgents } from "./agents";
import { CATEGORIES, Timeline, categoryOf, type Category } from "./Timeline";
import { ChatView } from "./chat/ChatView";
import { ChangesView } from "./ChangesView";
import { ContextView } from "./ContextView";
import { ProjectPill } from "./ProjectPill";
import { FilesTab } from "./files/FilesTab";
import { go, type SessionTab as Tab } from "./routes";
import { useVariantFor, VariantBar } from "./Variants";

const TAB_LABEL: Record<Tab, string> = { chat: "Chat", changes: "Changes", files: "Files", timeline: "Timeline", context: "Context" };

/** A chat's page: header, then its tabs (Chat | Changes | Timeline | Context). The tab is part of the address. */
export function SessionView({ api, id, tab = "chat", tick, onChanged }: { api: Api; id: string; tab?: Tab; tick: number; onChanged: () => void }) {
  const agents = useAgents();
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const { variant, reload: reloadVariant } = useVariantFor(api, detail?.session.project_dir ?? null, detail?.session.cwd ?? null);

  const load = useCallback(() => {
    api.session(id).then(
      (d) => (setDetail(d), setError(null)),
      (e: Error) => setError(e.message),
    );
  }, [api, id]);
  useEffect(load, [load, tick]);

  const onSessionChange = useCallback(() => {
    load();
    onChanged();
  }, [load, onChanged]);

  if (error) return <div className="empty">Could not load session: {error}</div>;
  if (!detail) return <div className="empty">Loading…</div>;

  const s = detail.session;
  const tabs: Tab[] = s.kind === "session" ? ["chat", "changes", ...(s.cwd ? (["files"] as const) : []), "timeline", "context"] : ["timeline", "context"];
  const active = tabs.includes(tab) ? tab : tabs[0]!;

  return (
    <article className="detail session-detail">
      <header className="detail-head compact">
        <button className="back" onClick={go.home}>
          ← Sessions
        </button>
        <div className="title-line">
          <Rename name={s.name} onSave={async (n) => (await api.rename(s.id, n), onSessionChange())} />
          <ProjectPill dir={s.project_dir ?? s.cwd} interactive />
          <span className={`activity-label ${s.activity}`}>
            <AgentMark agent={s.agent} activity={s.activity} size={14} /> {ACTIVITY_LABEL[s.activity]}
          </span>
          <button className="ghost info-toggle" onClick={() => setShowInfo(!showInfo)} aria-expanded={showInfo}>
            {showInfo ? "Hide details" : "Details"}
          </button>
          {s.kind === "session" && (
            <button
              className="ghost danger"
              title="Remove this chat from Agenters"
              onClick={async () => {
                const label = s.name ?? "this chat";
                if (!confirm(`Delete “${label}” from Agenters?\n\nIts timeline and subagents are removed from Agenters. ${agents.get(s.agent)?.displayName ?? "The agent"}'s own history files are not touched, and the chat won't be re-imported. If you open it again in a terminal, it comes back.`)) return;
                try {
                  await api.deleteSession(s.id);
                  onChanged();
                  go.home();
                } catch (e) {
                  alert((e as Error).message);
                }
              }}
            >
              Delete
            </button>
          )}
        </div>
        <div className="subline mono">
          {agents.get(s.agent)?.displayName ?? s.agent} · {shortPath(s.cwd)}
          {s.git_branch ? ` · ⎇ ${s.git_branch}` : ""} · {timeAgo(s.last_seen)}
        </div>
        {showInfo && (
          <dl className="facts">
            <div>
              <dt>Started</dt>
              <dd>{dateTime(s.started_at)}</dd>
            </div>
            <div className="wide">
              <dt>Directory</dt>
              <dd className="mono">{s.cwd ?? "—"}</dd>
            </div>
            <div>
              <dt>Recorded by</dt>
              <dd>{s.origin === "agenters" ? "Started in Agenters" : s.origin === "history" ? "Imported history" : "Live hooks"}</dd>
            </div>
            <div className="wide">
              <dt>Session ID</dt>
              <dd className="mono">{s.external_id}</dd>
            </div>
            {(detail.parent || detail.forkedFrom) && (
              <div className="wide">
                <dt>Lineage</dt>
                <dd>
                  {detail.parent && (
                    <a href={`#/s/${encodeURIComponent(detail.parent.id)}`}>Subagent of {detail.parent.name ?? "parent"}</a>
                  )}
                  {detail.forkedFrom && (
                    <a href={`#/s/${encodeURIComponent(detail.forkedFrom.id)}`}>Continues {detail.forkedFrom.name ?? "previous session"}</a>
                  )}
                </dd>
              </div>
            )}
          </dl>
        )}
        {variant && <VariantBar api={api} variant={variant} onChanged={reloadVariant} />}
        <nav className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" aria-selected={active === t} className={`tab ${active === t ? "active" : ""}`} onClick={() => go.session(s.id, t)}>
              {TAB_LABEL[t]}
              {t === "timeline" && detail.children.length > 0 ? ` · ${detail.children.length} subagent${detail.children.length > 1 ? "s" : ""}` : ""}
            </button>
          ))}
        </nav>
      </header>

      <div className={`tab-body ${active === "chat" || active === "files" ? "is-chat" : ""}`}>
        {active === "chat" && <ChatView api={api} session={s} onSessionChange={onSessionChange} />}
        {active === "changes" && <ChangesView api={api} sessionId={s.id} tick={tick} busy={s.chat?.busy} />}
        {active === "files" && <FilesTab api={api} sessionId={s.id} tick={tick} />}
        {active === "timeline" && <TimelineTab api={api} detail={detail} tick={tick} />}
        {active === "context" && <ContextView api={api} sessionId={s.id} tick={tick} />}
      </div>
    </article>
  );
}

function TimelineTab({ api, detail, tick }: { api: Api; detail: SessionDetail; tick: number }) {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [cat, setCat] = useState<Category>("all");
  const [withSubagents, setWithSubagents] = useState(true);
  const s = detail.session;
  useEffect(() => {
    api.events(s.id, withSubagents).then(setEvents, () => {});
  }, [api, s.id, tick, withSubagents]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: events.length };
    for (const e of events) c[categoryOf(e.type)] = (c[categoryOf(e.type)] ?? 0) + 1;
    return c;
  }, [events]);
  const childNames = new Map(detail.children.map((c) => [c.id, c.name ?? "subagent"]));
  const shown = cat === "all" ? events : events.filter((e) => categoryOf(e.type) === cat);
  return (
    <div className="timeline-tab">
      {events.length === 0 && s.origin === "history" ? (
        <div className="empty">This session happened before Agenters was recording, so there's no audit timeline. The Chat and Changes tabs come from the agent's own transcript.</div>
      ) : (
        <>
          <div className="timeline-tools">
            <div className="chips">
              {(Object.keys(CATEGORIES) as Category[]).map((c) => (
                <button key={c} className={`chip ${cat === c ? "active" : ""}`} onClick={() => setCat(c)} disabled={c !== "all" && !counts[c]}>
                  {CATEGORIES[c]} {counts[c] ? <span className="count">{counts[c]}</span> : null}
                </button>
              ))}
            </div>
            {detail.children.length > 0 && (
              <label className="toggle">
                <input type="checkbox" checked={withSubagents} onChange={(e) => setWithSubagents(e.target.checked)} />
                Include subagent activity
              </label>
            )}
          </div>
          <Timeline events={shown} showSession={(sid) => (sid !== s.id ? childNames.get(sid) : undefined)} />
          {detail.children.length > 0 && (
            <div className="subagents">
              <h3>Subagents</h3>
              <ul>
                {detail.children.map((c) => (
                  <li key={c.id}>
                    <a href={`#/s/${encodeURIComponent(c.id)}`}>{c.name ?? "subagent"}</a> <span className="muted">· {c.event_count ?? 0} events · {c.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Rename({ name, onSave }: { name: string | null; onSave: (n: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name ?? "");
  const [busy, setBusy] = useState(false);
  if (!editing)
    return (
      <h1 className="session-title" title="Click to rename" onClick={() => (setValue(name ?? ""), setEditing(true))}>
        {name ?? <em>Untitled session</em>}
      </h1>
    );
  return (
    <form
      className="rename-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!value.trim()) return;
        setBusy(true);
        try {
          await onSave(value.trim());
          setEditing(false);
        } finally {
          setBusy(false);
        }
      }}
    >
      <input autoFocus className="rename-input" value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} aria-label="Session name" onKeyDown={(e) => e.key === "Escape" && setEditing(false)} />
      <button className="primary" disabled={busy || !value.trim()}>
        Save
      </button>
      <button type="button" className="ghost" onClick={() => setEditing(false)}>
        Cancel
      </button>
    </form>
  );
}
