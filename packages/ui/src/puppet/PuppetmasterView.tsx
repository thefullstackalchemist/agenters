import { useEffect, useState } from "react";
import type { PuppetRun, Workstream } from "@agenters/shared";
import type { Api } from "../api";
import { shortPath, timeAgo } from "../format";
import { RagdollIcon } from "../layout/TopBar";
import { Markdown } from "../markdown";
import { go } from "../routes";

/** Puppetmaster: the runs. Tickets are assigned from a tracker's page (Linear); this is where they're worked. */
export function PuppetmasterView({ api }: { api: Api }) {
  const [runs, setRuns] = useState<PuppetRun[] | null>(null);
  useEffect(() => {
    void api.puppetRuns().then((r) => setRuns(r.runs), () => setRuns([]));
    return api.subscribe((type, data) => {
      if (type !== "puppetmaster") return;
      const run = (data as { run: PuppetRun }).run;
      setRuns((list) => (list?.some((r) => r.id === run.id) ? list.map((r) => (r.id === run.id ? run : r)) : [run, ...(list ?? [])]));
    });
  }, [api]);
  const live = runs?.filter((r) => r.status === "starting" || r.status === "analyzing" || r.status === "running").length ?? 0;
  return (
    <article className="detail puppet">
      <header className="puppet-head">
        <span className="puppet-mark">
          <RagdollIcon size={30} />
        </span>
        <div>
          <h1>Puppetmaster</h1>
          <p className="note">
            Agents working on tickets, each in its own variant. A group is analysed first for dependencies and clashes, then split across agents; finished branches are pushed.
            {live > 0 && ` ${live} run${live === 1 ? "" : "s"} in progress.`}
          </p>
        </div>
        <a className="button" href="#/linear">
          Assign tickets from Linear →
        </a>
      </header>
      {runs === null ? (
        <div className="empty">Loading…</div>
      ) : !runs.length ? (
        <div className="card puppet-empty">
          <h2>No runs yet</h2>
          <p className="note">
            Open <a href="#/linear">Linear</a>, select one ticket or a group (up to 15), and choose <strong>Assign to Puppetmaster</strong>.
          </p>
        </div>
      ) : (
        <section className="puppet-runs">
          {runs.map((r) => (
            <RunCard key={r.id} api={api} run={r} onRemoved={() => setRuns((l) => (l ?? []).filter((x) => x.id !== r.id))} />
          ))}
        </section>
      )}
    </article>
  );
}

const RUN_LABEL: Record<PuppetRun["status"], string> = { starting: "Starting", analyzing: "Analyzing", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };
const WS_LABEL: Record<Workstream["status"], string> = { starting: "Starting", working: "Working", "needs-you": "Needs you", pushed: "Pushed", done: "Done", failed: "Failed", cancelled: "Cancelled" };

function RunCard({ api, run, onRemoved }: { api: Api; run: PuppetRun; onRemoved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [showText, setShowText] = useState(false);
  const live = run.status === "starting" || run.status === "analyzing" || run.status === "running";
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
