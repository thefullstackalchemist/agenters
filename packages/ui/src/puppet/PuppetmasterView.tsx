import { useCallback, useEffect, useMemo, useState } from "react";
import type { PuppetRun, Ticket, TrackerProject, TrackerState, TrackerTeam, Workstream } from "@agenters/shared";
import type { Api, Project } from "../api";
import { useAgents } from "../agents";
import { shortPath, timeAgo } from "../format";
import { RagdollIcon } from "../layout/TopBar";
import { Markdown } from "../markdown";
import { go } from "../routes";
import { useStoredString } from "../storage";

type Linear = { connected: boolean; viewer?: { name: string; organization?: string }; error?: string };

/** Puppetmaster: browse Linear, pick tickets (one, a status's worth, or any group), and run agents on them. */
export function PuppetmasterView({ api, projects }: { api: Api; projects: Project[] }) {
  const [linear, setLinear] = useState<Linear | null>(null);
  const [changingKey, setChangingKey] = useState(false);
  const [runs, setRuns] = useState<PuppetRun[]>([]);
  const [max, setMax] = useState(15);
  const [selected, setSelected] = useState<Map<string, Ticket>>(new Map());

  const loadLinear = useCallback(() => api.linear().then(setLinear, (e: Error) => setLinear({ connected: false, error: e.message })), [api]);
  useEffect(() => void loadLinear(), [loadLinear]);
  useEffect(() => {
    void api.puppetRuns().then((r) => (setRuns(r.runs), setMax(r.maxTickets)));
    return api.subscribe((type, data) => {
      if (type !== "puppetmaster") return;
      const run = (data as { run: PuppetRun }).run;
      setRuns((list) => (list.some((r) => r.id === run.id) ? list.map((r) => (r.id === run.id ? run : r)) : [run, ...list]));
    });
  }, [api]);

  const connected = linear?.connected && !linear.error && !changingKey;
  return (
    <article className="detail puppet">
      <header className="puppet-head">
        <span className="puppet-mark">
          <RagdollIcon size={30} />
        </span>
        <div>
          <h1>Puppetmaster</h1>
          <p className="note">Pick Linear tickets and let agents implement them, each in its own variant. A group is analysed first for dependencies and clashes, then split across agents.</p>
        </div>
        {linear?.connected && !changingKey && (
          <div className="puppet-linear">
            <span className={`dot ${linear.error ? "bad" : "ok"}`} />
            {linear.viewer ? `Linear · ${linear.viewer.name}${linear.viewer.organization ? ` · ${linear.viewer.organization}` : ""}` : "Linear"}
            <button className="link" onClick={() => setChangingKey(true)}>
              Change key
            </button>
          </div>
        )}
      </header>
      {linear === null ? (
        <div className="empty">Checking Linear…</div>
      ) : !connected ? (
        <ConnectLinear api={api} error={linear.error} onCancel={linear.connected ? () => setChangingKey(false) : undefined} onDone={() => (setChangingKey(false), void loadLinear())} />
      ) : (
        <>
          <TicketBrowser api={api} selected={selected} setSelected={setSelected} max={max} />
          {selected.size > 0 && <Launch api={api} projects={projects} tickets={[...selected.values()]} max={max} onStarted={() => setSelected(new Map())} />}
        </>
      )}
      {runs.length > 0 && (
        <section className="puppet-runs">
          <h2>Runs</h2>
          {runs.map((r) => (
            <RunCard key={r.id} api={api} run={r} onRemoved={() => setRuns((l) => l.filter((x) => x.id !== r.id))} />
          ))}
        </section>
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
        Paste a personal API key: in Linear, <strong>Settings → Security &amp; access → Personal API keys</strong>. It's checked with Linear, then kept in your Keychain (you'll see it under Keys). Puppetmaster only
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

function TicketBrowser({ api, selected, setSelected, max }: { api: Api; selected: Map<string, Ticket>; setSelected: (m: Map<string, Ticket>) => void; max: number }) {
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
        <span className={`tickets-count ${selected.size > max ? "over" : ""}`}>
          {selected.size} selected{selected.size > max ? ` · a run takes up to ${max}` : ""}
        </span>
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

function Launch({ api, projects, tickets, max, onStarted }: { api: Api; projects: Project[]; tickets: Ticket[]; max: number; onStarted: () => void }) {
  const chatAgents = useAgents().list.filter((a) => a.capabilities.chat);
  const [stored, setStored] = useStoredString("agenters.pm.project");
  const [cwd, setCwd] = useState(stored || projects[0]?.project_dir || "");
  const [agentId, setAgentId] = useState<string | undefined>();
  const agent = chatAgents.find((a) => a.id === agentId) ?? chatAgents[0];
  const modes = agent?.modes ?? [];
  const [mode, setMode] = useState<string | undefined>();
  const modeId = mode && modes.some((m) => m.id === mode) ? mode : (modes.find((m) => m.id === "auto") ?? modes[0])?.id;
  const [from, setFrom] = useState("");
  const [push, setPush] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = tickets.length === 1;
  const over = tickets.length > max;
  const known = useMemo(() => projects.some((p) => p.project_dir === cwd), [projects, cwd]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.puppetStart({ ticketIds: tickets.map((t) => t.id), project: cwd.trim(), agent: agent?.id, mode: modeId, from: from.trim() || undefined, push });
      setStored(cwd.trim());
      onStarted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card puppet-launch">
      <h2>
        Run {one ? tickets[0]!.identifier : `${tickets.length} tickets`}
      </h2>
      <p className="note">
        {one
          ? `One agent implements it in a new variant (its own copy of the project, on its own branch).`
          : `First an analyst agent reads all ${tickets.length} tickets and the code (read-only), finds dependencies and clashes, and splits them into workstreams. Then one agent per workstream, each in its own variant, in parallel.`}{" "}
        {push ? "When an agent finishes with its work committed, its branch is pushed." : "Branches stay local for you to review."}
      </p>
      <div className="launch-grid">
        <label className="field">
          <span>Project folder (a git repository)</span>
          {known || !cwd ? (
            <select value={cwd} onChange={(e) => setCwd(e.target.value === "__custom" ? " " : e.target.value)}>
              {!cwd && <option value="">Pick a project…</option>}
              {projects.map((p) => (
                <option key={p.project_dir} value={p.project_dir}>
                  {p.name}: {shortPath(p.project_dir)}
                </option>
              ))}
              <option value="__custom">Another folder…</option>
            </select>
          ) : (
            <input className="mono" value={cwd.trim()} onChange={(e) => setCwd(e.target.value)} placeholder="/Users/you/code/project" autoFocus />
          )}
        </label>
        {chatAgents.length > 1 && (
          <label className="field">
            <span>Agent</span>
            <select value={agent?.id} onChange={(e) => setAgentId(e.target.value)}>
              {chatAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName}
                </option>
              ))}
            </select>
          </label>
        )}
        {modes.length > 0 && (
          <label className="field" title={modes.find((m) => m.id === modeId)?.description}>
            <span>Mode</span>
            <select value={modeId} onChange={(e) => setMode(e.target.value)}>
              {modes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Start from</span>
          <input className="mono" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="current commit" />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />
        <span>
          <strong>Push each branch when its agent is done.</strong> Never to main, master or the default branch.
        </span>
      </label>
      {error && <div className="chat-error">{error}</div>}
      <button className="primary puppet-go" disabled={busy || over || !cwd.trim()} onClick={() => void start()}>
        <RagdollIcon size={16} />
        {busy ? "Starting…" : over ? `Up to ${max} tickets per run` : one ? "Run an agent" : `Analyze and run`}
      </button>
    </section>
  );
}

const RUN_LABEL: Record<PuppetRun["status"], string> = { fetching: "Fetching tickets", analyzing: "Analyzing", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };
const WS_LABEL: Record<Workstream["status"], string> = { starting: "Starting", working: "Working", "needs-you": "Needs you", pushed: "Pushed", done: "Done", failed: "Failed", cancelled: "Cancelled" };

function RunCard({ api, run, onRemoved }: { api: Api; run: PuppetRun; onRemoved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [showText, setShowText] = useState(false);
  const live = run.status === "fetching" || run.status === "analyzing" || run.status === "running";
  const act = (p: Promise<unknown>) => p.catch((e: Error) => setError(e.message));
  return (
    <div className={`run-card ${run.status}`}>
      <div className="run-head">
        <span className={`run-status ${run.status}`}>{RUN_LABEL[run.status]}</span>
        <span className="run-title">
          {run.tickets.length === 1 ? `${run.tickets[0]!.identifier}: ${run.tickets[0]!.title}` : `${run.tickets.length} tickets`}
        </span>
        <span className="run-meta">
          {shortPath(run.project)} · {timeAgo(run.createdAt)}
        </span>
        {live ? (
          <button className="ghost danger" onClick={() => void act(api.puppetCancel(run.id))}>
            Stop
          </button>
        ) : (
          <button className="ghost" onClick={() => void act(api.puppetRemove(run.id).then(onRemoved))} title="Remove from this list (variants and branches stay)">
            Remove
          </button>
        )}
      </div>
      {run.tickets.length > 1 && (
        <div className="run-tickets">
          {run.tickets.map((t) => (
            <a key={t.id} className="ticket-chip mono" href={t.url} target="_blank" rel="noreferrer" title={t.title}>
              {t.identifier}
            </a>
          ))}
        </div>
      )}
      {run.status === "analyzing" && <div className="run-working">The analyst is reading the tickets and the code…</div>}
      {run.error && <div className="chat-error">{run.error}</div>}
      {run.analysis && (
        <div className="run-analysis">
          <Markdown text={run.analysis.summary} />
          {run.analysis.dependencies.length > 0 && (
            <ul>
              {run.analysis.dependencies.map((d, i) => (
                <li key={i}>
                  <code>{d.ticket}</code> needs <code>{d.dependsOn}</code>
                  {d.note && `: ${d.note}`}
                </li>
              ))}
            </ul>
          )}
          {run.analysis.conflicts.length > 0 && (
            <ul>
              {run.analysis.conflicts.map((c, i) => (
                <li key={i}>
                  {c.tickets.map((t) => (
                    <code key={t}>{t}</code>
                  ))}{" "}
                  clash: {c.note}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {run.analysisText && (
        <>
          <button className="link" onClick={() => setShowText(!showText)}>
            {showText ? "Hide" : "Show"} the analyst's full answer
          </button>
          {showText && (
            <div className="run-analysis-text">
              <Markdown text={run.analysisText} />
            </div>
          )}
        </>
      )}
      {run.workstreams.length > 0 && (
        <div className="workstreams">
          {run.workstreams.map((w) => (
            <div key={w.id} className={`ws ${w.status}`}>
              <span className={`ws-status ${w.status}`}>{WS_LABEL[w.status]}</span>
              <div className="ws-main">
                <div className="ws-name">
                  {w.name} <span className="ws-tickets mono">{w.tickets.join(", ")}</span>
                </div>
                <div className="ws-branch mono">
                  {w.branch}
                  {w.commits ? ` · ${w.commits} commit${w.commits === 1 ? "" : "s"}` : ""}
                  {w.pushedTo ? ` · pushed to ${w.pushedTo}` : ""}
                </div>
                {w.notes && <div className="ws-notes">{w.notes}</div>}
                {w.detail && <div className="ws-detail">{w.detail}</div>}
              </div>
              <div className="ws-actions">
                {w.sessionId && <button onClick={() => go.session(w.sessionId!)}>Open chat</button>}
                {w.variantId && <a href={`#/v/${encodeURIComponent(w.variantId)}`}>Variant</a>}
                {(w.status === "needs-you" || w.status === "failed") && w.variantId && (
                  <button className="ghost" onClick={() => void act(api.puppetCheck(run.id, w.id))} title="Look at its work again, and push if it's committed">
                    Check again
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {error && <div className="chat-error">{error}</div>}
    </div>
  );
}
