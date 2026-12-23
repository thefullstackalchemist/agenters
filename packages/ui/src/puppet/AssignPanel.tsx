import { useEffect, useMemo, useState } from "react";
import type { PuppetRun, Ticket } from "@agenters/shared";
import type { Api, Project } from "../api";
import { useAgents } from "../agents";
import { shortPath } from "../format";
import { RagdollIcon } from "../layout/TopBar";
import { useStoredString } from "../storage";

/**
 * Assign tickets to Puppetmaster: where the agents work and how. Any ticket source opens it with its tickets
 * (Linear's browser does); the daemon fetches them fresh from the source by id.
 */
export function AssignPanel({ api, projects, source, tickets, onClose, onStarted }: { api: Api; projects: Project[]; source: string; tickets: Ticket[]; onClose: () => void; onStarted: (run: PuppetRun) => void }) {
  const [max, setMax] = useState(15);
  useEffect(() => void api.puppetRuns().then((r) => setMax(r.maxTickets), () => {}), [api]);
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
  const [planGate, setPlanGate] = useState(true);
  // Writing to the tracker is opt-in; the choice is remembered per source.
  const [trackerPref, setTrackerPref] = useStoredString(`agenters.pm.update.${source}`);
  const updateTracker = trackerPref === "1";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = tickets.length === 1;
  const over = tickets.length > max;
  const known = useMemo(() => projects.some((p) => p.project_dir === cwd), [projects, cwd]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const run = await api.puppetStart({ source, ticketIds: tickets.map((t) => t.id), project: cwd.trim(), agent: agent?.id, mode: modeId, from: from.trim() || undefined, push, planGate, updateTracker });
      setStored(cwd.trim());
      onStarted(run);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="assign-backdrop" onClick={onClose}>
    <section className="card puppet-launch" role="dialog" aria-label="Assign to Puppetmaster" onClick={(e) => e.stopPropagation()}>
      <div className="assign-head">
        <span className="puppet-mark small">
          <RagdollIcon size={18} />
        </span>
        <h2>
          Assign {one ? tickets[0]!.identifier : `${tickets.length} tickets`} to Puppetmaster
        </h2>
        <button className="ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      {!one && (
        <div className="run-tickets">
          {tickets.map((t) => (
            <span key={t.id} className="ticket-chip mono" title={t.title}>
              {t.identifier}
            </span>
          ))}
        </div>
      )}
      <p className="note">
        {one
          ? "A worker implements it in its own variant. The supervisor checks on it each time it stops, and it comes to you for review when it's done."
          : `An analyst reads all ${tickets.length} tickets and the code, finds dependencies and clashes, and splits them into workstreams. Then one worker per workstream, in parallel, each in its own variant, checked on by the supervisor. Finished work comes to you for review.`}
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
      <div className="assign-opts">
        {!one && (
          <label className="check">
            <input type="checkbox" checked={planGate} onChange={(e) => setPlanGate(e.target.checked)} />
            <span>
              <strong>Let me approve the plan first.</strong> You see the split and can move tickets around before any worker starts.
            </span>
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />
          <span>
            <strong>Push the branch when I approve it.</strong> Never to main, master or the default branch. You get an “Open PR” link.
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={updateTracker} onChange={(e) => setTrackerPref(e.target.checked ? "1" : "0")} />
          <span>
            <strong>Update the tickets in {source === "linear" ? "Linear" : source} when I approve.</strong> Adds a comment with the summary and moves them to the team's review state, if it has one. This writes to {source === "linear" ? "Linear" : source} with your key.
          </span>
        </label>
      </div>
      {error && <div className="chat-error">{error}</div>}
      <button className="primary puppet-go" disabled={busy || over || !cwd.trim()} onClick={() => void start()}>
        <RagdollIcon size={16} />
        {busy ? "Starting…" : over ? `Up to ${max} tickets per run` : one ? "Run an agent" : `Analyze and run`}
      </button>
    </section>
    </div>
  );
}

