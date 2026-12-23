import { useCallback, useEffect, useState } from "react";
import type { Ticket, TrackerProject, TrackerState, TrackerTeam } from "@agenters/shared";
import type { Api, Project } from "../api";
import { RagdollIcon } from "../layout/TopBar";
import { AssignPanel } from "../puppet/AssignPanel";
import { useStoredString } from "../storage";

type Linear = { connected: boolean; viewer?: { name: string; organization?: string }; error?: string };

/** Linear: browse teams, projects, statuses and tickets. Select tickets to hand them to Puppetmaster. */
export function LinearView({ api, projects }: { api: Api; projects: Project[] }) {
  const [linear, setLinear] = useState<Linear | null>(null);
  const [changingKey, setChangingKey] = useState(false);
  const [selected, setSelected] = useState<Map<string, Ticket>>(new Map());
  const [assigning, setAssigning] = useState(false);
  const load = useCallback(() => api.linear().then(setLinear, (e: Error) => setLinear({ connected: false, error: e.message })), [api]);
  useEffect(() => void load(), [load]);
  const connected = linear?.connected && !linear.error && !changingKey;
  return (
    <article className="detail puppet linear-view">
      <header className="puppet-head">
        <div>
          <h1>Linear</h1>
          <p className="note">Your Linear teams, projects and tickets. Select one or more tickets to assign them to Puppetmaster.</p>
        </div>
        {linear?.connected && !changingKey && (
          <div className="puppet-linear">
            <span className={`dot ${linear.error ? "bad" : "ok"}`} />
            {linear.viewer ? `${linear.viewer.name}${linear.viewer.organization ? ` · ${linear.viewer.organization}` : ""}` : "Connected"}
            <button className="link" onClick={() => setChangingKey(true)}>
              Change key
            </button>
          </div>
        )}
      </header>
      {linear === null ? (
        <div className="empty">Checking Linear…</div>
      ) : !connected ? (
        <ConnectLinear api={api} error={linear.error} onCancel={linear.connected ? () => setChangingKey(false) : undefined} onDone={() => (setChangingKey(false), void load())} />
      ) : (
        <TicketBrowser api={api} selected={selected} setSelected={setSelected} />
      )}
      {selected.size > 0 && (
        <div className="selection-bar" role="toolbar" aria-label="Selected tickets">
          <span>
            <strong>{selected.size}</strong> ticket{selected.size === 1 ? "" : "s"} selected
          </span>
          <button className="link" onClick={() => setSelected(new Map())}>
            Clear
          </button>
          <button className="primary assign-btn" onClick={() => setAssigning(true)}>
            <RagdollIcon size={16} />
            Assign to Puppetmaster
          </button>
        </div>
      )}
      {assigning && (
        <AssignPanel
          api={api}
          projects={projects}
          source="linear"
          tickets={[...selected.values()]}
          onClose={() => setAssigning(false)}
          onStarted={() => {
            setAssigning(false);
            setSelected(new Map());
            location.hash = "/puppetmaster";
          }}
        />
      )}
    </article>
  );
}

function ConnectLinear({ api, error, onDone, onCancel }: { api: Api; error?: string; onDone: () => void; onCancel?: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(error ?? null);
  return (
    <form
      className="card puppet-connect"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await api.linearKey(key.trim());
          onDone();
        } catch (x) {
          setErr((x as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Connect Linear</h2>
      <p className="note">
        Paste a personal API key: in Linear, <strong>Settings → Security &amp; access → Personal API keys</strong>. It's checked with Linear, then kept in your Keychain (you'll see it under Keys). Agenters only
        reads tickets with it.
      </p>
      <label className="field">
        <span>API key</span>
        <input className="mono" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="lin_api_…" autoFocus />
      </label>
      {err && <div className="chat-error">{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy || !key.trim()}>
          {busy ? "Checking…" : "Connect"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function TicketBrowser({ api, selected, setSelected }: { api: Api; selected: Map<string, Ticket>; setSelected: (m: Map<string, Ticket>) => void }) {
  const [teams, setTeams] = useState<TrackerTeam[] | null>(null);
  const [team, setTeam] = useStoredString("agenters.pm.team");
  const [meta, setMeta] = useState<{ projects: TrackerProject[]; states: TrackerState[] } | null>(null);
  const [project, setProject] = useState("");
  const [state, setState] = useState("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api.linearTeams().then(setTeams, (e: Error) => setError(e.message));
  }, [api]);
  const teamId = teams?.some((t) => t.id === team) ? team : teams?.[0]?.id;
  useEffect(() => {
    setMeta(null);
    setProject("");
    setState("");
    if (teamId) api.linearTeam(teamId).then(setMeta, (e: Error) => setError(e.message));
  }, [api, teamId]);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const fetchPage = useCallback(
    (after?: string) => {
      if (!teamId) return;
      setLoading(true);
      setError(null);
      api
        .linearIssues({ team: teamId, project, state, q: query, after })
        .then(
          (p) => {
            setTickets((old) => (after ? [...(old ?? []), ...p.tickets] : p.tickets));
            setNext(p.next);
          },
          (e: Error) => setError(e.message),
        )
        .finally(() => setLoading(false));
    },
    [api, teamId, project, state, query],
  );
  useEffect(() => {
    setTickets(null);
    fetchPage();
  }, [fetchPage]);

  const toggle = (t: Ticket) => {
    const m = new Map(selected);
    if (m.has(t.id)) m.delete(t.id);
    else m.set(t.id, t);
    setSelected(m);
  };
  const shown = tickets ?? [];
  const allShown = shown.length > 0 && shown.every((t) => selected.has(t.id));
  const selectShown = () => {
    const m = new Map(selected);
    if (allShown) shown.forEach((t) => m.delete(t.id));
    else shown.forEach((t) => m.set(t.id, t));
    setSelected(m);
  };
  const stateName = meta?.states.find((s) => s.id === state)?.name;

  return (
    <section className="card tickets">
      <div className="tickets-filters">
        <select value={teamId ?? ""} onChange={(e) => setTeam(e.target.value)} aria-label="Team">
          {teams?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.key})
            </option>
          ))}
        </select>
        <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
          <option value="">All projects</option>
          {meta?.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input className="tickets-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles or ENG-123" aria-label="Search tickets" />
      </div>
      <div className="state-chips" role="group" aria-label="Status">
        <button className={!state ? "on" : ""} onClick={() => setState("")}>
          All
        </button>
        {meta?.states.map((s) => (
          <button key={s.id} className={state === s.id ? "on" : ""} onClick={() => setState(s.id)}>
            <i style={{ background: s.color }} />
            {s.name}
          </button>
        ))}
      </div>
      <div className="tickets-bar">
        <button className="link" onClick={selectShown} disabled={!shown.length}>
          {allShown ? "Unselect these" : `Select ${stateName ? `all ${stateName}` : "all shown"} (${shown.length}${next ? "+" : ""})`}
        </button>
        <span className="tickets-count">{selected.size} selected</span>
        {selected.size > 0 && (
          <button className="link" onClick={() => setSelected(new Map())}>
            Clear
          </button>
        )}
      </div>
      {error && <div className="chat-error">{error}</div>}
      <div className="ticket-list">
        {shown.map((t) => (
          <label key={t.id} className={`ticket ${selected.has(t.id) ? "on" : ""}`}>
            <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t)} />
            <span className="ticket-id mono">{t.identifier}</span>
            <span className="ticket-title">{t.title}</span>
            {t.labels.slice(0, 2).map((l) => (
              <span key={l} className="ticket-label">
                {l}
              </span>
            ))}
            {t.state && (
              <span className="ticket-state">
                <i style={{ background: t.state.color }} />
                {t.state.name}
              </span>
            )}
            {t.url && (
              <a className="ticket-open" href={t.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Open in Linear">
                ↗
              </a>
            )}
          </label>
        ))}
        {tickets && !shown.length && !loading && <div className="empty">No tickets here.</div>}
        {loading && <div className="empty">Loading…</div>}
      </div>
      {next && !loading && (
        <button className="link more" onClick={() => fetchPage(next)}>
          Load more
        </button>
      )}
    </section>
  );
}

