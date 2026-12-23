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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = tickets.length === 1;
  const over = tickets.length > max;
  const known = useMemo(() => projects.some((p) => p.project_dir === cwd), [projects, cwd]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const run = await api.puppetStart({ source, ticketIds: tickets.map((t) => t.id), project: cwd.trim(), agent: agent?.id, mode: modeId, from: from.trim() || undefined, push });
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
    </div>
  );
}

